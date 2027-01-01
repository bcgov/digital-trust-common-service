import {
  CredentialExchangeState,
  parseAgentState,
  parseAgentVerified,
} from '@app/credential-ports';
import { JOB_QUEUES } from '@app/pg-boss';
import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource, EntityManager } from 'typeorm';

import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { transitionConnectionState } from '../connection/connection-state-transition';
import { ConnectionState } from '../connection/connection.entity';
import { ConnectionService } from '../connection/connection.service';
import { CredentialState } from '../credential/credential.entity';
import { CredentialRepository } from '../credential/credential.repository';
import { CredentialExchangeCleanupScheduler } from '../credential-exchange/credential-exchange-cleanup.scheduler';
import {
  CredentialExchangeRepository,
  ExchangeTransition,
} from '../credential-exchange/credential-exchange.repository';
import { JobsService } from '../jobs/jobs.service';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import {
  OperationResult,
  OperationState,
  OperationStepState,
} from '../operation/operation.entity';
import { OperationRepository } from '../operation/operation.repository';
import { OperationService } from '../operation/operation.service';

import type { ProtocolStateChangeJobData } from './protocol-state-change.worker';
import {
  credentialStatesBelow,
  credentialOfferSteps,
  operationStatesBelow,
  ProtocolOutcome,
  resolveProtocolOutcome,
  TOPIC_OPERATION_TYPES,
} from './state-mapping';

interface OperationOutcomeResult {
  readonly matched: boolean;
  readonly transitioned: boolean;
  /** Null when no in-flight Operation is linked to this externalId. */
  readonly operationType: string | null;
}

/**
 * Whether a guarded write found its target row at all, kept separate from
 * whether that row moved. The two failure modes look identical from the
 * caller's `false` but mean opposite things operationally.
 */
interface ApplyOutcomeResult {
  readonly matched: boolean;
  readonly transitioned: boolean;
  readonly established?: boolean;
}

/**
 * How a delivery settled. `applied` moved at least one of the Operation,
 * Credential, or Connection forward; `no_op` found the row but every guarded
 * write saw it already at or past that state, which is what a duplicate or
 * out-of-order pg-boss delivery looks like; `unmatched` resolved to a real
 * outcome yet found no row to apply it to, so the state change is lost;
 * `ignored` is a protocol state this service has no mapping for.
 */
const OUTCOME_APPLIED = 'applied';
const OUTCOME_IGNORED = 'ignored';
const OUTCOME_NO_OP = 'no_op';
const OUTCOME_UNMATCHED = 'unmatched';

@Injectable()
export class ProtocolStateChangeService {
  private readonly logger = new Logger(ProtocolStateChangeService.name);

  public constructor(
    private readonly operationRepository: OperationRepository,
    private readonly operationService: OperationService,
    private readonly credentialRepository: CredentialRepository,
    private readonly connectionService: ConnectionService,
    private readonly jobsService: JobsService,
    private readonly domainAudit: DomainAuditService,
    private readonly eventEmitter: EventEmitter2,
    private readonly dataSource: DataSource,
    private readonly exchanges: CredentialExchangeRepository,
    private readonly cleanupScheduler: CredentialExchangeCleanupScheduler,
  ) {}

