import { CredentialFormat } from '@app/credential-ports';
import type { ConnectorContext } from '@app/credential-ports';
import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { DataSource } from 'typeorm';

import { AdapterRegistry } from '../../adapter-registry/adapter-registry.service';
import { ConnectorType } from '../../connection/connection.entity';
import { TractionHttpClient } from '../../connector/connectors/traction/traction-http-client.service';
import { TractionTokenManager } from '../../connector/connectors/traction/traction-token-manager.service';
import { CredentialDefinitionFormat } from '../../credential-definition/credential-definition.entity';
import { CredentialExchangeRepository } from '../../credential-exchange/credential-exchange.repository';
import { SafeJobFailure } from '../../jobs/jobs.service';
import { Credential } from '../credential.entity';
import { CredentialRepository } from '../credential.repository';

import {
  CREDENTIAL_ISSUANCE_METADATA_KEY,
  CredentialIssuanceHandler,
} from './credential-issuance-handler';

interface IssuanceMetadata {
  connector_id: string;
  external_id: string;
  rev_reg_id: string | null;
  cred_rev_id: string | null;
  exchange_deleted?: boolean;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

@Injectable()
export class AnonCredsCredentialIssuanceHandler extends CredentialIssuanceHandler {
  public readonly format = CredentialDefinitionFormat.ANONCREDS;

  private readonly logger = new Logger(AnonCredsCredentialIssuanceHandler.name);

  public constructor(
    private readonly adapters: AdapterRegistry,
    private readonly http: TractionHttpClient,
    private readonly tokens: TractionTokenManager,
    private readonly credentials: CredentialRepository,
    private readonly exchanges: CredentialExchangeRepository,
    private readonly dataSource: DataSource,
  ) {
    super();
  }

  public async handle(credential: Credential): Promise<void> {
    if (!credential.externalId) {
      throw new SafeJobFailure('Issued credential has no external ID');
    }
    let saved = this.savedMetadata(credential);
    if (saved?.exchange_deleted) return;

    const resolved = await this.adapters.resolve(
      credential.tenantId,
      CredentialFormat.AnonCreds,
      { connectorId: credential.connectorId },
    );
    if (resolved.connector.connectorType !== ConnectorType.TRACTION) {
      throw new SafeJobFailure(
        'AnonCreds issuance handling is not implemented for this connector',
      );
    }

    const path = `/issue-credential-2.0/records/${encodeURIComponent(credential.externalId)}`;
    let response: unknown;
    try {
      response = await this.call(resolved.context, path, 'GET');
    } catch (error) {
      if (error instanceof ExchangeNotFound && saved) {
                await this.persist(
                  credential,
                  { ...saved, exchange_deleted: true },
                  true,
                );
        return;
      }
      throw error;
    }
    const body = record(response);
    const exchange = record(body?.cred_ex_record);
    if (exchange?.cred_ex_id !== credential.externalId) {
      throw new SafeJobFailure('Traction exchange correlation is invalid');
    }
    if (exchange.role === 'holder') {
      this.logger.warn(
        { credential_id: credential.id },
        'Issuer issuance handler retained a holder exchange',
      );
      return;
    }
    if (exchange.role !== 'issuer') {
      throw new SafeJobFailure(
        'Traction exchange issuer role is not confirmed',
      );
    }
    const done = exchange.state === 'done';
    if (
      !done &&
      !['credential-issued', 'credential_issued'].includes(
        String(exchange.state),
      )
    ) {
      throw new SafeJobFailure('Traction exchange is not issued');
    }

    if (!saved) {
      const details = record(body?.anoncreds);
      if (details?.cred_ex_id !== credential.externalId) {
        throw new SafeJobFailure(
          'Traction AnonCreds detail correlation is invalid',
        );
      }
      const revRegId = details.rev_reg_id;
      const credRevId = details.cred_rev_id;
      const issued = record(
        record(record(exchange.by_format)?.cred_issue)?.anoncreds,
      );
      const nonRevocable =
        issued?.rev_reg_id === null && revRegId == null && credRevId == null;
      if (
        !nonRevocable &&
        (!nonemptyString(revRegId) || !nonemptyString(credRevId))
      ) {
        throw new SafeJobFailure(
          'Traction revocation identifiers are incomplete; exchange retained',
        );
      }
      saved = {
        connector_id: credential.connectorId,
        external_id: credential.externalId,
        rev_reg_id: nonRevocable ? null : String(revRegId),
        cred_rev_id: nonRevocable ? null : String(credRevId),
      };
    }
    await this.persist(credential, saved, done);

    // The issuer still needs its exchange to process the holder's acknowledgement.
    if (!done) {
      throw new SafeJobFailure(
        'Revocation identifiers saved; awaiting exchange completion before cleanup',
      );
    }
    try {
      await this.call(resolved.context, path, 'DELETE');
    } catch (error) {
      if (!(error instanceof ExchangeNotFound)) throw error;
    }
    await this.persist(credential, { ...saved, exchange_deleted: true });
  }

