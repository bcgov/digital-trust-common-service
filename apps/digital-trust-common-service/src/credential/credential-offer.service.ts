import { isRecord } from '@app/common/is-record';
import {
  AdapterError,
  CredentialExchangeState,
  CredentialFormat as PortCredentialFormat,
  OfferCredentialRequest,
  validateOfferCredentialRequest,
} from '@app/credential-ports';
import { JOB_QUEUES } from '@app/pg-boss';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { isUUID } from 'class-validator';
import { DataSource } from 'typeorm';

import { AdapterRegistry } from '../adapter-registry/adapter-registry.service';
import { ResolvedAdapter } from '../adapter-registry/adapter-registry.types';
import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { API_BASE_PATH } from '../common/constants/api-version.constants';
import { ConnectionService } from '../connection/connection.service';
import {
  CredentialDefinition,
  CredentialDefinitionFormat,
  CredentialDefinitionStatus,
  isCredentialDefinitionReadyForIssuance,
} from '../credential-definition/credential-definition.entity';
import { CredentialDefinitionRepository } from '../credential-definition/credential-definition.repository';
import {
  CredentialDefinitionService,
  toPortCredentialFormat,
} from '../credential-definition/credential-definition.service';
import { CredentialExchangeCleanupScheduler } from '../credential-exchange/credential-exchange-cleanup.scheduler';
import { CredentialExchangeRepository } from '../credential-exchange/credential-exchange.repository';
import { CredentialExchangeService } from '../credential-exchange/credential-exchange.service';
import {
  ProfileClaims,
  validateClaims,
} from '../issuance-profile/claims-schema';
import { IssuanceDeliveryDto } from '../issuance-profile/dto/issuance-delivery.dto';
import {
  IssuanceProfile,
  IssuanceProfileStatus,
} from '../issuance-profile/issuance-profile.entity';
import { IssuanceProfileRepository } from '../issuance-profile/issuance-profile.repository';
import { JobsService } from '../jobs/jobs.service';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import { OperationStepState } from '../operation/operation.entity';
import { OperationRepository } from '../operation/operation.repository';
import { OperationService } from '../operation/operation.service';
import {
  credentialStatesBelow,
  credentialOfferSteps,
  operationStatesBelow,
  type ProtocolOutcome,
  resolveProtocolOutcome,
} from '../protocol-state-change/state-mapping';

