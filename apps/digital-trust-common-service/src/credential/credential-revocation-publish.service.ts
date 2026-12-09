import { AdapterError } from '@app/credential-ports';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import { AdapterRegistry } from '../adapter-registry/adapter-registry.service';
import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { CredentialDefinitionRepository } from '../credential-definition/credential-definition.repository';
import { IssuanceProfileRepository } from '../issuance-profile/issuance-profile.repository';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';

import {
  assertNever,
  buildPublishRevocationsOperationRequest,
  planProfileRevocationPublish,
  planTenantRevocationPublish,
  PublishPlanErrorKind,
  PublishPlanKind,
  summarizePublishOutcomes,
  TargetPublishStatus,
} from './credential-revocation-publish.pure';
import type {
  PublishExecutionSummary,
  PublishRevocationsError,
  PublishRevocationsFilter,
  PublishRevocationsPlan,
  PublishTarget,
  TargetPublishOutcome,
} from './credential-revocation-publish.pure';

@Injectable()
export class CredentialRevocationPublishService {
  private readonly logger = new Logger(CredentialRevocationPublishService.name);

  public constructor(
    private readonly issuanceProfileRepository: IssuanceProfileRepository,
    private readonly credentialDefinitionRepository: CredentialDefinitionRepository,
    private readonly adapterRegistry: AdapterRegistry,
    private readonly operationService: OperationService,
    private readonly domainAudit: DomainAuditService,
  ) {}

  public async publish(
    tenantId: string,
    filter: PublishRevocationsFilter,
  ): Promise<Operation> {
    const plan = await this.resolvePlan(tenantId, filter);
    const operationRequest = buildPublishRevocationsOperationRequest(
      tenantId,
      filter,
    );

    if (plan.kind === PublishPlanKind.NOOP) {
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
    const summary = summarizePublishOutcomes(outcomes, filter);
    const settledOperation = await this.operationService.transitionState(
      operation.id,
      summary.state,
      summary.result,
    );

    await this.emitAudit(tenantId, filter, settledOperation.id, summary);
    return settledOperation;
  }

  private async resolvePlan(
    tenantId: string,
    filter: PublishRevocationsFilter,
  ): Promise<PublishRevocationsPlan> {
    if (filter.issuanceProfileId !== null) {
      const profile = await this.issuanceProfileRepository.findByIdForTenant(
        tenantId,
        filter.issuanceProfileId,
      );
      const definition = profile
        ? await this.credentialDefinitionRepository.findByIdForTenant(
            tenantId,
            profile.credentialDefinitionId,
          )
        : null;

      const planResult = planProfileRevocationPublish({
        issuanceProfileId: filter.issuanceProfileId,
        profile,
        definition,
      });

      if (!planResult.ok) {
        throw this.toHttpException(planResult.error);
      }

      return planResult.value;
    }

    const definitions =
      await this.credentialDefinitionRepository.findByTenantId(tenantId);
    return planTenantRevocationPublish(definitions);
  }

  private async executeTarget(
    tenantId: string,
    target: PublishTarget,
  ): Promise<TargetPublishOutcome> {
    try {
      const { adapter, context } = await this.adapterRegistry.resolve(
        tenantId,
        target.format,
        { connectorId: target.connectorId },
      );

      const request =
        target.credentialDefinitionId === undefined
          ? undefined
          : { credentialDefinitionId: target.credentialDefinitionId };

      const publishResult = await adapter.publishRevocations(context, request);

      switch (publishResult.status) {
        case 'published':
          return {
            status: TargetPublishStatus.PUBLISHED,
            connectorId: target.connectorId,
            format: target.format,
            published: publishResult.published,
          };
        case 'pending':
          this.logger.warn(
            `Connector ${target.connectorId} deferred revocation publishing for tenant ${tenantId}; asynchronous publishing is not supported yet`,
          );

          return {
            status: TargetPublishStatus.FAILED,
            connectorId: target.connectorId,
            format: target.format,
            code: 'ASYNC_PUBLISH_UNSUPPORTED',
            message: 'Connector deferred publishing, which is not supported',
          };
        default:
          return assertNever(publishResult);
      }
    } catch (error) {
      if (error instanceof AdapterError) {
        this.logger.warn(
          `Publish revocations failed for tenant ${tenantId} connector ${target.connectorId}: ${error.code} - ${error.message}`,
        );

        return {
          status: TargetPublishStatus.FAILED,
          connectorId: target.connectorId,
          format: target.format,
          code: error.code,
          message: error.message,
        };
      }

      const errorDetail =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
      this.logger.error(
        `Unexpected error publishing revocations for tenant ${tenantId} connector ${target.connectorId}: ${errorDetail}`,
      );

      return {
        status: TargetPublishStatus.FAILED,
        connectorId: target.connectorId,
        format: target.format,
        code: 'UNEXPECTED_ERROR',
        message: 'Unexpected error while publishing revocations',
      };
    }
  }

  private toHttpException(error: PublishRevocationsError): Error {
    switch (error.kind) {
      case PublishPlanErrorKind.ISSUANCE_PROFILE_NOT_FOUND:
        return new NotFoundException(
          `Issuance profile '${error.issuanceProfileId}' not found`,
        );
      case PublishPlanErrorKind.CREDENTIAL_DEFINITION_NOT_FOUND:
        return new NotFoundException(
          `Credential definition '${error.credentialDefinitionId}' not found`,
        );
      case PublishPlanErrorKind.UNSUPPORTED_FORMAT:
        return new BadRequestException(
          `Revocation publishing is not supported for credential format '${error.format}'`,
        );
      default:
        return assertNever(error);
    }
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