  public async process(
    data: ProtocolStateChangeJobData,
    exchangeCorrelation?: { exchangeId: string; connectorId: string },
  ): Promise<void> {
    const outcome = resolveProtocolOutcome(
      data.topic,
      data.protocolState,
      parseAgentVerified(data.payload.verified),
    );

    if (!outcome) {
      // Not an error: an agent may introduce states this service has no
      // mapping for yet, and a topic's non-terminal chatter is dropped here
      // too. Worth
      // a warning because the state change is then lost — nothing retries it.
      this.logger.warn(
        {
          external_id: data.externalId,
          outcome: OUTCOME_IGNORED,
          protocol_state: data.protocolState,
          topic: data.topic,
        },
        'protocol state change ignored',
      );

      return;
    }

    const startedAt = Date.now();

    // The guarded state writes below and the webhook-dispatch enqueue are
    // committed together: if the pg-boss insert fails, the whole
    // transaction rolls back instead of leaving the Operation/Credential/
    // Connection durably transitioned with no corresponding notification.
    // Without this, a pg-boss redelivery of this same job would find the
    // state already past the guard's `fromStates` window and silently
    // drop the webhook forever — rolling back the state write alongside
    // the enqueue means a redelivery instead sees the pre-transition state
    // again and retries both together.
    const result = await this.dataSource.transaction(async (manager) => {
      let exchangeTransition: ExchangeTransition | null = null;
      if (data.topic === 'issue_credential') {
        const credential = exchangeCorrelation
          ? null
          : await this.credentialRepository.findByExternalId(
              data.tenantId,
              data.externalId,
            );
        const connectorId =
          exchangeCorrelation?.connectorId ?? credential?.connectorId;
        if (connectorId) {
          const exchangeState = parseAgentState(
            CredentialExchangeState,
            data.protocolState,
          );
          exchangeTransition = await this.exchanges.observe(
            data.tenantId,
            connectorId,
            data.externalId,
            data.protocolState,
            manager,
            exchangeCorrelation?.exchangeId,
          );
          if (
            exchangeState === CredentialExchangeState.Done ||
            exchangeState === CredentialExchangeState.Abandoned
          ) {
            await this.cleanupScheduler.schedule(
              data.tenantId,
              connectorId,
              data.externalId,
              data.protocolState,
              manager,
              exchangeCorrelation?.exchangeId,
            );
          }
        }
      }
      if (exchangeTransition?.to === CredentialExchangeState.RequestReceived) {
        await this.jobsService.sendInTransaction(
          manager,
          JOB_QUEUES.WEBHOOK_DISPATCH,
          {
            tenantId: data.tenantId,
            event: 'credential-exchange.request-received',
            resourceId: exchangeTransition.exchangeId,
            occurredAt: new Date().toISOString(),
          },
        );
      }
      const operationOutcome = await this.applyOperationOutcome(
        data,
        outcome,
        manager,
        exchangeTransition,
      );
      let transitioned = operationOutcome.transitioned;
      const operationType = operationOutcome.operationType;
      // Finding no in-flight Operation is not itself a miss: one is
      // best-effort (see applyOperationOutcome), and the Credential or
      // Connection below may still be this delivery's real target.
      let matched = operationOutcome.matched;
      let established = false;

      if (data.topic === 'connections') {
        const connectionOutcome = await this.applyConnectionOutcome(
          data,
          outcome,
          manager,
        );

        matched = connectionOutcome.matched || matched;
        transitioned = connectionOutcome.transitioned || transitioned;
        // Connection notifications belong to the winning connection write,
        // not an independently completing invitation operation.
        if (!connectionOutcome.transitioned) {
          return { matched, transitioned, event: null };
        }
        established = connectionOutcome.established ?? false;
      } else if (operationType === null || transitioned) {
        const credentialOutcome = await this.applyCredentialOutcome(
          data,
          outcome,
          manager,
          exchangeTransition,
        );

        matched = credentialOutcome.matched || matched;
        transitioned = credentialOutcome.transitioned || transitioned;
      }

      if (!transitioned) {
        return {
          matched: matched || exchangeTransition !== null,
          transitioned: exchangeTransition !== null,
          event: null,
        };
      }

      // A holder-initiated accept still confirms via an issue_credential
      // webhook like any issuer-driven issuance, but from the holder's own
      // perspective that confirmation *is* their acceptance landing, not a
      // fresh issuance — so `credential.issued` is overridden to
      // `credential.accepted` when the Operation this webhook resolved is the
      // holder's in-flight CredentialActionService accept, keeping the event
      // name consistent with the synchronous-acceptance case in
      // CredentialActionService. There's no equivalent override for reject:
      // HolderPort.rejectOffer always resolves synchronously (see
      // CredentialActionService.completeReject), so a CREDENTIAL_REJECT
      // Operation is never left in-flight for a later webhook to confirm.
      const event = established
        ? 'connection.established'
        : outcome.event === 'credential.issued' &&
            operationType === OPERATION_TYPE.CREDENTIAL_ACCEPT
          ? 'credential.accepted'
          : outcome.event;

      // Only the six named domain events are meaningful to in-process
      // listeners (they're keyed on those exact strings), but every actual
      // transition — named or a raw topic/protocolState pair — is dispatched
      // to tenant webhook listeners.
      await this.jobsService.sendInTransaction(
        manager,
        JOB_QUEUES.WEBHOOK_DISPATCH,
        {
          tenantId: data.tenantId,
          event: event ?? `${data.topic}.${data.protocolState}`,
          resourceId: data.externalId,
          occurredAt: new Date().toISOString(),
        },
      );

      return { matched, transitioned, event };
    });

    // In-process only, and only once the transition + durable enqueue above
    // have actually committed.
    if (result.event) {
      this.eventEmitter.emit(result.event, {
        tenantId: data.tenantId,
        externalId: data.externalId,
      });
    }

    let settledOutcome = OUTCOME_UNMATCHED;

    if (result.transitioned) {
      settledOutcome = OUTCOME_APPLIED;
    } else if (result.matched) {
      settledOutcome = OUTCOME_NO_OP;
    }

    // Every field is named explicitly and the webhook payload is never among
    // them: `tenant_id` and `request_id` are attached by the pino mixin from
    // the job context JobsService restored, so nothing is threaded through
    // for them.
    const event = {
      ...(result.event ? { domain_event: result.event } : {}),
      duration_ms: Date.now() - startedAt,
      external_id: data.externalId,
      operation_state: outcome.operationState,
      outcome: settledOutcome,
      protocol_state: data.protocolState,
      topic: data.topic,
    };

    if (result.transitioned) {
      this.logger.log(event, 'protocol state change applied');
    } else if (result.matched) {
      // Debug: pg-boss delivers at least once and agents may re-send the same
      // state, so a delivery landing on a row already at or past that state
      // is expected traffic rather than a fault.
      this.logger.debug(event, 'protocol state change had no effect');
    } else {
      // Warned for the same reason an unmapped state is: the delivery
      // resolved to a real outcome but found no row to apply it to, so the
      // state change is lost and nothing retries it.
      this.logger.warn(event, 'protocol state change matched nothing');
    }
  }

