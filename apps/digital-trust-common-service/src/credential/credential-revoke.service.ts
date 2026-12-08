import { createHash } from 'node:crypto';

import { ConflictException, HttpStatus, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { API_BASE_PATH } from '../common/constants/api-version.constants';
import { isUniqueConstraintViolation } from '../common/postgres-error';
import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { OperationState } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';

import {
  CREDENTIAL_REVOKE_IDEMPOTENCY_UNIQUE_INDEX,
  CredentialRevokeIdempotency,
} from './credential-revoke-idempotency.entity';
import { CredentialRevokeIdempotencyRepository } from './credential-revoke-idempotency.repository';
import {
  classifyRevocation,
  RevocationClassificationKind,
  REVOCATION_MARK_STATUS,
} from './credential-revoke.pure';
import { Credential } from './credential.entity';
import { CredentialRepository } from './credential.repository';
import type { RevokeCredentialResultData } from './dto/revoke-credentials-response.dto';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface RevokeCredentialsSubmission {
  statusCode: HttpStatus.OK;
  body: OperationResponseDto;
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
    publish?: boolean,
  ): Promise<RevokeCredentialsSubmission> {
    const requestBody = { ids, ...(publish !== undefined ? { publish } : {}) };
    const requestHash = createHash('sha256')
      .update(JSON.stringify(requestBody))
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

        const batchId = await this.createBatch(tenantId, requestBody, manager);
        const credentials = await this.lockCredentials(tenantId, ids, manager);
        const results = await this.markBatch(
          tenantId,
          ids,
          credentials,
          now,
          batchId,
          manager,
        );
        const body = await this.completeBatch(
          tenantId,
          batchId,
          results,
          manager,
        );
        const submission: RevokeCredentialsSubmission = {
          statusCode: HttpStatus.OK,
          body,
        };

        if (idempotencyKey !== undefined) {
          await this.saveIdempotencyResponse(
            tenantId,
            idempotencyKey,
            requestHash,
            submission,
            now,
            manager,
          );
        }

        return submission;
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
        if (existing && existing.expiresAt.getTime() > now.getTime()) {
          return this.replay(existing, requestHash, now);
        }
      }

      throw error;
    }
  }

  private async createBatch(
    tenantId: string,
    requestBody: { ids: string[]; publish?: boolean },
    manager: EntityManager,
  ): Promise<string> {
    const batch = await this.operationService.createOperation(
      {
        tenantId,
        type: OPERATION_TYPE.CREDENTIAL_REVOKE_BATCH,
        request: {
          method: 'POST',
          path: `${API_BASE_PATH}/tenants/${tenantId}/credentials/revoke`,
          body: requestBody,
        },
      },
      manager,
    );
    return batch.id;
  }

  private async lockCredentials(
    tenantId: string,
    ids: string[],
    manager: EntityManager,
  ): Promise<Map<string, Credential | null>> {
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
    return credentials;
  }

  private async markBatch(
    tenantId: string,
    ids: string[],
    credentials: Map<string, Credential | null>,
    now: Date,
    batchId: string,
    manager: EntityManager,
  ): Promise<RevokeCredentialResultData[]> {
    const results: RevokeCredentialResultData[] = [];
    for (const credentialId of ids) {
      results.push(
        await this.markForRevocation(
          tenantId,
          credentialId,
          credentials.get(credentialId) ?? null,
          now,
          batchId,
          manager,
        ),
      );
    }
    return results;
  }

  private async completeBatch(
    tenantId: string,
    batchId: string,
    results: RevokeCredentialResultData[],
    manager: EntityManager,
  ): Promise<OperationResponseDto> {
    const failed = results.filter((result) => result.status === 'failed');
    const operation = await this.operationService.transitionState(
      batchId,
      failed.length ? OperationState.FAILED : OperationState.COMPLETED,
      {
        total: results.length,
        completed: results.length - failed.length,
        failed: failed.length,
        errors: failed.slice(0, 100).map((result) => ({
          id: result.operation_id,
          ...result.error,
        })),
        results,
      },
      manager,
      tenantId,
    );
    return OperationResponseDto.fromEntity(operation);
  }

  private async saveIdempotencyResponse(
    tenantId: string,
    idempotencyKey: string,
    requestHash: string,
    submission: RevokeCredentialsSubmission,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    const { body, statusCode } = submission;
    const record = this.idempotencyRepository.create({
      tenantId,
      idempotencyKey,
      requestHash,
      responseStatus: statusCode,
      responseBody: {
        ...body,
        createdAt: body.createdAt.toISOString(),
        updatedAt: body.updatedAt.toISOString(),
      },
      expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
    });
    await this.idempotencyRepository.save(record, manager);
  }

  private async markForRevocation(
    tenantId: string,
    credentialId: string,
    credential: Credential | null,
    now: Date,
    batchId: string,
    manager: EntityManager,
  ): Promise<RevokeCredentialResultData> {
    const classification = classifyRevocation(credential);
    const request = {
      tenantId,
      type: OPERATION_TYPE.CREDENTIAL_REVOKE,
      batchId,
      request: {
        method: 'POST',
        path: `${API_BASE_PATH}/tenants/${tenantId}/credentials/revoke`,
        body: { ids: [credentialId] },
      },
    };
    if (classification.kind === RevocationClassificationKind.FAILED) {
      const operation = await this.operationService.createOperation(
        request,
        manager,
      );
      await this.operationService.transitionState(
        operation.id,
        OperationState.FAILED,
        classification.error,
        manager,
        tenantId,
      );
      return {
        credential_id: credentialId,
        status: 'failed',
        error: classification.error,
        operation_id: operation.id,
      };
    }
    if (classification.kind === RevocationClassificationKind.ALREADY_MARKED) {
      const result = {
        credential_id: credentialId,
        status: REVOCATION_MARK_STATUS,
      } satisfies RevokeCredentialResultData;
      const operation = await this.operationService.createCompleted(
        request,
        result,
        manager,
      );
      return { ...result, operation_id: operation.id };
    }

    const result = {
      credential_id: credentialId,
      status: REVOCATION_MARK_STATUS,
    } satisfies RevokeCredentialResultData;
    const operation = await this.operationService.createCompleted(
      {
        ...request,
        externalId: classification.externalId,
      },
      result,
      manager,
    );

    classification.credential.metadata = {
      ...classification.credential.metadata,
      revocation_request: {
        status: REVOCATION_MARK_STATUS,
        requested_at: now.toISOString(),
        operation_id: operation.id,
      },
    };
    await this.credentialRepository.save(classification.credential, manager);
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

    return { ...result, operation_id: operation.id };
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

    const stored = record.responseBody;
    if (typeof stored.id !== 'string') {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'Idempotency-Key cannot be replayed; use a new key',
      });
    }
    const body = Object.assign(new OperationResponseDto(), stored, {
      createdAt: new Date(stored.createdAt),
      updatedAt: new Date(stored.updatedAt),
    });
    return {
      statusCode: record.responseStatus,
      body,
    };
  }
}
