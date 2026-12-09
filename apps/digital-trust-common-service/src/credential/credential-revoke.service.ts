import { createHash, randomUUID } from 'node:crypto';

import { ConflictException, HttpStatus, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { API_BASE_PATH } from '../common/constants/api-version.constants';
import { isUniqueConstraintViolation } from '../common/postgres-error';
import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import {
  CreateTerminalOperationInput,
  OperationService,
  OperationTenantContext,
} from '../operation/operation.service';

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

interface PlannedRevocation {
  operation: CreateTerminalOperationInput;
  result: RevokeCredentialResultData;
  credential?: Credential;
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

        const context = await this.operationService.getTenantContext(
          tenantId,
          manager,
        );
        const batch = await this.createBatch(tenantId, requestBody, context);
        const credentials = await this.lockCredentials(tenantId, ids, manager);
        const results = await this.markBatch(
          tenantId,
          ids,
          credentials,
          now,
          batch,
          context,
        );
        const body = await this.completeBatch(
          tenantId,
          batch.id,
          results,
          context,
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
    context: OperationTenantContext,
  ): Promise<Operation> {
    return this.operationService.createOperation(
      {
        tenantId,
        type: OPERATION_TYPE.CREDENTIAL_REVOKE_BATCH,
        request: {
          method: 'POST',
          path: `${API_BASE_PATH}/tenants/${tenantId}/credentials/revoke`,
          body: requestBody,
        },
      },
      context.manager,
      context,
    );
  }

  private async lockCredentials(
    tenantId: string,
    ids: string[],
    manager: EntityManager,
  ): Promise<Map<string, Credential | null>> {
    const credentials =
      await this.credentialRepository.findByIdsForTenantForUpdate(
        ids,
        tenantId,
        manager,
      );
    return new Map(
      credentials.map((credential) => [
        credential.id.toLowerCase(),
        credential,
      ]),
    );
  }

  private async markBatch(
    tenantId: string,
    ids: string[],
    credentials: Map<string, Credential | null>,
    now: Date,
    batch: Operation,
    context: OperationTenantContext,
  ): Promise<RevokeCredentialResultData[]> {
    const planned = ids.map((credentialId) =>
      this.planRevocation(
        tenantId,
        credentialId,
        credentials.get(credentialId.toLowerCase()) ?? null,
        now,
        batch.id,
      ),
    );
    await this.operationService.createTerminalOperations(
      planned.map((item) => item.operation),
      batch.createdAt,
      context,
    );
    const marked = planned.filter(
      (item): item is PlannedRevocation & { credential: Credential } =>
        item.credential !== undefined,
    );
    await this.credentialRepository.saveRevocationMarks(
      tenantId,
      marked.map((item) => item.credential),
      context.manager,
    );
    for (const item of marked) {
      await this.domainAudit.emit(
        {
          tenantId,
          action: AuditAction.REVOKE,
          resourceType: 'credential',
          resourceId: item.result.credential_id,
          metadata: {
            state: OperationState.COMPLETED,
            status: REVOCATION_MARK_STATUS,
          },
        },
        context.manager,
      );
    }
    return planned.map((item) => item.result);
  }

  private async completeBatch(
    tenantId: string,
    batchId: string,
    results: RevokeCredentialResultData[],
    context: OperationTenantContext,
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
      context.manager,
      tenantId,
      undefined,
      context,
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

  private planRevocation(
    tenantId: string,
    credentialId: string,
    credential: Credential | null,
    now: Date,
    batchId: string,
  ): PlannedRevocation {
    const classification = classifyRevocation(credential);
    const operationId = randomUUID();
    const request = {
      id: operationId,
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
      return {
        operation: {
          ...request,
          state: OperationState.FAILED,
          result: classification.error,
        },
        result: {
          credential_id: credentialId,
          status: 'failed',
          error: classification.error,
          operation_id: operationId,
        },
      };
    }
    const result = {
      credential_id: credentialId,
      status: REVOCATION_MARK_STATUS,
    } satisfies RevokeCredentialResultData;
    const operation: CreateTerminalOperationInput = {
      ...request,
      state: OperationState.COMPLETED,
      result,
      ...(classification.kind === RevocationClassificationKind.MARKABLE
        ? { externalId: classification.externalId }
        : {}),
    };
    if (classification.kind === RevocationClassificationKind.ALREADY_MARKED) {
      return {
        operation,
        result: { ...result, operation_id: operationId },
      };
    }

    classification.credential.metadata = {
      ...classification.credential.metadata,
      revocation_request: {
        status: REVOCATION_MARK_STATUS,
        requested_at: now.toISOString(),
        operation_id: operationId,
      },
    };
    return {
      operation,
      result: { ...result, operation_id: operationId },
      credential: classification.credential,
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