  private async applyOperationOutcome(
    data: ProtocolStateChangeJobData,
    outcome: ProtocolOutcome,
    manager: EntityManager,
    exchangeTransition: ExchangeTransition | null,
  ): Promise<OperationOutcomeResult> {
    const operation = await this.operationRepository.findByExternalIdForTenant(
      data.tenantId,
      data.externalId,
      TOPIC_OPERATION_TYPES[data.topic],
    );

    if (!operation) {
      // findByExternalIdForTenant only sees PENDING/PROCESSING rows, so a
      // redelivery landing after this Operation has already gone terminal
      // looks identical here to an externalId that never had one. Only the
      // latter is a genuine miss — fall back to the state-unrestricted
      // existence check to tell them apart before reporting unmatched.
      const existed =
        await this.operationRepository.existsByExternalIdForTenant(
          data.tenantId,
          data.externalId,
          TOPIC_OPERATION_TYPES[data.topic],
        );

      return { matched: existed, transitioned: false, operationType: null };
    }

    const steps =
      data.topic === 'issue_credential' && exchangeTransition
        ? operation.type === OPERATION_TYPE.CREDENTIAL_OFFER
          ? credentialOfferSteps(exchangeTransition.to, exchangeTransition.from)
          : operation.type === OPERATION_TYPE.CREDENTIAL_ISSUE
            ? [
                {
                  type: 'issue',
                  state:
                    outcome.operationState === OperationState.FAILED
                      ? OperationStepState.FAILED
                      : outcome.operationState === OperationState.COMPLETED
                        ? OperationStepState.COMPLETED
                        : OperationStepState.PROCESSING,
                },
              ]
            : undefined
        : undefined;
    const updated = steps
      ? await this.operationService.transitionStateIfForward(
          operation.id,
          outcome.operationState,
          operationStatesBelow(outcome.operationState),
          this.resolveOperationResult(data, outcome),
          manager,
          undefined,
          steps,
        )
      : await this.operationService.transitionStateIfForward(
          operation.id,
          outcome.operationState,
          operationStatesBelow(outcome.operationState),
          this.resolveOperationResult(data, outcome),
          manager,
        );

    if (!updated) {
      if (steps) {
        await this.operationService.updateStepsIfActive(
          operation.id,
          data.tenantId,
          steps,
          manager,
        );
      }
      return {
        matched: true,
        transitioned: false,
        operationType: operation.type,
      };
    }

    if (operation.batchId) {
      await this.settleBatchParent(operation.batchId, data.tenantId, manager);
    }

    // findByExternalIdForTenant resolves the *most recently created*
    // in-flight Operation sharing this externalId (see its own doc): once a
    // holder-initiated accept/reject has created its own Operation
    // (CredentialActionService), that Operation — not the original
    // credential.offer one — is what this webhook lands on from here on.
    // But the offer Operation is the one returned by the 202 response and
    // referenced by Credential.operationId, i.e. what a polling client
    // actually holds; left alone, it would stay pending/processing forever
    // even though the exchange has now concluded. Mirror the same terminal
    // outcome onto it too, once the action Operation itself has actually
    // reached one.
    if (
      (operation.type === OPERATION_TYPE.CREDENTIAL_ACCEPT ||
        operation.type === OPERATION_TYPE.CREDENTIAL_ISSUE ||
        operation.type === OPERATION_TYPE.CREDENTIAL_REJECT) &&
      (outcome.operationState === OperationState.COMPLETED ||
        outcome.operationState === OperationState.FAILED)
    ) {
      await this.settleRelatedOfferOperation(
        data,
        outcome,
        manager,
        exchangeTransition,
      );
    }

    return {
      matched: true,
      transitioned: true,
      operationType: operation.type,
    };
  }