import { Credential, CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';
import { OfferCredentialRequestDto } from './dto/offer-credential-request.dto';

/**
 * Profile configuration needed to build the port request and credential.
 */
interface ResolvedCredentialSource {
  /** Local DB UUID — only for internal profile/metadata relationships. */
  readonly credentialDefinitionId: string;
  /**
   * The connector/ledger `cred_def_id` (CredentialDefinition.credDefId) —
   * this, not the local UUID, is what the adapter/Traction needs.
   */
  readonly externalCredentialDefinitionId: string;
  readonly format: CredentialDefinitionFormat;
  readonly connectorId?: string;
  readonly schemaDefinition: Readonly<Record<string, unknown>>;
  readonly claimsSchema: Readonly<Record<string, unknown>>;
  readonly claims: ProfileClaims;
  readonly mandatoryClaims: readonly string[];
  readonly prepareClaimsForValidation?: (
    claims: Readonly<Record<string, unknown>>,
  ) => { claims: Record<string, unknown>; omittedClaims: string[] };
  readonly delivery: IssuanceDeliveryDto;
  readonly issuanceProfileId: string;
}

/**
 * Backs POST /tenants/:tenantId/credentials/offer.
 *
 * Format and delivery come from the published profile and are currently
 * limited to DIDComm v1. Subject claims are unsigned proposed content.
 *
 * The resulting Operation's `externalId` carries the back-end agent's
 * exchange id: the already-wired protocol.state-change worker correlates
 * later `issue_credential` webhooks back to this Operation/Credential pair
 * by that id (state-mapping.ts's `TOPIC_OPERATION_TYPES.issue_credential`
 * already includes `CREDENTIAL_OFFER`). Explicit reconciliation reuses
 * that same guarded state handling without resending.
 */
@Injectable()
export class CredentialOfferService {
  private readonly logger = new Logger(CredentialOfferService.name);

  public constructor(
    private readonly credentialRepository: CredentialRepository,
    private readonly credentialDefinitionRepository: CredentialDefinitionRepository,
    private readonly issuanceProfileRepository: IssuanceProfileRepository,
    private readonly credentialDefinitionService: CredentialDefinitionService,
    private readonly operationRepository: OperationRepository,
    private readonly operationService: OperationService,
    private readonly adapterRegistry: AdapterRegistry,
    private readonly domainAudit: DomainAuditService,
    private readonly jobsService: JobsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly dataSource: DataSource,
    private readonly connectionService: ConnectionService,
    private readonly exchangeService: CredentialExchangeService,
    private readonly exchanges: CredentialExchangeRepository,
    private readonly cleanupScheduler: CredentialExchangeCleanupScheduler,
  ) {}

  public async reconcile(
    tenantId: string,
    operationId: string,
  ): Promise<Operation> {
    const operation = await this.operationRepository.findByIdForTenant(
      operationId,
      tenantId,
    );
    if (!operation || operation.type !== OPERATION_TYPE.CREDENTIAL_OFFER) {
      throw new NotFoundException('Credential offer operation not found');
    }
    if (!operation.exchangeId) {
      throw new ConflictException(
        'Offer has no linked credential exchange; do not resend',
      );
    }
    await this.exchangeService.reconcile(tenantId, operation.exchangeId);
    const updated = await this.operationRepository.findByIdForTenant(
      operationId,
      tenantId,
    );
    if (!updated)
      throw new NotFoundException('Credential offer operation not found');
    return updated;
  }

  public async offer(
    tenantId: string,
    dto: OfferCredentialRequestDto,
  ): Promise<Operation> {
    if (!dto.delivery?.connectionId || !dto.profileId) {
      throw new BadRequestException(
        'A profile_id and delivery connection are required',
      );
    }

    const source = await this.resolveFromProfile(tenantId, dto.profileId);
    if (source.delivery.protocol !== 'didcomm-v1') {
      throw new BadRequestException(
        'Profile delivery protocol is not supported',
      );
    }
    const portFormat = this.resolvePortFormat(source.format);

    validateClaims(
      source.claimsSchema,
      source.claims,
      dto.claims,
      source.mandatoryClaims,
    );
    if (source.prepareClaimsForValidation) {
      const prepared = source.prepareClaimsForValidation(dto.claims);
      const properties = isRecord(source.claimsSchema.properties)
        ? { ...source.claimsSchema.properties }
        : {};
      const schema = {
        ...source.claimsSchema,
        properties,
      };
      for (const name of prepared.omittedClaims) {
        const property = schema.properties[name];
        if (isRecord(property)) {
          const semanticProperty = { ...property };
          delete semanticProperty.type;
          schema.properties[name] = semanticProperty;
        }
      }
      validateClaims(
        schema,
        source.claims,
        prepared.claims,
        source.mandatoryClaims,
      );
    }

    const offerRequest: OfferCredentialRequest = {
      connectionId: dto.delivery.connectionId,
      credentialDefinitionId: source.externalCredentialDefinitionId,
      format: portFormat,
      claims: dto.claims,
      schemaDefinition: source.schemaDefinition,
      autoIssue: dto.options?.autoIssue ?? true,
    };

    // Final structural gate — the only current caller of this previously
    // unused port-level pre-check — run before any DB writes, same as the
    // adapter pre-flight resolve below.
    const structuralIssue = validateOfferCredentialRequest(offerRequest);

    if (structuralIssue) {
      throw new BadRequestException({
        message: 'Offer request failed validation',
        issues: structuralIssue.issues,
      });
    }

    // Resolved before any DB writes: a connector-configuration problem (no
    // active connector, format not supported by it, ...) must not create
    // stillborn Operation/Credential rows.
    const resolvedAdapter = await this.resolveAdapter(
      tenantId,
      portFormat,
      source.connectorId,
    );
    const connection = await this.connectionService.resolveForIssuance(
      tenantId,
      dto.delivery.connectionId,
      resolvedAdapter.connector.id,
    );

    const { operation, credential } = await this.dataSource.transaction(
      async (manager) => {
        if (source.issuanceProfileId) {
          const profile = await manager.findOne(IssuanceProfile, {
            where: {
              id: source.issuanceProfileId,
              tenantId,
              status: IssuanceProfileStatus.PUBLISHED,
            },
            lock: { mode: 'pessimistic_read' },
          });
          if (!profile) {
            throw new ConflictException(
              'Issuance profile is no longer available for issuance',
            );
          }
        }
        const exchange = await this.exchanges.create(
          {
            tenantId,
            connectorId: resolvedAdapter.connector.id,
            connectionId: connection.id,
            role: 'issuer',
            protocol: source.delivery.protocol,
            format: source.format,
            state: 'pending',
          },
          manager,
        );
        const createdOperation = await this.operationService.createOperation(
          {
            tenantId,
            exchangeId: exchange.id,
            type: OPERATION_TYPE.CREDENTIAL_OFFER,
            steps: [
              { type: 'offer', state: OperationStepState.PROCESSING },
              { type: 'request', state: OperationStepState.PENDING },
              { type: 'issue', state: OperationStepState.PENDING },
            ],
            request: {
              method: 'POST',
              path: `${API_BASE_PATH}/tenants/${tenantId}/credentials/offer`,
              body: this.toRequestBody(dto),
            },
          },
          manager,
        );

        const createdCredential = await this.credentialRepository.create(
          {
            tenantId,
            issuanceProfileId: source.issuanceProfileId,
            connectionId: connection.id,
            connectorId: resolvedAdapter.connector.id,
            format: source.format,
            state: CredentialState.OFFERED,
            operationId: createdOperation.id,
            exchangeId: exchange.id,
            metadata: {},
          },
          manager,
        );

        return { operation: createdOperation, credential: createdCredential };
      },
    );

    return this.executeOffer(tenantId, operation, credential, resolvedAdapter, {
      ...offerRequest,
      connectionId: connection.externalConnectionId!,
    });
  }

  /**
   * `profile_id` is either a UUID or a "name/version" string (see
   * `docs/openapi.yaml`'s OfferCredentialRequest schema) — disambiguated by
   * presence of `/`, split on the *last* one, since profile names are not
   * expected to contain a slash themselves.
   */
  private async findProfile(
    tenantId: string,
    profileId: string,
  ): Promise<IssuanceProfile | null> {
    const separatorIndex = profileId.lastIndexOf('/');

    if (separatorIndex === -1) {
      // The DTO only validates profile_id as a non-empty string, so a
      // malformed no-slash value (e.g. "not-a-uuid") must be rejected here
      // before it reaches a UUID-column lookup, or it surfaces as an
      // internal DB error instead of the documented 400.
      if (!isUUID(profileId)) {
        throw new BadRequestException(
          `profile_id '${profileId}' is not a valid UUID or 'name/version'`,
        );
      }

      return this.issuanceProfileRepository.findById(profileId);
    }

    const name = profileId.slice(0, separatorIndex);
    const version = profileId.slice(separatorIndex + 1);

    return this.issuanceProfileRepository.findByNameAndVersion(
      tenantId,
      name,
      version,
    );
  }

  private async resolveFromProfile(
    tenantId: string,
    profileId: string,
  ): Promise<ResolvedCredentialSource> {
    const profile = await this.findProfile(tenantId, profileId);

    // A cross-tenant profile and a missing one are indistinguishable 400s,
    // same as IssuanceProfileRepository.findById having no tenant filter of
    // its own.
    if (!profile || profile.tenantId !== tenantId) {
      throw new BadRequestException(
        `Issuance profile '${profileId}' was not found`,
      );
    }

    if (profile.status === IssuanceProfileStatus.DRAFT) {
      throw new BadRequestException(
        `Issuance profile '${profileId}' is not published`,
      );
    }

    if (profile.status === IssuanceProfileStatus.DEPRECATED) {
      throw new BadRequestException(
        `Issuance profile '${profileId}' has been deprecated`,
      );
    }

    const credentialDefinition =
      await this.credentialDefinitionRepository.findById(
        profile.credentialDefinitionId,
      );

    if (!credentialDefinition || credentialDefinition.tenantId !== tenantId) {
      throw new BadRequestException(
        `Issuance profile '${profileId}' references a credential definition that is no longer active`,
      );
    }

    this.assertDefinitionReady(credentialDefinition);
    if (!credentialDefinition.credDefId?.trim()) {
      throw new BadRequestException(
        'The credential format does not support issuance through this adapter',
      );
    }
    const claimsValidation =
      this.credentialDefinitionService.getClaimsValidationSchema(
        credentialDefinition,
      );

    return {
      credentialDefinitionId: credentialDefinition.id,
      externalCredentialDefinitionId: credentialDefinition.credDefId,
      format: credentialDefinition.format,
      connectorId: credentialDefinition.connectorId ?? undefined,
      schemaDefinition: credentialDefinition.schemaDefinition,
      claimsSchema: claimsValidation.schema,
      claims: profile.claims,
      mandatoryClaims: claimsValidation.mandatoryClaims,
      prepareClaimsForValidation: claimsValidation.prepareClaimsForValidation,
      delivery: profile.delivery,
      issuanceProfileId: profile.id,
    };
  }

  private assertDefinitionReady(definition: CredentialDefinition): void {
    if (definition.status !== CredentialDefinitionStatus.PUBLISHED) {
      throw new BadRequestException(
        'Credential definition must be published before issuing credentials',
      );
    }
    if (!isCredentialDefinitionReadyForIssuance(definition)) {
      throw new BadRequestException(
        'Credential definition is not ready for issuance',
      );
    }
  }

  /**
   * A format the port layer does not know (no toPortCredentialFormat
   * mapping, e.g. today's SD-JWT/W3C VC entity values) is rejected
   * explicitly: AdapterRegistry.resolve() treats an undefined format as
   * "nothing to check", which would silently let the offer through without
   * ever validating connector/format compatibility.
   */
  private resolvePortFormat(
    format: CredentialDefinitionFormat,
  ): PortCredentialFormat {
    const portFormat = toPortCredentialFormat(format);

    if (!portFormat) {
      throw new BadRequestException(
        `Credential format '${format}' is not yet supported for issuance`,
      );
    }

    return portFormat;
  }

  /**
   * Mirrors CredentialDefinitionService.validateSchemaDefinition: formats
   * without a registered validator yet are accepted as-is.
   */
  private async resolveAdapter(
    tenantId: string,
    format: PortCredentialFormat,
    connectorId?: string,
  ): Promise<ResolvedAdapter> {
    try {
      return await this.adapterRegistry.resolve(tenantId, format, {
        connectorId,
      });
    } catch (error) {
      if (error instanceof AdapterError) {
        throw new BadRequestException(error.message);
      }

      throw error;
    }
  }

  private toRequestBody(
    dto: OfferCredentialRequestDto,
  ): Record<string, unknown> {
    return {
      profile_id: dto.profileId,
      claims: dto.claims,
      delivery: {
        connection_id: dto.delivery.connectionId,
      },
      ...(dto.options !== undefined
        ? { options: { auto_issue: dto.options.autoIssue ?? true } }
        : {}),
    };
  }

  /**
   * Calls the adapter and durably settles `operation`/`credential` off
   * PENDING/OFFERED. Both rows were just created inside `offer()`'s own
   * transaction, so from this point on they are handled the same as a
   * recovered in-flight pair in the accept/reject/revoke templates this
   * mirrors.
   */
  private async executeOffer(
    tenantId: string,
    operation: Operation,
    credential: Credential,
    resolvedAdapter: ResolvedAdapter,
    offerRequest: OfferCredentialRequest,
  ): Promise<Operation> {
    try {
      const exchange = await resolvedAdapter.adapter.offerCredential(
        resolvedAdapter.context,
        offerRequest,
      );

      const outcome: ProtocolOutcome = resolveProtocolOutcome(
        'issue_credential',
        exchange.state,
      ) ?? { kind: 'operation', operationState: OperationState.PROCESSING };
      const externalId = exchange.externalId ?? exchange.id;
      const result =
        outcome.operationState === OperationState.FAILED
          ? {
              code: 'OFFER_FAILED',
              message:
                (exchange.state === CredentialExchangeState.Abandoned
                  ? exchange.error
                  : undefined) ?? 'Credential offer failed',
            }
          : outcome.operationState === OperationState.COMPLETED
            ? { ...exchange }
            : undefined;

      // Guarded and dispatched together in one transaction, same rationale
      // as the accept/reject/revoke templates: only the caller whose
      // transitionStateIfForward actually wins may enqueue webhook.dispatch
      // or apply the paired Credential write, and a webhook already racing
      // this same Operation (TOPIC_OPERATION_TYPES includes CREDENTIAL_OFFER
      // for issue_credential) is exactly what this guard protects against.
      const { current, won } = await this.dataSource.transaction(
        async (manager) => {
          const exchangeTransition = operation.exchangeId
            ? await this.exchanges.observe(
                tenantId,
                resolvedAdapter.connector.id,
                externalId,
                exchange.state,
                manager,
                operation.exchangeId,
              )
            : null;
          if (operation.exchangeId) {
            // A terminal offer response may never be followed by a webhook.
            await this.cleanupScheduler.schedule(
              tenantId,
              resolvedAdapter.connector.id,
              externalId,
              exchange.state,
              manager,
              operation.exchangeId,
            );
          }
          if (
            exchangeTransition?.to === CredentialExchangeState.RequestReceived
          ) {
            await this.jobsService.sendInTransaction(
              manager,
              JOB_QUEUES.WEBHOOK_DISPATCH,
              {
                tenantId,
                event: 'credential-exchange.request-received',
                resourceId: exchangeTransition.exchangeId,
                occurredAt: new Date().toISOString(),
              },
            );
          }
          const steps = exchangeTransition
            ? credentialOfferSteps(exchange.state, exchangeTransition.from)
            : undefined;
          const updatedOperation =
            await this.operationService.transitionStateIfForward(
              operation.id,
              outcome.operationState,
              operationStatesBelow(outcome.operationState),
              result,
              manager,
              externalId,
              steps,
            );

          if (!updatedOperation) {
            const existing = await this.operationRepository.findById(
              operation.id,
              manager,
            );

            if (!existing) {
              throw new NotFoundException('Operation not found');
            }

            return { current: existing, won: false };
          }

          if (outcome.kind === 'credential') {
            const credentialUpdated =
              await this.credentialRepository.updateStateIfForward(
                credential.id,
                tenantId,
                outcome.credentialState,
                credentialStatesBelow(outcome.credentialState),
                { at: new Date(), externalId },
                manager,
              );

            if (!credentialUpdated) {
              throw new Error(
                `Credential '${credential.id}' was not in an offerable state ` +
                  `despite Operation '${operation.id}' winning its own guard`,
              );
            }
            if (outcome.credentialState === CredentialState.ISSUED) {
              await this.jobsService.sendInTransaction(
                manager,
                JOB_QUEUES.CREDENTIAL_ISSUANCE,
                { tenantId, credentialId: credential.id },
                { singletonKey: credential.id },
              );
            }
          } else {
            // OFFERED is never a valid guarded-transition target (see
            // credential.repository.ts's setExternalId doc comment), so the
            // common "offer sent, still in flight" outcome persists
            // externalId this way instead.
            await this.credentialRepository.setExternalId(
              credential.id,
              tenantId,
              externalId,
              manager,
            );
          }

          if (
            outcome.operationState === OperationState.COMPLETED ||
            outcome.operationState === OperationState.FAILED
          ) {
            await this.jobsService.sendInTransaction(
              manager,
              JOB_QUEUES.WEBHOOK_DISPATCH,
              {
                tenantId,
                event: outcome.event ?? 'credential.offer.failed',
                resourceId: externalId,
                occurredAt: new Date().toISOString(),
              },
            );
          }

          return { current: updatedOperation, won: true };
        },
      );

      await this.emitAudit(tenantId, credential.id, current.state);

      if (won && outcome.event) {
        this.eventEmitter.emit(outcome.event, { tenantId, externalId });
      }

      return current;
    } catch (error) {
      if (!(error instanceof AdapterError)) {
        throw error;
      }

      this.logger.warn(
        `Credential offer failed for tenant '${tenantId}': ${error.message}`,
      );

      // Same race as the synchronous-completion path above: the protocol
      // worker cannot have raced this specific Operation yet (no externalId
      // was ever recorded for it to correlate against), but the guard is
      // kept for consistency with the accept/reject/revoke templates and in
      // case of a duplicate delivery of this same request.
      const current = await this.dataSource.transaction(async (manager) => {
        if (operation.exchangeId) {
          await this.exchanges.markFailed(
            tenantId,
            operation.exchangeId,
            manager,
          );
        }
        const failedOperation =
          await this.operationService.transitionStateIfForward(
            operation.id,
            OperationState.FAILED,
            operationStatesBelow(OperationState.FAILED),
            { code: error.code, message: error.message },
            manager,
            undefined,
            [
              { type: 'offer', state: OperationStepState.FAILED },
              { type: 'request', state: OperationStepState.PENDING },
              { type: 'issue', state: OperationStepState.PENDING },
            ],
          );

        if (!failedOperation) {
          const existing = await this.operationRepository.findById(
            operation.id,
            manager,
          );

          if (!existing) {
            throw new NotFoundException('Operation not found');
          }

          return existing;
        }

        const credentialFailed =
          await this.credentialRepository.updateStateIfForward(
            credential.id,
            tenantId,
            CredentialState.FAILED,
            credentialStatesBelow(CredentialState.FAILED),
            { at: new Date() },
            manager,
          );

        if (!credentialFailed) {
          throw new Error(
            `Credential '${credential.id}' was not in an offerable state ` +
              `despite Operation '${operation.id}' winning its own guard`,
          );
        }

        await this.jobsService.sendInTransaction(
          manager,
          JOB_QUEUES.WEBHOOK_DISPATCH,
          {
            tenantId,
            event: 'credential.offer.failed',
            resourceId: operation.id,
            occurredAt: new Date().toISOString(),
          },
        );

        return failedOperation;
      });

      await this.emitAudit(tenantId, credential.id, current.state);

      return current;
    }
  }

  private async emitAudit(
    tenantId: string,
    credentialId: string,
    state: OperationState,
  ): Promise<void> {
    await this.domainAudit.emit({
      tenantId,
      action: AuditAction.ISSUE,
      resourceType: 'credential',
      resourceId: credentialId,
      metadata: { state },
    });
  }
}
