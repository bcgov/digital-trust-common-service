import { createHash } from 'node:crypto';

import { AdapterError, PublishRevocationsStatus } from '@app/credential-ports';
import {
  ConflictException,
  InternalServerErrorException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

import { AdapterRegistry } from '../adapter-registry/adapter-registry.service';
import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { isUniqueConstraintViolation } from '../common/postgres-error';
import { IssuanceProfileRepository } from '../issuance-profile/issuance-profile.repository';
import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';

import {
  assertNever,
  buildPublishRevocationsOperationRequest,
  planCredentialRevocationPublish,
  PUBLISHABLE_CREDENTIAL_FORMATS,
  resolvePublishStatus,
  resolveTargetPublishOutcome,
  summarizePublishOutcomes,
  TargetPublishStatus,
} from './credential-revocation-publish.pure';
import type {
  PublishExecutionSummary,
  PublishRevocationsFilter,
  PublishTarget,
  TargetPublishOutcome,
} from './credential-revocation-publish.pure';
import {
  CREDENTIAL_REVOKE_IDEMPOTENCY_UNIQUE_INDEX,
  CredentialRevokeIdempotency,
} from './credential-revoke-idempotency.entity';
import { CredentialRevokeIdempotencyRepository } from './credential-revoke-idempotency.repository';
import { CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface PublishRevocationsSubmission {
  statusCode: HttpStatus.OK | HttpStatus.ACCEPTED;
  body: OperationResponseDto;
}

@Injectable()
export class CredentialRevocationPublishService {
  private readonly logger = new Logger(CredentialRevocationPublishService.name);

  public constructor(
    private readonly issuanceProfileRepository: IssuanceProfileRepository,
    private readonly credentialRepository: CredentialRepository,
    private readonly idempotencyRepository: CredentialRevokeIdempotencyRepository,
    private readonly adapterRegistry: AdapterRegistry,
    private readonly operationService: OperationService,
    private readonly domainAudit: DomainAuditService,
    private readonly dataSource: DataSource,
  ) {}

  public async publish(
    tenantId: string,
    filter: PublishRevocationsFilter,
    idempotencyKey?: string,
  ): Promise<PublishRevocationsSubmission> {
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          operation: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
          issuance_profile_id: filter.issuanceProfileId,
        }),
      )
      .digest('hex');
    const now = new Date();

    if (idempotencyKey === undefined) {
      const operation = await this.executePublish(tenantId, filter);
      return {
        statusCode: resolvePublishStatus(operation.state),
        body: OperationResponseDto.fromEntity(operation),
      };
    }

    return this.dataSource.transaction(async (manager) => {
      await this.acquireIdempotencyLock(manager, tenantId, idempotencyKey);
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

      const operation = await this.executePublish(tenantId, filter);
      const submission: PublishRevocationsSubmission = {
        statusCode: resolvePublishStatus(operation.state),
        body: OperationResponseDto.fromEntity(operation),
      };

      return this.persistIdempotencyOrReplay(
        tenantId,
        idempotencyKey,
        requestHash,
        submission,
        now,
        manager,
      );
    });
  }

  private async acquireIdempotencyLock(
    manager: EntityManager,
    tenantId: string,
    idempotencyKey: string,
  ): Promise<void> {
    if (typeof manager.query !== 'function') return;

    try {
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
        [tenantId, idempotencyKey],
      );
    } catch (error) {
      const errorDetail =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
      this.logger.error(
        `Failed to acquire idempotency lock for tenant ${tenantId}: ${errorDetail}`,
      );
      throw new InternalServerErrorException(
        'Failed to process publish request idempotently',
      );
    }
  }

  private async executePublish(
    tenantId: string,
    filter: PublishRevocationsFilter,
  ): Promise<Operation> {
    if (filter.issuanceProfileId !== null) {
      const profile = await this.issuanceProfileRepository.findByIdForTenant(
        tenantId,
        filter.issuanceProfileId,
      );
      if (!profile) {
        throw new NotFoundException(
          `Issuance profile '${filter.issuanceProfileId}' not found`,
        );
      }
    }

    const pending =
      await this.credentialRepository.findPendingRevocationPublish(tenantId, {
        formats: PUBLISHABLE_CREDENTIAL_FORMATS,
        ...(filter.issuanceProfileId === null
          ? {}
          : { issuanceProfileId: filter.issuanceProfileId }),
      });
    const plan = planCredentialRevocationPublish(pending);
    const operationRequest = buildPublishRevocationsOperationRequest(
      tenantId,
      filter,
    );

    if (plan.targets.length === 0 && plan.failures.length === 0) {
      const noopSummary = summarizePublishOutcomes([], filter);
      const completedOperation = await this.operationService.createCompleted(
        {
          tenantId,
          type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
          request: operationRequest,
        },
        noopSummary.result,
      );

      await this.emitAudit(
        tenantId,
        filter,
        completedOperation.id,
        noopSummary,
      );
      return completedOperation;
    }

    const operation = await this.operationService.createOperation({
      tenantId,
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      request: operationRequest,
    });

    const outcomes = await Promise.all(
      plan.targets.map((target) => this.executeTarget(tenantId, target)),
    );
    const summary = summarizePublishOutcomes(outcomes, filter, plan.failures);
    const settledOperation = await this.operationService.transitionState(
      operation.id,
      summary.state,
      summary.result,
    );

    await this.emitAudit(tenantId, filter, settledOperation.id, summary);
    return settledOperation;
  }

  private async persistIdempotencyOrReplay(
    tenantId: string,
    idempotencyKey: string,
    requestHash: string,
    submission: PublishRevocationsSubmission,
    now: Date,
    manager?: EntityManager,
  ): Promise<PublishRevocationsSubmission> {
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

    try {
      await this.idempotencyRepository.save(record, manager);
      return submission;
    } catch (error) {
      if (
        isUniqueConstraintViolation(
          error,
          CREDENTIAL_REVOKE_IDEMPOTENCY_UNIQUE_INDEX,
        )
      ) {
        const existing = await this.idempotencyRepository.findForTenant(
          tenantId,
          idempotencyKey,
          manager,
        );
        if (existing && existing.expiresAt.getTime() > now.getTime()) {
          return this.replay(existing, requestHash, now);
        }
      }
      throw error;
    }
  }

  private replay(
    record: CredentialRevokeIdempotency,
    requestHash: string,
    now: Date,
  ): PublishRevocationsSubmission {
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

  private async executeTarget(
    tenantId: string,
    target: PublishTarget,
  ): Promise<TargetPublishOutcome> {
    const credentialIds = target.entries.map((entry) => entry.credentialId);
    const failed = (code: string, message: string): TargetPublishOutcome => ({
      status: TargetPublishStatus.FAILED,
      connectorId: target.connectorId,
      format: target.format,
      code,
      message,
      credentialIds,
    });

    try {
      const { adapter, context } = await this.adapterRegistry.resolve(
        tenantId,
        target.format,
        { connectorId: target.connectorId },
      );

      const publishResult = await adapter.publishRevocations(context, {
        entries: target.entries.map(
          ({ statusListId, index, notifyConnectionId }) => ({
            statusListId,
            index,
            ...(notifyConnectionId === undefined ? {} : { notifyConnectionId }),
          }),
        ),
      });

      switch (publishResult.status) {
        case PublishRevocationsStatus.PUBLISHED: {
          const outcome = resolveTargetPublishOutcome(
            target,
            publishResult.published,
          );
          await this.markRevoked(tenantId, outcome.revokedCredentialIds);
          return outcome;
        }
        case PublishRevocationsStatus.PENDING:
          this.logger.warn(
            `Connector ${target.connectorId} deferred revocation publishing for tenant ${tenantId}; asynchronous publishing is not supported yet`,
          );
          return failed(
            'ASYNC_PUBLISH_UNSUPPORTED',
            'Connector deferred publishing, which is not supported',
          );
        default:
          return assertNever(publishResult);
      }
    } catch (error) {
      if (error instanceof AdapterError) {
        this.logger.warn(
          `Publish revocations failed for tenant ${tenantId} connector ${target.connectorId}: ${error.code} - ${error.message}`,
        );
        return failed(error.code, error.message);
      }

      const errorDetail =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
      this.logger.error(
        `Unexpected error publishing revocations for tenant ${tenantId} connector ${target.connectorId}: ${errorDetail}`,
      );
      return failed(
        'UNEXPECTED_ERROR',
        'Unexpected error while publishing revocations',
      );
    }
  }

  private async markRevoked(
    tenantId: string,
    credentialIds: readonly string[],
  ): Promise<void> {
    if (credentialIds.length === 0) return;

    const revokedAt = new Date();
    await this.dataSource.transaction(async (manager) => {
      for (const id of credentialIds) {
        await this.credentialRepository.updateStateIfForward(
          id,
          tenantId,
          CredentialState.REVOKED,
          [CredentialState.ISSUED],
          { at: revokedAt },
          manager,
        );
      }
    });
  }

  private async emitAudit(
    tenantId: string,
    filter: PublishRevocationsFilter,
    operationId: string,
    summary: PublishExecutionSummary,
  ): Promise<void> {
    const scopeMetadata =
      filter.issuanceProfileId === null
        ? {}
        : { issuanceProfileId: filter.issuanceProfileId };

    await this.domainAudit.emit({
      tenantId,
      action: AuditAction.REVOKE,
      resourceType: 'revocation_list',
      resourceId: filter.issuanceProfileId ?? tenantId,
      metadata: {
        operationId,
        state: summary.state,
        publishedCount: summary.publishedCount,
        ...scopeMetadata,
      },
    });
  }
}