  /**
   * Guarded the same way as the action Operation's own transition
   * (transitionStateIfForward + operationStatesBelow), so a duplicate or
   * out-of-order webhook delivery can't double-apply or regress the offer
   * Operation either — it is just as reachable by pg-boss's at-least-once
   * delivery as the action Operation is. Best-effort: if the Credential row
   * can't be found (e.g. this externalId never had one, or a data
   * inconsistency), there is no offer Operation to resolve and nothing more
   * to do here — the action Operation's own transition above already
   * succeeded and stands on its own. `credential.operationId` is resolved
   * through a tenant-scoped lookup (findByIdForTenant) rather than trusted
   * on its own: the FK only guarantees the row exists, not that its
   * tenant_id matches this webhook's tenant, so a malformed or cross-tenant
   * link is treated the same as a missing offer Operation — a no-op — not
   * followed.
   *
   * This is a second, distinct state write from the action Operation's own
   * one in applyOperationOutcome, but process()'s single webhook-dispatch
   * call only ever reports that first transition (keyed to data.externalId,
   * which the offer and action Operations share). Left alone, this offer
   * transition would break the "every actual transition is dispatched"
   * contract that call documents. Dispatched here with its own event/
   * resourceId instead — not outcome.event/data.externalId, which name the
   * action Operation's own transition — so a consumer never sees the same
   * event/resource pair reported twice for two different Operations. No
   * in-process EventEmitter2.emit: not one of the six named domain events,
   * same as settleBatchParent's operation.batch.* dispatch below.
   */
  private async settleRelatedOfferOperation(
    data: ProtocolStateChangeJobData,
    outcome: ProtocolOutcome,
    manager: EntityManager,
    exchangeTransition: ExchangeTransition | null,
  ): Promise<void> {
    const credential = await this.credentialRepository.findByExternalId(
      data.tenantId,
      data.externalId,
    );

    if (!credential) {
      return;
    }

    // credential.operationId is a bare FK: it guarantees the offer
    // Operation row exists, not that its tenant_id actually matches this
    // credential/webhook's tenant. Resolve it through the same tenant-scoped
    // lookup the action-operation path uses (findByIdForTenant) before
    // transitioning it, so malformed or cross-tenant data can't let this
    // webhook mutate another tenant's offer Operation.
    const offerOperation = await this.operationRepository.findByIdForTenant(
      credential.operationId,
      data.tenantId,
    );

    if (!offerOperation) {
      return;
    }

    const steps =
      data.topic === 'issue_credential' && exchangeTransition
        ? credentialOfferSteps(exchangeTransition.to, exchangeTransition.from)
        : undefined;
    const updated = steps
      ? await this.operationService.transitionStateIfForward(
          offerOperation.id,
          outcome.operationState,
          operationStatesBelow(outcome.operationState),
          this.resolveOperationResult(data, outcome),
          manager,
          undefined,
          steps,
        )
      : await this.operationService.transitionStateIfForward(
          offerOperation.id,
          outcome.operationState,
          operationStatesBelow(outcome.operationState),
          this.resolveOperationResult(data, outcome),
          manager,
        );

    if (!updated) {
      return;
    }

    await this.jobsService.sendInTransaction(
      manager,
      JOB_QUEUES.WEBHOOK_DISPATCH,
      {
        tenantId: data.tenantId,
        event: `operation.offer.${outcome.operationState}`,
        resourceId: offerOperation.id,
        occurredAt: new Date().toISOString(),
      },
    );
  }