  private savedMetadata(credential: Credential): IssuanceMetadata | undefined {
    const value = credential.metadata[CREDENTIAL_ISSUANCE_METADATA_KEY];
    if (value === undefined) return undefined;
    const saved = record(value);
    if (!saved) {
      throw new SafeJobFailure('Stored issuance metadata is invalid');
    }
    const revRegId = saved.rev_reg_id;
    const credRevId = saved.cred_rev_id;
    if (
      saved.connector_id !== credential.connectorId ||
      !nonemptyString(saved.external_id) ||
      saved.external_id !== credential.externalId ||
      !(
        (nonemptyString(revRegId) && nonemptyString(credRevId)) ||
        (revRegId === null && credRevId === null)
      )
    ) {
      throw new SafeJobFailure('Stored issuance metadata is invalid');
    }
    return {
      connector_id: saved.connector_id,
      external_id: saved.external_id,
      rev_reg_id: revRegId,
      cred_rev_id: credRevId,
      exchange_deleted: saved.exchange_deleted === true,
    };
  }

  private async persist(
    credential: Credential,
    metadata: IssuanceMetadata,
    done = false,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      if (done) {
        await this.exchanges.observe(
          credential.tenantId,
          credential.connectorId,
          credential.externalId!,
          'done',
          manager,
          credential.exchangeId ?? undefined,
        );
      }
      const current = await this.credentials.findByIdForTenant(
        credential.id,
        credential.tenantId,
        manager,
      );
      if (
        !current ||
        current.connectorId !== credential.connectorId ||
        current.externalId !== credential.externalId
      ) {
        throw new SafeJobFailure('Credential issuance correlation changed');
      }
      const existing = this.savedMetadata(current);
      if (
        existing &&
        (existing.rev_reg_id !== metadata.rev_reg_id ||
          existing.cred_rev_id !== metadata.cred_rev_id)
      ) {
        throw new SafeJobFailure('Credential revocation identifiers changed');
      }
      current.metadata = {
        ...current.metadata,
        [CREDENTIAL_ISSUANCE_METADATA_KEY]: {
          ...metadata,
          ...(existing?.exchange_deleted ? { exchange_deleted: true } : {}),
        },
      };
      await this.credentials.save(current, manager);
    });
  }

  private async call(
    context: ConnectorContext,
    path: string,
    method: 'GET' | 'DELETE',
  ): Promise<unknown> {
    const token = await this.tokens.getToken(context);
    try {
      const response = await this.http.request<unknown>({
        method,
        url: `${context.endpointUrl}${path}`,
        headers: { Authorization: `Bearer ${token}` },
        maxRedirects: 0,
      });
      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        throw new ExchangeNotFound('Traction exchange was not found');
      }
      // Axios errors contain request credentials and credential-bearing bodies.
      throw new SafeJobFailure(`Traction exchange ${method} failed`);
    }
  }
}

class ExchangeNotFound extends SafeJobFailure {}
