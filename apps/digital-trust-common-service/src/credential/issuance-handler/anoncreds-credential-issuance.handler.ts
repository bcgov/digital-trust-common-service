import {
  BackendNotFoundError,
  CredentialExchangeState,
  CredentialFormat,
} from '@app/credential-ports';
import type { AnonCredsIssuanceExchange } from '@app/credential-ports';
import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { AdapterRegistry } from '../../adapter-registry/adapter-registry.service';
import { CredentialDefinitionFormat } from '../../credential-definition/credential-definition.entity';
import {
  CredentialExchange,
  ExchangeCleanupState,
} from '../../credential-exchange/credential-exchange.entity';
import { CredentialExchangeRepository } from '../../credential-exchange/credential-exchange.repository';
import { SafeJobFailure } from '../../jobs/jobs.service';
import { Credential, CredentialState } from '../credential.entity';
import { CredentialRepository } from '../credential.repository';

import {
  CREDENTIAL_ISSUANCE_METADATA_KEY,
  AbandonedCleanupResult,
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

  public readonly protocol = 'didcomm-v1';

  private readonly logger = new Logger(AnonCredsCredentialIssuanceHandler.name);

  public constructor(
    private readonly adapters: AdapterRegistry,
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
    if (saved?.exchange_deleted) {
      if (credential.exchangeId) {
        await this.setCleanupState(
          credential.tenantId,
          credential.connectorId,
          credential.exchangeId,
          credential.externalId,
          ExchangeCleanupState.COMPLETED,
        );
      }
      return;
    }

    const resolved = await this.adapters.resolve(
      credential.tenantId,
      CredentialFormat.AnonCreds,
      { connectorId: credential.connectorId },
    );
    const issuancePort = resolved.adapter.anonCredsIssuance;
    if (!issuancePort) {
      throw new SafeJobFailure(
        'Resolved adapter does not provide AnonCreds issuance evidence',
      );
    }

    let exchange: AnonCredsIssuanceExchange;
    try {
      exchange = await issuancePort.getIssuanceExchange(
        resolved.context,
        credential.externalId,
      );
    } catch (error) {
      if (error instanceof BackendNotFoundError && saved) {
        await this.recordConfirmedIssuance(
          credential,
          { ...saved, exchange_deleted: true },
          { observeDone: true },
        );
        return;
      }
      throw error;
    }
    if (exchange.exchangeId !== credential.externalId) {
      throw new SafeJobFailure('Issuer exchange correlation is invalid');
    }
    if (exchange.role === 'holder') {
      this.logger.warn(
        { credential_id: credential.id },
        'Issuer issuance handler retained a holder exchange',
      );
      if (credential.exchangeId) {
        await this.setCleanupState(
          credential.tenantId,
          credential.connectorId,
          credential.exchangeId,
          credential.externalId,
          ExchangeCleanupState.ATTENTION_REQUIRED,
        );
      }
      return;
    }
    if (exchange.role !== 'issuer') {
      throw new SafeJobFailure('Issuer exchange role is not confirmed');
    }
    const done = exchange.state === CredentialExchangeState.Done;
    if (!done && exchange.state !== CredentialExchangeState.CredentialIssued) {
      throw new SafeJobFailure('Issuer exchange is not issued');
    }

    if (!saved) {
      if (exchange.evidence.kind === 'revocable') {
        saved = {
          connector_id: credential.connectorId,
          external_id: credential.externalId,
          rev_reg_id: exchange.evidence.revRegId,
          cred_rev_id: exchange.evidence.credRevId,
        };
      } else if (exchange.evidence.kind === 'non-revocable') {
        saved = {
          connector_id: credential.connectorId,
          external_id: credential.externalId,
          rev_reg_id: null,
          cred_rev_id: null,
        };
      } else {
        throw new SafeJobFailure(
          'AnonCreds issuance evidence is incomplete; exchange retained',
        );
      }
    }
    await this.recordConfirmedIssuance(credential, saved, {
      observeDone: done,
    });

    // The issuer still needs its exchange to process the holder's acknowledgement.
    if (!done) {
      throw new SafeJobFailure(
        'Revocation identifiers saved; awaiting exchange completion before cleanup',
      );
    }
    await resolved.adapter.deleteExchange(
      resolved.context,
      credential.externalId,
    );
    await this.recordConfirmedIssuance(credential, {
      ...saved,
      exchange_deleted: true,
    });
  }

  public async cleanupAbandoned(
    localExchange: CredentialExchange,
    credential: Credential | null,
  ): Promise<AbandonedCleanupResult> {
    if (!localExchange.externalId) {
      return AbandonedCleanupResult.ATTENTION_REQUIRED;
    }

    let saved: IssuanceMetadata | undefined;
    if (credential) {
      try {
        saved = this.savedMetadata(credential);
      } catch (error) {
        if (error instanceof SafeJobFailure) {
          return AbandonedCleanupResult.ATTENTION_REQUIRED;
        }
        throw error;
      }
    }

    if (saved?.exchange_deleted && credential) {
      await this.recordConfirmedIssuance(credential, saved, {
        cleanupPending: true,
      });
      return AbandonedCleanupResult.COMPLETED;
    }

    const resolved = await this.adapters.resolve(
      localExchange.tenantId,
      CredentialFormat.AnonCreds,
      { connectorId: localExchange.connectorId },
    );
    const issuancePort = resolved.adapter.anonCredsIssuance;
    if (!issuancePort) {
      throw new SafeJobFailure(
        'Resolved adapter does not provide AnonCreds issuance evidence',
      );
    }

    let remote: AnonCredsIssuanceExchange;
    try {
      remote = await issuancePort.getIssuanceExchange(
        resolved.context,
        localExchange.externalId,
      );
    } catch (error) {
      if (!(error instanceof BackendNotFoundError)) throw error;
      if (saved && credential) {
        await this.recordConfirmedIssuance(
          credential,
          { ...saved, exchange_deleted: true },
          { cleanupPending: true },
        );
        return AbandonedCleanupResult.COMPLETED;
      }
      // A no-issuance delete saves no metadata, so a retry after it succeeded
      // relies on local proof that nothing was ever submitted for issuance.
      if (this.provesNoIssuance(localExchange, credential)) {
        await this.setCleanupState(
          localExchange.tenantId,
          localExchange.connectorId,
          localExchange.id,
          localExchange.externalId,
          ExchangeCleanupState.COMPLETED,
        );
        return AbandonedCleanupResult.COMPLETED;
      }
      return AbandonedCleanupResult.ATTENTION_REQUIRED;
    }

    if (
      remote.exchangeId !== localExchange.externalId ||
      remote.role !== 'issuer'
    ) {
      return AbandonedCleanupResult.ATTENTION_REQUIRED;
    }

    const remoteState = remote.state;
    if (remoteState === CredentialExchangeState.Done) {
      if (!credential) return AbandonedCleanupResult.ATTENTION_REQUIRED;
      await this.handle(credential);
      return AbandonedCleanupResult.COMPLETED;
    }
    if (remoteState && remoteState !== CredentialExchangeState.Abandoned) {
      return AbandonedCleanupResult.DEFERRED;
    }
    if (!remoteState) return AbandonedCleanupResult.ATTENTION_REQUIRED;

    if (saved && credential) {
      await this.recordConfirmedIssuance(credential, saved, {
        cleanupPending: true,
      });
    } else {
      if (remote.evidence.kind === 'not-issued') {
        if (!this.provesNoIssuance(localExchange, credential)) {
          return AbandonedCleanupResult.ATTENTION_REQUIRED;
        }
        await resolved.adapter.deleteExchange(
          resolved.context,
          localExchange.externalId,
        );
        await this.setCleanupState(
          localExchange.tenantId,
          localExchange.connectorId,
          localExchange.id,
          localExchange.externalId,
          ExchangeCleanupState.COMPLETED,
        );
        return AbandonedCleanupResult.COMPLETED;
      }
      if (!credential) return AbandonedCleanupResult.ATTENTION_REQUIRED;
      if (remote.evidence.kind === 'revocable') {
        saved = {
          connector_id: localExchange.connectorId,
          external_id: localExchange.externalId,
          rev_reg_id: remote.evidence.revRegId,
          cred_rev_id: remote.evidence.credRevId,
        };
      } else if (remote.evidence.kind === 'non-revocable') {
        saved = {
          connector_id: localExchange.connectorId,
          external_id: localExchange.externalId,
          rev_reg_id: null,
          cred_rev_id: null,
        };
      } else {
        return AbandonedCleanupResult.ATTENTION_REQUIRED;
      }
      await this.recordConfirmedIssuance(credential, saved, {
        cleanupPending: true,
      });
    }

    await resolved.adapter.deleteExchange(
      resolved.context,
      localExchange.externalId,
    );
    if (!credential || !saved) {
      await this.setCleanupState(
        localExchange.tenantId,
        localExchange.connectorId,
        localExchange.id,
        localExchange.externalId,
        ExchangeCleanupState.COMPLETED,
      );
    } else {
      await this.recordConfirmedIssuance(credential, {
        ...saved,
        exchange_deleted: true,
      });
    }
    return AbandonedCleanupResult.COMPLETED;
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

  // Call only with validated remote issuance evidence or stored issuance metadata.
  private async recordConfirmedIssuance(
    credential: Credential,
    metadata: IssuanceMetadata,
    options: { observeDone?: boolean; cleanupPending?: boolean } = {},
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      if (options.observeDone) {
        await this.exchanges.observe(
          credential.tenantId,
          credential.connectorId,
          credential.externalId!,
          'done',
          manager,
          credential.exchangeId ?? undefined,
        );
      }
      if (
        credential.exchangeId &&
        (options.observeDone ||
          options.cleanupPending ||
          metadata.exchange_deleted)
      ) {
        await this.exchanges.setCleanupState(
          credential.tenantId,
          credential.connectorId,
          credential.exchangeId,
          credential.externalId!,
          metadata.exchange_deleted
            ? ExchangeCleanupState.COMPLETED
            : ExchangeCleanupState.PENDING,
          manager,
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
        current.externalId !== credential.externalId ||
        current.exchangeId !== credential.exchangeId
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
      // Confirmed issuance supersedes an unissued offer, failure, or expiry,
      // but must not undo a revocation. Commit this before remote deletion.
      switch (current.state) {
        case CredentialState.OFFERED:
        case CredentialState.FAILED:
        case CredentialState.EXPIRED:
          current.state = CredentialState.ISSUED;
          // A missing timestamp records when confirmation was recovered.
          current.issuedAt ??= new Date();
          break;
        case CredentialState.ISSUED:
        case CredentialState.REVOKED:
          break;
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

  private provesNoIssuance(
    exchange: CredentialExchange,
    credential: Credential | null,
  ): boolean {
    return (
      exchange.issueSubmission === 'not-submitted' &&
      credential?.state !== CredentialState.ISSUED &&
      credential?.state !== CredentialState.REVOKED
    );
  }

  private async setCleanupState(
    tenantId: string,
    connectorId: string,
    exchangeId: string,
    externalId: string,
    state: ExchangeCleanupState,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.exchanges.setCleanupState(
        tenantId,
        connectorId,
        exchangeId,
        externalId,
        state,
        manager,
      );
    });
  }
}