  /**
   * The Operation contract documents `result` as null while
   * pending/processing (CredentialActionService follows the same contract),
   * so a PROCESSING outcome must not leak the raw webhook payload as if it
   * were a terminal result.
   */
  private resolveOperationResult(
    data: ProtocolStateChangeJobData,
    outcome: ProtocolOutcome,
  ): OperationResult {
    if (outcome.operationState === OperationState.FAILED) {
      return {
        code: `${data.topic.toUpperCase()}_FAILED`,
        message: data.protocolState,
      };
    }

    if (outcome.operationState === OperationState.PROCESSING) {
      return null;
    }

    return data.payload;
  }

  private async applyCredentialOutcome(
    data: ProtocolStateChangeJobData,
    outcome: ProtocolOutcome,
    manager: EntityManager,
    exchangeTransition: ExchangeTransition | null,
  ): Promise<ApplyOutcomeResult> {
    if (outcome.kind !== 'credential') {
      return { matched: false, transitioned: false };
    }

    const credential = await this.credentialRepository.findByExternalId(
      data.tenantId,
      data.externalId,
    );

    if (!credential) {
      return { matched: false, transitioned: false };
    }

    const won = await this.credentialRepository.updateStateIfForward(
      credential.id,
      data.tenantId,
      outcome.credentialState,
      credentialStatesBelow(outcome.credentialState),
      { at: new Date() },
      manager,
    );

    if (
      outcome.credentialState === CredentialState.ISSUED &&
      (won ||
        (credential.state === CredentialState.ISSUED &&
          exchangeTransition?.to === CredentialExchangeState.Done))
    ) {
      await this.jobsService.sendInTransaction(
        manager,
        JOB_QUEUES.CREDENTIAL_ISSUANCE,
        { tenantId: data.tenantId, credentialId: credential.id },
        { singletonKey: credential.id },
      );
    }

    if (!won) {
      return { matched: true, transitioned: false };
    }

    await this.domainAudit.emit(
      {
        tenantId: data.tenantId,
        action: AuditAction.UPDATE,
        resourceType: 'credential',
        resourceId: credential.id,
      },
      manager,
    );

    return { matched: true, transitioned: true };
  }

  private async applyConnectionOutcome(
    data: ProtocolStateChangeJobData,
    outcome: ProtocolOutcome,
    manager: EntityManager,
  ): Promise<ApplyOutcomeResult> {
    if (outcome.kind !== 'connection') {
      return { matched: false, transitioned: false };
    }

    const theirLabel =
      typeof data.payload.their_label === 'string'
        ? data.payload.their_label.trim() || undefined
        : undefined;
    let connection =
      await this.connectionService.findByExternalConnectionIdForTenant(
        data.tenantId,
        data.externalId,
      );
    let createdFromTemplate = false;

    if (!connection) {
      // A single-use invitation's own row is the connection itself, so a
      // match found only by invitation_msg_id must update it directly, same
      // as before. Only a multi-use invitation's shared template row (which
      // has no externalConnectionId of its own) must instead spin off a
      // fresh per-party connection rather than being mutated in place.
      const invitationTemplate =
        await this.connectionService.findByInvitationMsgIdForTenant(
          data.tenantId,
          data.payload.invitation_msg_id as string,
        );

      // A multi-use invitation's own connection_id also mirrors back an
      // `invitation`-state webhook of its own (the OOB record reflecting the
      // invitation itself, not a party using it) — that carries the same
      // invitation_msg_id and would otherwise be mistaken for a first-use
      // signal and spun off into a bogus connection. A real connecting
      // party is never reported at INVITED; it first appears at REQUESTED
      // or later, so only those states may create the per-party row.
      if (
        invitationTemplate?.metadata?.multiUse &&
        outcome.connectionState !== ConnectionState.INVITED
      ) {
        connection = await this.connectionService.createFromInvitationTemplate(
          invitationTemplate,
          data.externalId,
          outcome.connectionState,
          data.payload.their_did as string | undefined,
          manager,
          theirLabel,
        );
        createdFromTemplate = true;
      } else if (!invitationTemplate?.metadata?.multiUse) {
        connection = invitationTemplate;
      } else {
        // The multi-use invitation template's own `invitation`-state
        // self-notification: intentionally left unapplied to any per-party
        // row (see above), but the template row itself was found, so this
        // is expected traffic — report it no_op rather than unmatched.
        return { matched: true, transitioned: false };
      }
    }

    if (!connection) {
      return { matched: false, transitioned: false };
    }

    // A row just created above already landed in outcome.connectionState —
    // applying the forward-guarded transition again would be a no-op at
    // best (same state isn't a forward transition) and a false negative at
    // worst (outcome.connectionState may be INVITED itself, whose
    // `fromStates` guard is empty and could never match).
    if (createdFromTemplate) {
      return {
        matched: true,
        transitioned: true,
        established: [
          ConnectionState.ACTIVE,
          ConnectionState.COMPLETED,
        ].includes(outcome.connectionState),
      };
    }

    const transition = await transitionConnectionState(
      outcome.connectionState,
      (state, fromStates) =>
        this.connectionService.applyProtocolStateIfForward(
          connection,
          state,
          fromStates,
          manager,
          {
            externalConnectionId: data.externalId,
            ...(theirLabel ? { theirLabel } : {}),
            ...(typeof data.payload.their_did === 'string' &&
            data.payload.their_did.trim()
              ? { theirDid: data.payload.their_did.trim() }
              : {}),
          },
        ),
    );

    return {
      matched: true,
      transitioned: transition.connection !== null,
      established: transition.established,
    };
  }

