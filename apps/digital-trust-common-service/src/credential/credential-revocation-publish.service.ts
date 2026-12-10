import { AdapterError } from '@app/credential-ports';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { AdapterRegistry } from '../adapter-registry/adapter-registry.service';
import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { IssuanceProfileRepository } from '../issuance-profile/issuance-profile.repository';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';

import {
  assertNever,
  buildPublishRevocationsOperationRequest,
  planCredentialRevocationPublish,
  PUBLISHABLE_CREDENTIAL_FORMATS,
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
import { CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';

@Injectable()
export class CredentialRevocationPublishService {
  private readonly logger = new Logger(CredentialRevocationPublishService.name);

  public constructor(
    private readonly issuanceProfileRepository: IssuanceProfileRepository,
    private readonly credentialRepository: CredentialRepository,
    private readonly adapterRegistry: AdapterRegistry,
    private readonly operationService: OperationService,
    private readonly domainAudit: DomainAuditService,
    private readonly dataSource: DataSource,
  ) {}

  public async publish(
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
        case 'published': {
          const outcome = resolveTargetPublishOutcome(
            target,
            publishResult.published,
          );
          await this.markRevoked(tenantId, outcome.revokedCredentialIds);
          return outcome;
        }
        case 'pending':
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
