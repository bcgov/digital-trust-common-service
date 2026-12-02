import { createHash } from 'node:crypto';

import { ConflictException, HttpStatus, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { API_BASE_PATH } from '../common/constants/api-version.constants';
import { isUniqueConstraintViolation } from '../common/postgres-error';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { OperationState } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';

import {
  CREDENTIAL_REVOKE_IDEMPOTENCY_UNIQUE_INDEX,
  CredentialRevokeIdempotency,
} from './credential-revoke-idempotency.entity';
import { CredentialRevokeIdempotencyRepository } from './credential-revoke-idempotency.repository';
import { Credential, CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';
import type {
  RevokeCredentialResultData,
  RevokeCredentialsResponseData,
} from './dto/revoke-credentials-response.dto';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const REVOCATION_MARK_STATUS = 'marked_for_revocation';

const REVOCABLE_FORMATS: ReadonlySet<CredentialDefinitionFormat> = new Set([
  CredentialDefinitionFormat.ANONCREDS,
]);

export interface RevokeCredentialsSubmission {
  statusCode: HttpStatus.OK | HttpStatus.ACCEPTED;
  body: RevokeCredentialsResponseData;
}

@Injectable()
export class CredentialRevokeService {
  public constructor(
    private readonly credentialRepository: CredentialRepository,
    private readonly idempotencyRepository: CredentialRevokeIdempotencyRepository,
    private readonly operationService: OperationService,
    private readonly domainAudit: DomainAuditService,
    private readonly dataSource: DataSource,
  ) {}

  public async revoke(
    tenantId: string,
    ids: string[],
    idempotencyKey?: string,
  ): Promise<RevokeCredentialsSubmission> {
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ ids }))
      .digest('hex');
    const now = new Date();

    try {
      return await this.dataSource.transaction(async (manager) => {
        if (idempotencyKey !== undefined) {
          await this.idempotencyRepository.deleteExpiredForTenant(
            tenantId,
            now,
            manager,
          );
          const existing = await this.idempotencyRepository.findForTenant(
            tenantId,
            idempotencyKey,
            manager,
          );

          if (existing) {
            return this.replay(existing, requestHash, now);
          }
        }

        const credentials = new Map<string, Credential | null>();
        for (const credentialId of [...ids].sort()) {
          credentials.set(
            credentialId,
            await this.credentialRepository.findByIdForTenant(
              credentialId,
              tenantId,
              manager,
            ),
          );
        }

        const results: RevokeCredentialResultData[] = [];
        for (const credentialId of ids) {
          results.push(
            await this.markForRevocation(
              tenantId,
              credentialId,
              credentials.get(credentialId) ?? null,
              manager,
            ),
          );
        }

        const body = { results };
        const statusCode = results.some((result) => result.status === 'pending')
          ? HttpStatus.ACCEPTED
          : HttpStatus.OK;

        if (idempotencyKey !== undefined) {
          const record = this.idempotencyRepository.create({
            tenantId,
            idempotencyKey,
            requestHash,
            responseStatus: statusCode,
            responseBody: body,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          });
          await this.idempotencyRepository.save(record, manager);
        }

        return { statusCode, body };
      });
    } catch (error) {
      if (
        idempotencyKey !== undefined &&
        isUniqueConstraintViolation(
          error,
          CREDENTIAL_REVOKE_IDEMPOTENCY_UNIQUE_INDEX,
        )
      ) {
        const existing = await this.idempotencyRepository.findForTenant(
          tenantId,
          idempotencyKey,
        );
        const replayTime = new Date();
        if (existing && existing.expiresAt.getTime() > replayTime.getTime()) {
          return this.replay(existing, requestHash, replayTime);
        }
      }

      throw error;
    }
  }

  private async markForRevocation(
    tenantId: string,
    credentialId: string,
    credential: Credential | null,
    manager: EntityManager,
  ): Promise<RevokeCredentialResultData> {
    if (!credential) {
      return this.failed(
        credentialId,
        'CREDENTIAL_NOT_FOUND',
        'Credential not found',
      );
    }

    if (
      this.hasRevocationMark(credential.metadata) ||
      credential.state === CredentialState.REVOKED
    ) {
      return { credential_id: credentialId, status: REVOCATION_MARK_STATUS };
    }

    if (credential.state !== CredentialState.ISSUED) {
      return this.failed(
        credentialId,
        'CREDENTIAL_NOT_ISSUED',
        'Credential is not in an issued state',
      );
    }

    if (!REVOCABLE_FORMATS.has(credential.format)) {
      return this.failed(
        credentialId,
        'REVOCATION_NOT_SUPPORTED',
        `Credential format '${credential.format}' does not support revocation`,
      );
    }

    if (!credential.externalId) {
      return this.failed(
        credentialId,
        'EXTERNAL_CREDENTIAL_ID_MISSING',
        'Credential has no adapter-assigned identifier',
      );
    }

    const requestedAt = new Date().toISOString();
    const result = {
      credential_id: credentialId,
      status: REVOCATION_MARK_STATUS,
    } satisfies RevokeCredentialResultData;
    const operation = await this.operationService.createCompleted(
      {
        tenantId,
        type: OPERATION_TYPE.CREDENTIAL_REVOKE,
        request: {
          method: 'POST',
          path: `${API_BASE_PATH}/tenants/${tenantId}/credentials/revoke`,
          body: { ids: [credentialId] },
        },
        externalId: credential.externalId,
      },
      result,
      manager,
    );

    credential.metadata = {
      ...credential.metadata,
      revocation_request: {
        status: REVOCATION_MARK_STATUS,
        requested_at: requestedAt,
        operation_id: operation.id,
      },
    };
    await this.credentialRepository.save(credential, manager);
    await this.domainAudit.emit(
      {
        tenantId,
        action: AuditAction.REVOKE,
        resourceType: 'credential',
        resourceId: credentialId,
        metadata: {
          state: OperationState.COMPLETED,
          status: REVOCATION_MARK_STATUS,
        },
      },
      manager,
    );

    return result;
  }

  private hasRevocationMark(metadata: Record<string, unknown>): boolean {
    const revocation = metadata.revocation_request;
    return (
      typeof revocation === 'object' &&
      revocation !== null &&
      'status' in revocation &&
      revocation.status === REVOCATION_MARK_STATUS
    );
  }

  private failed(
    credentialId: string,
    code: string,
    message: string,
  ): RevokeCredentialResultData {
    return {
      credential_id: credentialId,
      status: 'failed',
      error: { code, message },
    };
  }

  private replay(
    record: CredentialRevokeIdempotency,
    requestHash: string,
    now: Date,
  ): RevokeCredentialsSubmission {
    if (record.expiresAt.getTime() <= now.getTime()) {
      throw new Error('Expired idempotency record was not removed');
    }
    if (record.requestHash !== requestHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'Idempotency-Key was already used with a different request body',
      });
    }

    return {
      statusCode: record.responseStatus,
      body: record.responseBody,
    };
  }
}