  /**
   * After a child operation lands in a terminal state, checks whether every
   * sibling in the batch is also terminal and, if so, settles the parent:
   * failed if any child failed, otherwise completed. Locks the parent row
   * first (OperationRepository.lockBatchParent) so concurrent siblings
   * recount one at a time instead of racing each other's uncommitted
   * updates under READ COMMITTED — see that method's doc for why an
   * unlocked recount can leave the parent stuck `processing` forever. Also
   * guarded by claimBatchSettlement so only the sibling that wins the lock
   * ordering *and* still finds the parent `processing` actually settles it.
   *
   * `tenantId` — the child operation's own tenant, not read back from the
   * parent — is threaded through the lock, recount, and claim so a
   * cross-tenant or malformed `batchId` link can never lock, count, or
   * settle another tenant's parent operation. This is a system-triggered
   * path with no AuthContext, so that boundary has to be enforced here
   * rather than assumed from wherever the batchId originated.
   */
  private async settleBatchParent(
    batchId: string,
    tenantId: string,
    manager: EntityManager,
  ): Promise<void> {
    await this.operationRepository.lockBatchParent(batchId, tenantId, manager);

    const counts = await this.operationRepository.countByBatchGroupedByState(
      batchId,
      tenantId,
      manager,
    );
    const inFlight =
      counts[OperationState.PENDING] + counts[OperationState.PROCESSING];

    if (inFlight > 0) {
      return;
    }

    const finalState =
      counts[OperationState.FAILED] > 0
        ? OperationState.FAILED
        : OperationState.COMPLETED;

    const claimed = await this.operationRepository.claimBatchSettlement(
      batchId,
      tenantId,
      finalState,
      manager,
    );

    if (!claimed) {
      // Another sibling already settled the parent (or it wasn't
      // `processing` anymore for some other reason) — nothing more to do.
      return;
    }

    await this.operationService.transitionState(
      batchId,
      finalState,
      {
        ...counts,
      },
      manager,
    );

    // settleBatchParent runs from inside applyOperationOutcome, which is
    // called for the *child* operation's own transition — the batch
    // parent's completion here never passes back through process()'s
    // single webhook-dispatch call above. Without this, a consumer polling
    // the batch operation's own id would never be notified that the batch
    // itself finished, breaking the "every actual transition is dispatched"
    // contract documented on that call. Enqueued in the same transaction,
    // same durability rationale as every other guarded write in this file.
    // No in-process EventEmitter2.emit: this isn't one of the six named
    // domain events, and in-process listeners are keyed on those exact
    // strings.
    await this.jobsService.sendInTransaction(
      manager,
      JOB_QUEUES.WEBHOOK_DISPATCH,
      {
        tenantId,
        event: `operation.batch.${finalState}`,
        resourceId: batchId,
        occurredAt: new Date().toISOString(),
      },
    );
  }
}
