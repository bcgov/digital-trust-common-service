import type { AuthContext } from '@app/auth';
import {
  type AgentAdapter,
  BackendNotFoundError,
  ConnectionState as AdapterConnectionState,
  type Connection as AdapterConnection,
  type ConnectorContext,
  CredentialFormat,
  type Invitation,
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
import type { EntityManager } from 'typeorm';

import { AdapterRegistry } from '../adapter-registry/adapter-registry.service';
import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import {
  assertResourceTenantOrNotFound,
  assertTenantAccess,
} from '../common/assert-tenant-access';
import { API_BASE_PATH } from '../common/constants/api-version.constants';
import { decodeCursor, encodeCursor } from '../common/cursor-pagination';
import { JobsService } from '../jobs/jobs.service';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';
import { connectionStatesBelow } from '../protocol-state-change/state-mapping';

import { stripInvitationMetadata } from './connection-metadata';
import {
  Connection,
  ConnectionProtocol,
  ConnectionState,
} from './connection.entity';
import { ConnectionRepository } from './connection.repository';
import { CreateConnectionDto } from './dto/create-connection.dto';
import { ShortInvitationService } from './invitation/short-invitation.service';

/**
 * Maps the connector-reported connection state (the ConnectionPort's
 * agent-agnostic vocabulary) onto the persisted ConnectionState. The two
 * enums are not the same values: 'error' has no direct equivalent locally,
 * so it is treated the same as an abandoned connection.
 */
function mapAdapterConnectionState(
  state: AdapterConnectionState,
): ConnectionState {
  switch (state) {
    case AdapterConnectionState.Invitation:
      return ConnectionState.INVITED;
    case AdapterConnectionState.Request:
      return ConnectionState.REQUESTED;
    case AdapterConnectionState.Response:
      return ConnectionState.RESPONDED;
    case AdapterConnectionState.Active:
      return ConnectionState.ACTIVE;
    case AdapterConnectionState.Completed:
      return ConnectionState.COMPLETED;
    case AdapterConnectionState.Error:
      return ConnectionState.ABANDONED;
  }
}

type InvitationOptions = {
  alias?: string;
  label?: string;
  goalCode?: string;
  multiUse?: boolean;
};

/** Pulls the well-known invitation-creation keys out of caller metadata. */
function extractInvitationOptions(
  metadata: Record<string, unknown>,
): InvitationOptions {
  return {
    alias: typeof metadata.alias === 'string' ? metadata.alias : undefined,
    label: typeof metadata.label === 'string' ? metadata.label : undefined,
    goalCode:
      typeof metadata.goalCode === 'string' ? metadata.goalCode : undefined,
    multiUse:
      typeof metadata.multiUse === 'boolean' ? metadata.multiUse : undefined,
  };
}

export type PaginatedConnections = {
  data: Connection[];
  pagination: {
    next_cursor: string | null;
    has_more: boolean;
  };
};

@Injectable()
export class ConnectionService {
  private readonly logger = new Logger(ConnectionService.name);

  public constructor(
    private readonly connectionRepository: ConnectionRepository,
    private readonly domainAudit: DomainAuditService,
    private readonly adapterRegistry: AdapterRegistry,
    private readonly operationService: OperationService,
    private readonly jobsService: JobsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly shortInvitations: ShortInvitationService,
  ) {}

  /**
   * Creates the connection row in its initial (invited) state, then calls
   * the tenant's connector adapter (e.g. TractionAdapter) to create the
   * invitation inline: unlike issuance/verification, invitation creation is
   * itself the immediate operation — there is nothing further for the
   * connector to do asynchronously — so the request waits on the adapter
   * call and returns the connection with its real external connection ID
   * populated. An Operation of type OPERATION_TYPE.CONNECTION_CREATE is
   * still recorded (pending -> processing -> completed/failed) so connection
   * creation attempts are tracked the same way as every other tenant action.
   */
  public async create(
    tenantId: string,
    dto: CreateConnectionDto,
    auth: AuthContext,
  ): Promise<Operation> {
    assertTenantAccess(auth, tenantId);

    const connectorId =
      dto.connectorId === 'default'
        ? undefined
        : dto.connectorId?.toLowerCase();
    const { adapter, connector, context } = await this.adapterRegistry.resolve(
      tenantId,
      CredentialFormat.AnonCreds,
      { connectorId, callerSelectedConnector: true },
    );

    const created = await this.connectionRepository.create({
      tenantId,
      connectorType: connector.connectorType,
      connectorId: connector.id,
      protocol: ConnectionProtocol.DIDCOMM_V1,
      state: dto.invitationUrl
        ? ConnectionState.REQUESTED
        : ConnectionState.INVITED,
      metadata: stripInvitationMetadata(dto.metadata ?? {}),
    });

    await this.domainAudit.emit({
      tenantId: created.tenantId,
      action: AuditAction.CREATE,
      resourceType: 'connection',
      resourceId: created.id,
    });

    const operation = await this.operationService.createOperation({
      tenantId,
      type: OPERATION_TYPE.CONNECTION_CREATE,
      request: {
        method: 'POST',
        path: `${API_BASE_PATH}/tenants/${tenantId}/connections`,
        body: dto as unknown as Record<string, unknown>,
      },
    });

    await this.operationService.transitionState(
      operation.id,
      OperationState.PROCESSING,
    );

    try {
      const result = dto.invitationUrl
        ? await this.acceptInvitation(
            created,
            adapter,
            context,
            dto.invitationUrl,
          )
        : await this.createInvitation(created, adapter, context, dto);

      return await this.operationService.transitionState(
        operation.id,
        OperationState.COMPLETED,
        result,
      );
    } catch (error) {
      await this.markAbandoned(created.id);

      this.logger.warn(
        `connection.create failed for connection '${created.id}': ${
          error instanceof Error ? error.message : String(error)
        }`,
      );

      return await this.operationService.transitionState(
        operation.id,
        OperationState.FAILED,
        {
          code: 'CONNECTION_CREATE_FAILED',
          message:
            error instanceof Error
              ? error.message
              : `Connector invitation could not be created for connection '${created.id}'.`,
        },
      );
    }
  }

  /**
   * Create-invitation mode: generates a new invitation on the connector and
   * links it to the local connection row. The result carries invitation_url
   * for the caller to hand to the other party. alias/label/goalCode/multiUse
   * are read from the caller-supplied metadata bag rather than dedicated
   * request fields — they only apply to this mode.
   */
  private async createInvitation(
    created: Connection,
    adapter: AgentAdapter,
    context: ConnectorContext,
    dto: CreateConnectionDto,
  ): Promise<Record<string, unknown>> {
    const { alias, label, goalCode, multiUse } = extractInvitationOptions(
      dto.metadata ?? {},
    );

    const invitation = await adapter.createInvitation(context, {
      alias,
      label,
      goalCode,
      multiUse,
    });

    let shortInvitation:
      Awaited<ReturnType<ShortInvitationService['create']>> | undefined;
    try {
      shortInvitation = await this.shortInvitations.create(
        created.tenantId,
        invitation.invitationUrl,
      );
    } catch (error) {
      this.logger.warn({
        message: 'Invitation shortening failed; preserving the original URL',
        connection_id: created.id,
        error_type: error instanceof Error ? error.name : 'UnknownError',
      });
    }
    await this.applyInvitationResult(
      created.id,
      invitation,
      shortInvitation,
      multiUse,
    );

    return {
      connection_id: created.id,
      invitation_url: invitation.invitationUrl,
      ...(shortInvitation
        ? {
            short_invitation_url: shortInvitation.url,
            short_invitation_expires_at: shortInvitation.expiresAt,
          }
        : {}),
    };
  }

  /**
   * Accept-invitation mode: accepts another party's invitation URL on the
   * connector and adopts its reported connection state onto the local row.
   * The result carries connection_id + state so the caller can poll or fetch
   * the connection without a separate list() round trip.
   */
  private async acceptInvitation(
    created: Connection,
    adapter: AgentAdapter,
    context: ConnectorContext,
    invitationUrl: string,
  ): Promise<Record<string, unknown>> {
    const remote = await adapter.acceptInvitation(context, invitationUrl);
    const updated = await this.applyRemoteConnectionState(created, remote);

    return {
      connection_id: updated.id,
      state: updated.state,
    };
  }

  private async applyInvitationResult(
    connectionId: string,
    invitation: Invitation,
    shortInvitation:
      Awaited<ReturnType<ShortInvitationService['create']>> | undefined,
    multiUse?: boolean,
  ): Promise<Connection> {
    const connection = await this.connectionRepository.findById(connectionId);

    if (!connection) {
      throw new NotFoundException(
        `Connection '${connectionId}' was not found.`,
      );
    }

    if (invitation.connectionId) {
      connection.externalConnectionId = invitation.connectionId;
    }
    connection.invitationShortLinkId = shortInvitation?.id ?? null;

    connection.metadata = {
      ...connection.metadata,
      invitationUrl: invitation.invitationUrl,
      invitationId: invitation.invitationId,
      ...(shortInvitation
        ? {
            shortInvitationExpiresAt: shortInvitation.expiresAt,
            shortInvitationUrl: shortInvitation.url,
          }
        : {}),
      // Distinguishes a reusable multi-use invitation template (never itself
      // a specific party's connection) from a single-use invitation's own
      // connection row, for applyConnectionOutcome's create-vs-update choice.
      multiUse: Boolean(multiUse),
    };

    return await this.connectionRepository.update(connection);
  }

  private async markAbandoned(connectionId: string): Promise<void> {
    const connection = await this.connectionRepository.findById(connectionId);

    if (!connection) {
      return;
    }

    connection.state = ConnectionState.ABANDONED;
    await this.connectionRepository.update(connection);
  }

  public async findById(
    tenantId: string,
    id: string,
    auth: AuthContext,
  ): Promise<Connection> {
    const connection = await this.connectionRepository.findById(id);
    const notFound = `Connection '${id}' was not found.`;

    if (!connection || connection.tenantId !== tenantId) {
      throw new NotFoundException(notFound);
    }

    assertResourceTenantOrNotFound(auth, connection.tenantId, notFound);
    return connection;
  }

  public async resolveForIssuance(
    tenantId: string,
    id: string,
    connectorId: string,
  ): Promise<Connection> {
    const connection = await this.reconcile(tenantId, id, connectorId);
    if (
      !connection.externalConnectionId ||
      ![ConnectionState.ACTIVE, ConnectionState.COMPLETED].includes(
        connection.state,
      )
    ) {
      throw new ConflictException('Connection handshake is not complete');
    }
    return connection;
  }

  public async reconcile(
    tenantId: string,
    id: string,
    selectedConnectorId?: string,
  ): Promise<Connection> {
    const { connection, remote, connectorId } =
      await this.resolveRemoteIdentity(tenantId, id, selectedConnectorId);
    if (
      ![
        AdapterConnectionState.Active,
        AdapterConnectionState.Completed,
      ].includes(remote.state)
    ) {
      throw new ConflictException(
        'A completed DIDComm v1 handshake is required',
      );
    }
    const state = mapAdapterConnectionState(remote.state);
    const updated = await this.connectionRepository.reconcile(
      tenantId,
      id,
      connectorId,
      { ...remote, state },
      connectionStatesBelow(state),
      async (manager) => {
        await this.jobsService.sendInTransaction(
          manager,
          JOB_QUEUES.WEBHOOK_DISPATCH,
          {
            tenantId,
            event: 'connection.established',
            resourceId: remote.id,
            occurredAt: new Date().toISOString(),
          },
        );
      },
    );
    if (!updated) {
      throw new ConflictException(
        'Connection binding changed during reconciliation',
      );
    }
    if (updated.established) {
      this.eventEmitter.emit('connection.established', {
        tenantId,
        externalId: remote.id,
      });
    }
    await this.domainAudit.emit({
      tenantId,
      action: AuditAction.UPDATE,
      resourceType: 'connection',
      resourceId: connection.id,
    });
    return updated.connection;
  }

  public async resolveIdentity(
    tenantId: string,
    id: string,
    connectorId: string,
  ): Promise<Connection> {
    const { connection, remote } = await this.resolveRemoteIdentity(
      tenantId,
      id,
      connectorId,
    );
    if (connection.connectorId && connection.externalConnectionId) {
      return connection;
    }
    const adopted = await this.connectionRepository.reconcile(
      tenantId,
      id,
      connectorId,
      { ...remote, state: connection.state },
      [],
    );
    if (!adopted) {
      throw new ConflictException(
        'Connection binding changed during reconciliation',
      );
    }
    return adopted.connection;
  }

  private async resolveRemoteIdentity(
    tenantId: string,
    id: string,
    selectedConnectorId?: string,
  ): Promise<{
    connection: Connection;
    remote: AdapterConnection;
    connectorId: string;
  }> {
    const connection = await this.connectionRepository.findByIdForTenant(
      tenantId,
      id,
    );
    if (!connection) throw new NotFoundException('Connection not found');
    if (connection.metadata.multiUse && !connection.externalConnectionId) {
      throw new BadRequestException(
        'Select a holder connection, not a reusable invitation',
      );
    }
    if (
      connection.connectorId &&
      selectedConnectorId &&
      connection.connectorId !== selectedConnectorId
    ) {
      throw new BadRequestException(
        'Connection and definition belong to different connectors',
      );
    }
    const connectorId = connection.connectorId ?? selectedConnectorId;
    if (!connectorId) {
      throw new ConflictException(
        'Legacy connection requires an explicit connector for verified invitation reconciliation',
      );
    }
    const { adapter, context } = await this.adapterRegistry.resolve(
      tenantId,
      undefined,
      { connectorId },
    );
    let remote: AdapterConnection | undefined;
    if (connection.externalConnectionId && connection.connectorId) {
      try {
        remote = await adapter.getById(
          context,
          connection.externalConnectionId,
        );
      } catch (error) {
        if (error instanceof BackendNotFoundError) {
          throw new ConflictException('Backend connection was not found');
        }
        throw error;
      }
      if (remote.id !== connection.externalConnectionId) {
        throw new ConflictException('Backend returned a different connection');
      }
    } else {
      const invitationId = connection.metadata.invitationId;
      if (typeof invitationId !== 'string' || !invitationId) {
        throw new ConflictException(
          'Connection has no verifiable invitation correlation',
        );
      }
      const matches = await adapter.list(context, {
        invitationId,
        limit: 2,
        offset: 0,
      });
      if (matches.some((item) => item.invitationId !== invitationId)) {
        throw new ConflictException('Backend returned a different invitation');
      }
      if (matches.length !== 1) {
        throw new ConflictException(
          matches.length
            ? 'Invitation matches multiple connections'
            : 'Holder connection is not yet visible',
        );
      }
      remote = matches[0];
      if (
        connection.externalConnectionId &&
        remote.id !== connection.externalConnectionId
      ) {
        throw new ConflictException(
          'Invitation connection does not match the saved connection',
        );
      }
    }
    if (remote.protocol !== 'didcomm-v1') {
      throw new ConflictException(
        'A completed DIDComm v1 handshake is required',
      );
    }
    return { connection, remote, connectorId };
  }

  /**
   * Persists a connection's state, their-label, and external connection id
   * as reported by the connector immediately after accepting an invitation.
   */
  private async applyRemoteConnectionState(
    connection: Connection,
    remote: AdapterConnection,
  ): Promise<Connection> {
    const state = mapAdapterConnectionState(remote.state);

    if (
      connection.state === state &&
      connection.theirLabel === remote.theirLabel &&
      connection.theirDid === remote.theirDid &&
      connection.externalConnectionId === remote.id
    ) {
      return connection;
    }

    connection.state = state;
    connection.theirLabel = remote.theirLabel;
    connection.theirDid = remote.theirDid;
    connection.externalConnectionId = remote.id;

    return await this.connectionRepository.update(connection);
  }

  public async findByTenantId(
    tenantId: string,
    options: {
      limit?: number;
      cursor?: string | null;
      connectorId?: string;
    } = {},
  ): Promise<PaginatedConnections> {
    return this.findPage(tenantId, options);
  }

  public async findByTenantIdAndFilters(
    tenantId: string,
    state: ConnectionState | undefined,
    options: {
      limit?: number;
      cursor?: string | null;
      connectorId?: string;
    } = {},
  ): Promise<PaginatedConnections> {
    return this.findPage(tenantId, options, state);
  }

  /**
   * Cursor, limit, ordering, and optional filters are all pushed into the
   * repository's SQL rather than fetched-then-sliced in memory.
   */
  private async findPage(
    tenantId: string,
    options: {
      limit?: number;
      cursor?: string | null;
      connectorId?: string;
    },
    state?: ConnectionState,
  ): Promise<PaginatedConnections> {
    const limit = options.limit ?? 20;
    const cursor = options.cursor ? decodeCursor(options.cursor) : null;

    const page = await this.connectionRepository.findPageForTenant(tenantId, {
      limit,
      cursor,
      state,
      connectorId: options.connectorId,
    });

    return {
      data: page.items,
      pagination: {
        next_cursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
        has_more: page.hasMore,
      },
    };
  }

  /**
   * Deletes a connection locally and, when it has been linked to a
   * connector-side connection, on the connector too. A connection still
   * pending correlation (no externalConnectionId yet) has nothing to delete
   * on the connector side.
   */
  public async delete(
    tenantId: string,
    id: string,
    auth: AuthContext,
  ): Promise<void> {
    const connection = await this.findById(tenantId, id, auth);

    if (connection.externalConnectionId) {
      const { adapter, context } = connection.connectorId
        ? await this.adapterRegistry.resolve(tenantId, undefined, {
            connectorId: connection.connectorId,
          })
        : await this.adapterRegistry.resolve(tenantId);

      await adapter.deleteById(context, connection.externalConnectionId);
    }

    await this.connectionRepository.delete(id);

    await this.domainAudit.emit({
      tenantId: connection.tenantId,
      action: AuditAction.DELETE,
      resourceType: 'connection',
      resourceId: id,
    });
  }

  /** Used by the tenant status-change cascade when a tenant is deactivated. */
  public async abandonAllForTenant(tenantId: string): Promise<number> {
    return this.connectionRepository.abandonAllForTenant(tenantId);
  }

  /**
   * Tenant-scoped lookup for the protocol.state-change worker, which has no
   * AuthContext (it's a system caller, not a request), so it can't use
   * findById's assertResourceTenantOrNotFound path. Returns null rather than
   * throwing, since "no matching connection for this tenant" is a legitimate
   * no-op for the worker rather than an error.
   */
  public async findByExternalConnectionIdForTenant(
    tenantId: string,
    externalConnectionId: string,
  ): Promise<Connection | null> {
    return this.connectionRepository.findByExternalConnectionIdForTenant(
      tenantId,
      externalConnectionId,
    );
  }

  /**
   * Tenant-scoped lookup for the protocol.state-change worker, which has no
   * AuthContext (it's a system caller, not a request), so it can't use
   * findById's assertResourceTenantOrNotFound path. Returns null rather than
   * throwing, since "no matching connection for this tenant" is a legitimate
   * no-op for the worker rather than an error.
   */
  public async findByInvitationMsgIdForTenant(
    tenantId: string,
    invitationMsgId: string,
  ): Promise<Connection | null> {
    return this.connectionRepository.findByInvitationMsgIdForTenant(
      tenantId,
      invitationMsgId,
    );
  }

  /**
   * A multi-use invitation's connection row represents the reusable
   * invitation itself, not any one party that accepted it, so it must stay
   * untouched here and can't be the row a per-connection webhook transitions
   * (see applyConnectionOutcome). This clones a fresh connection row from it
   * for the newly-connecting party, keyed on their own `externalId`, in the
   * same transaction as the caller's guarded state write so a rollback
   * (e.g. the webhook-dispatch enqueue failing) doesn't leave an orphaned
   * connection with no corresponding notification.
   *
   * Created directly in `state`, the outcome the triggering webhook already
   * reported, rather than a fixed INVITED followed by a separate guarded
   * transition: connectionStatesBelow's forward-guard is built for
   * protecting an existing row from regressing, but a row that didn't exist
   * a moment ago has no prior state to protect, and `state` may itself be
   * INVITED's floor (rank 0), which no `fromStates` guard could ever match.
   */
  public async createFromInvitationTemplate(
    template: Connection,
    externalId: string,
    state: ConnectionState,
    theirDid: string | undefined,
    manager: EntityManager,
    theirLabel?: string,
  ): Promise<Connection> {
    // invitationUrl/invitationId only mean anything for the row that owns
    // the invitation (the template itself); the per-party row this spins
    // off is a real connection, not an invitation, so it doesn't need them.
    const metadata = { ...(template.metadata ?? {}) };
    delete metadata.invitationUrl;
    delete metadata.invitationId;
    delete metadata.shortInvitationCode;
    delete metadata.shortInvitationExpiresAt;
    delete metadata.shortInvitationUrl;

    const created = await this.connectionRepository.create(
      {
        tenantId: template.tenantId,
        connectorType: template.connectorType,
        connectorId: template.connectorId,
        protocol: template.protocol,
        state,
        externalConnectionId: externalId,
        theirDid,
        theirLabel,
        metadata,
      },
      manager,
    );

    await this.domainAudit.emit(
      {
        tenantId: created.tenantId,
        action: AuditAction.CREATE,
        resourceType: 'connection',
        resourceId: created.id,
      },
      manager,
    );

    return created;
  }

  /**
   * System-triggered state transition applied by the protocol.state-change
   * worker. No AuthContext check here for the same reason as above.
   *
   * Guarded rather than an unconditional read-modify-write: pg-boss's
   * at-least-once delivery means the same webhook can be handled more than
   * once concurrently, so the worker checking "is this a forward transition"
   * against an earlier read and then writing separately would let two
   * deliveries both pass the check and both write (and both fire the domain
   * audit below). `fromStates` — state-mapping.ts's `connectionStatesBelow()`
   * — is enforced by the database at write time
   * (ConnectionRepository.updateStateIfForward's `WHERE state IN (...)`).
   * Returns null when another delivery already won the race (or the
   * connection has moved on since), so the caller must skip the domain audit
   * and any further side effects for this call.
   */
  public async applyProtocolStateIfForward(
    connection: Connection,
    state: ConnectionState,
    fromStates: ConnectionState[],
    manager?: EntityManager,
    details?: Pick<
      Connection,
      'externalConnectionId' | 'theirDid' | 'theirLabel'
    >,
  ): Promise<Connection | null> {
    const clearInvitationMetadata =
      Boolean(connection.connectorId) &&
      Boolean(
        connection.metadata?.invitationId || connection.metadata?.invitationUrl,
      ) &&
      !connection.metadata?.multiUse &&
      [ConnectionState.ACTIVE, ConnectionState.COMPLETED].includes(state);
    const won = await this.connectionRepository.updateStateIfForward(
      connection.id,
      connection.tenantId,
      state,
      fromStates,
      manager,
      {
        ...details,
        ...(clearInvitationMetadata ? { clearInvitationMetadata: true } : {}),
      },
    );

    if (!won) {
      return null;
    }

    const safeDetails =
      details === undefined
        ? undefined
        : (Object.fromEntries(
            Object.entries(details).filter(([, value]) => value !== undefined),
          ) as typeof details);
    Object.assign(connection, safeDetails, { state });
    if (clearInvitationMetadata) {
      connection.metadata = stripInvitationMetadata(connection.metadata ?? {});
      connection.invitationShortLinkId = null;
    }

    await this.domainAudit.emit(
      {
        tenantId: connection.tenantId,
        action: AuditAction.UPDATE,
        resourceType: 'connection',
        resourceId: connection.id,
      },
      manager,
    );

    return connection;
  }
}
