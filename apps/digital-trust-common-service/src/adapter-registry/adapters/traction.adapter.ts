import {
  AdapterError,
  AgentAdapter,
  AnonCredsIssuanceEvidence,
  AnonCredsIssuanceExchange,
  AnonCredsIssuancePort,
  BackendNotFoundError,
  Connection,
  ConnectionFilters,
  ConnectionState,
  ConnectorContext,
  ConnectorType,
  ConnectorUnavailableError,
  CredentialExchange,
  CredentialExchangeState,
  CredentialFormat,
  Invitation,
  InvitationOptions,
  OfferCredentialRequest,
  parseAgentState,
  PresentationExchange,
  PresentationRequest,
  PublishRevocationsRequest,
  PublishRevocationsResult,
  RevocationEntry,
  RevocationError,
  RevocationResult,
  SupportedFormats,
  SubmissionRejectedError,
  TimeoutError,
  ValidationError,
} from '@app/credential-ports';
import {
  Injectable,
  Logger,
  NotImplementedException,
  OnModuleInit,
} from '@nestjs/common';
import axios from 'axios';

import { TractionDefinitionRegistration } from '../../connector/connectors/traction/traction-definition-registration.service';
import { TractionHttpClient } from '../../connector/connectors/traction/traction-http-client.service';
import {
  buildTractionPresentationRequest,
  mapTractionPresentation,
  TractionPresentationRecord,
} from '../../connector/connectors/traction/traction-presentation';
import {
  classifyRevocationRejection,
  toEntryOutcome,
} from '../../connector/connectors/traction/traction-revocation';
import { TractionTokenManager } from '../../connector/connectors/traction/traction-token-manager.service';
import { AdapterRegistry } from '../adapter-registry.service';

// Fixed Out-of-Band invitation parameters. Not exposed on InvitationOptions —
// this connector currently only speaks DID Exchange 1.1 over OOB 1.1.
const OOB_HANDSHAKE_PROTOCOLS = ['https://didcomm.org/didexchange/1.1'];
const OOB_ACCEPT = ['didcomm/aip1', 'didcomm/aip2;env=rfc19'];
const OOB_PROTOCOL_VERSION = '1.1';

interface TractionCreateInvitationResponse {
  readonly invi_msg_id: string;
  readonly invitation_url: string;
  // ACA-Py's out-of-band record id. Purely internal OOB bookkeeping — it
  // never appears on the resulting connection record, so it is not a valid
  // stand-in for a connection id (unlike invi_msg_id, which the eventual
  // connection record echoes back as invitation_msg_id).
  readonly oob_id: string;
}

// ACA-Py's out-of-band receive-invitation response — an out-of-band record,
// not a connection record. Its own `state` tracks the OOB record's lifecycle
// (e.g. "initial", "deleted"), not the resulting connection's state, so only
// `connection_id` is used from it; the connection itself is fetched
// separately once accepted.
interface TractionReceiveInvitationResponse {
  readonly connection_id: string;
}

// ACA-Py connection record (GET /connections, GET /connections/{id}). Its
// `state` values (invitation, request, response, active, completed, error,
// ...) are the same vocabulary as our ConnectionState enum. `invitation_msg_id`
// echoes back the `invi_msg_id` from the create-invitation call that
// produced this connection, when it originated from one.
interface TractionConnectionRecord {
  readonly connection_id: string;
  readonly state: string;
  readonly alias?: string;
  readonly their_label?: string;
  readonly their_did?: string;
  readonly invitation_msg_id?: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TractionConnectionListResponse {
  readonly results: readonly TractionConnectionRecord[];
}

interface TractionCredentialExchange {
  readonly cred_ex_id: string;
  readonly connection_id?: string;
  readonly state: string;
  readonly cred_preview?: {
    readonly attributes: readonly { name: string; value: string }[];
  };
  readonly created_at: string;
  readonly updated_at: string;
  readonly error_msg?: string;
}

function anonCredsAttributes(
  claims: Readonly<Record<string, unknown>>,
  schemaDefinition: Readonly<Record<string, unknown>>,
): { name: string; value: string }[] {
  const properties = schemaDefinition.properties;
  const attributes = schemaDefinition.attributes;
  const legacyNames = schemaDefinition.attr_names;
  const attributeNames =
    properties !== null &&
    typeof properties === 'object' &&
    !Array.isArray(properties)
      ? Object.keys(properties)
      : attributes !== null &&
          typeof attributes === 'object' &&
          !Array.isArray(attributes)
        ? Object.keys(attributes)
        : Array.isArray(legacyNames)
          ? legacyNames.filter(
              (name): name is string => typeof name === 'string',
            )
          : undefined;
  if (!attributeNames) {
    throw new ValidationError(['AnonCreds schema properties are unavailable']);
  }

  return attributeNames.map((name) => {
    const value = claims[name];
    if (value === undefined) return { name, value: '' };
    if (
      typeof value !== 'string' &&
      typeof value !== 'number' &&
      typeof value !== 'boolean'
    ) {
      throw new ValidationError([
        `AnonCreds claim '${name}' must be a scalar value`,
      ]);
    }
    return { name, value: String(value) };
  });
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * AgentAdapter implementation for the Traction (ACA-Py multitenant) backend.
 * Registers itself with the AdapterRegistry at module init so tenants whose
 * connector_type is 'traction' resolve to this instance.
 *
 * Port method bodies are stubbed pending per-port implementations. Every
 * method not yet implemented rejects with NotImplementedException.
 */
@Injectable()
export class TractionAdapter implements AgentAdapter, OnModuleInit {
  private readonly logger = new Logger(TractionAdapter.name);

  public readonly connectorType = ConnectorType.Traction;

  public readonly supportedFormats: SupportedFormats = [
    CredentialFormat.AnonCreds,
  ];

  public readonly anonCredsIssuance: AnonCredsIssuancePort = {
    getIssuanceExchange: (context, id) =>
      this.getAnonCredsIssuanceExchange(context, id),
  };

  public constructor(
    private readonly adapterRegistry: AdapterRegistry,
    private readonly httpClient: TractionHttpClient,
    private readonly tokenManager: TractionTokenManager,
    public readonly anonCredsRegistration: TractionDefinitionRegistration,
  ) {}

  public onModuleInit(): void {
    this.adapterRegistry.register(this);
  }

  public async offerCredential(
    context: ConnectorContext,
    req: OfferCredentialRequest,
  ): Promise<CredentialExchange> {
    if (
      req.format !== CredentialFormat.AnonCreds ||
      !req.connectionId ||
      !req.credentialDefinitionId
    ) {
      throw new ValidationError([
        'AnonCreds offer requires a connection and credential definition',
      ]);
    }
    const token = await this.tokenManager.getToken(context);
    try {
      const response =
        await this.httpClient.request<TractionCredentialExchange>(
          {
            method: 'POST',
            url: `${context.endpointUrl}/issue-credential-2.0/send-offer`,
            headers: { Authorization: `Bearer ${token}` },
            data: {
              connection_id: req.connectionId,
              filter: {
                anoncreds: { cred_def_id: req.credentialDefinitionId },
              },
              credential_preview: {
                '@type':
                  'https://didcomm.org/issue-credential/2.0/credential-preview',
                attributes: anonCredsAttributes(
                  req.claims,
                  req.schemaDefinition,
                ),
              },
              auto_issue: req.autoIssue ?? true,
              auto_remove: false,
              auto_remove_on_failure: false,
              ...(req.comment ? { comment: req.comment } : {}),
            },
            maxRedirects: 0,
          },
          false,
        );
      return this.mapCredentialExchange(response.data);
    } catch (error) {
      throw this.mapHttpError(error, context);
    }
  }

  public async issueCredential(
    context: ConnectorContext,
    id: string,
  ): Promise<CredentialExchange> {
    let token: string;
    try {
      token = await this.tokenManager.getToken(context);
    } catch {
      throw new SubmissionRejectedError('authentication');
    }
    let record: TractionCredentialExchange;
    try {
      const response = await this.httpClient.request<{
        cred_ex_record: TractionCredentialExchange;
      }>(
        {
          method: 'POST',
          url: `${context.endpointUrl}/issue-credential-2.0/records/${encodeURIComponent(id)}/issue`,
          headers: { Authorization: `Bearer ${token}` },
          data: {},
          maxRedirects: 0,
        },
        false,
      );
      record = response.data.cred_ex_record;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 408) {
        throw new TimeoutError('Traction issue request timed out', {
          connectorId: context.connectorId,
        });
      }
      const mapped = this.mapHttpError(error, context);
      if (mapped instanceof BackendNotFoundError) {
        throw new SubmissionRejectedError('not-found');
      }
      if (mapped instanceof ValidationError) {
        throw new SubmissionRejectedError('validation');
      }
      throw mapped;
    }
    // A successful POST with an invalid response may already have issued.
    return this.mapCredentialExchange(record);
  }

  public async getExchange(
    context: ConnectorContext,
    id: string,
  ): Promise<CredentialExchange> {
    const token = await this.tokenManager.getToken(context);
    try {
      const response = await this.httpClient.request<{
        cred_ex_record: TractionCredentialExchange;
      }>({
        method: 'GET',
        url: `${context.endpointUrl}/issue-credential-2.0/records/${encodeURIComponent(id)}`,
        headers: { Authorization: `Bearer ${token}` },
        maxRedirects: 0,
      });
      return this.mapCredentialExchange(response.data.cred_ex_record);
    } catch (error) {
      throw this.mapHttpError(error, context);
    }
  }

  public async deleteExchange(
    context: ConnectorContext,
    id: string,
  ): Promise<void> {
    const token = await this.tokenManager.getToken(context);

    try {
      await this.httpClient.request({
        method: 'DELETE',
        url: `${context.endpointUrl}/issue-credential-2.0/records/${encodeURIComponent(id)}`,
        headers: { Authorization: `Bearer ${token}` },
        maxRedirects: 0,
      });
    } catch (error) {
      const mapped = this.mapHttpError(error, context);
      if (mapped instanceof BackendNotFoundError) return;
      throw mapped;
    }
  }

  private mapCredentialExchange(
    record: TractionCredentialExchange,
  ): CredentialExchange {
    if (!record || typeof record.state !== 'string' || !record.cred_ex_id) {
      throw new ValidationError(['Invalid credential exchange response']);
    }
    const state = parseAgentState(CredentialExchangeState, record.state);
    if (!state) {
      throw new ValidationError(['Invalid credential exchange response']);
    }
    const fields = {
      id: record.cred_ex_id,
      externalId: record.cred_ex_id,
      connectionId: record.connection_id,
      format: CredentialFormat.AnonCreds,
      attributes: record.cred_preview?.attributes ?? [],
      createdAt: record.created_at,
      updatedAt: record.updated_at,
    };
    return state === CredentialExchangeState.Abandoned
      ? { ...fields, state, error: record.error_msg }
      : { ...fields, state };
  }

  private async getAnonCredsIssuanceExchange(
    context: ConnectorContext,
    id: string,
  ): Promise<AnonCredsIssuanceExchange> {
    const token = await this.tokenManager.getToken(context);

    try {
      const response = await this.httpClient.request<unknown>({
        method: 'GET',
        url: `${context.endpointUrl}/issue-credential-2.0/records/${encodeURIComponent(id)}`,
        headers: { Authorization: `Bearer ${token}` },
        maxRedirects: 0,
      });
      const body = record(response.data);
      const exchange = record(body?.cred_ex_record);
      const state =
        typeof exchange?.state === 'string'
          ? parseAgentState(CredentialExchangeState, exchange.state)
          : undefined;

      return {
        exchangeId:
          typeof exchange?.cred_ex_id === 'string'
            ? exchange.cred_ex_id
            : undefined,
        role: typeof exchange?.role === 'string' ? exchange.role : undefined,
        state,
        evidence: this.mapAnonCredsIssuanceEvidence(body, exchange),
      };
    } catch (error) {
      throw this.mapHttpError(error, context);
    }
  }

  private mapAnonCredsIssuanceEvidence(
    body: Record<string, unknown> | undefined,
    exchange: Record<string, unknown> | undefined,
  ): AnonCredsIssuanceEvidence {
    const byFormat = record(exchange?.by_format);
    if (!byFormat) return { kind: 'ambiguous' };
    if (!Object.hasOwn(byFormat, 'cred_issue')) {
      return { kind: 'not-issued' };
    }

    const issued = record(record(byFormat.cred_issue)?.anoncreds);
    const details = record(body?.anoncreds);
    if (
      !issued ||
      !details ||
      !exchange ||
      details.cred_ex_id !== exchange.cred_ex_id
    ) {
      return { kind: 'ambiguous' };
    }

    const revRegId = details.rev_reg_id;
    const credRevId = details.cred_rev_id;
    if (issued.rev_reg_id === null && revRegId == null && credRevId == null) {
      return { kind: 'non-revocable' };
    }
    if (nonemptyString(revRegId) && nonemptyString(credRevId)) {
      return {
        kind: 'revocable',
        revRegId,
        credRevId,
      };
    }
    return { kind: 'incomplete' };
  }

  public async requestPresentation(
    context: ConnectorContext,
    req: PresentationRequest,
  ): Promise<PresentationExchange> {
    const data = buildTractionPresentationRequest(req);
    const token = await this.tokenManager.getToken(context);
    try {
      const response =
        await this.httpClient.request<TractionPresentationRecord>(
          {
            method: 'POST',
            url: `${context.endpointUrl}/present-proof-2.0/send-request`,
            headers: { Authorization: `Bearer ${token}` },
            data,
            maxRedirects: 0,
          },
          false,
        );
      if (response.data?.auto_remove_on_failure !== false) {
        this.logger.warn(
          {
            connector_id: context.connectorId,
            external_id: response.data?.pres_ex_id,
          },
          'Traction proof failure retention is not confirmed; configure failed exchange preservation on the agent',
        );
      }
      return mapTractionPresentation(response.data);
    } catch (error) {
      throw this.mapHttpError(error, context);
    }
  }

  public async getPresentation(
    context: ConnectorContext,
    id: string,
  ): Promise<PresentationExchange> {
    const token = await this.tokenManager.getToken(context);
    try {
      const response =
        await this.httpClient.request<TractionPresentationRecord>({
          method: 'GET',
          url: `${context.endpointUrl}/present-proof-2.0/records/${encodeURIComponent(id)}`,
          headers: { Authorization: `Bearer ${token}` },
          maxRedirects: 0,
        });
      return mapTractionPresentation(response.data);
    } catch (error) {
      throw this.mapHttpError(error, context);
    }
  }

  public acceptOffer(
    _context: ConnectorContext,
    _exchangeId: string,
  ): Promise<CredentialExchange> {
    return Promise.reject(this.notImplemented('acceptOffer'));
  }

  public rejectOffer(
    _context: ConnectorContext,
    _exchangeId: string,
  ): Promise<void> {
    return Promise.reject(this.notImplemented('rejectOffer'));
  }

  public async createInvitation(
    context: ConnectorContext,
    opts: InvitationOptions,
  ): Promise<Invitation> {
    const token = await this.tokenManager.getToken(context);

    try {
      const response =
        await this.httpClient.request<TractionCreateInvitationResponse>({
          method: 'POST',
          url: `${context.endpointUrl}/out-of-band/create-invitation`,
          params: { multi_use: opts.multiUse ?? false },
          headers: { Authorization: `Bearer ${token}` },
          data: {
            accept: OOB_ACCEPT,
            alias: opts.alias ?? '',
            goal: '',
            goal_code: opts.goalCode ?? '',
            handshake_protocols: OOB_HANDSHAKE_PROTOCOLS,
            my_label: opts.label ?? '',
            protocol_version: OOB_PROTOCOL_VERSION,
            use_public_did: false,
          },
        });

      return {
        invitationId: response.data.invi_msg_id,
        invitationUrl: response.data.invitation_url,
      };
    } catch (error) {
      throw this.mapHttpError(error, context);
    }
  }

  public async acceptInvitation(
    context: ConnectorContext,
    url: string,
  ): Promise<Connection> {
    const invitation = this.decodeInvitationUrl(url);
    const token = await this.tokenManager.getToken(context);

    try {
      const response =
        await this.httpClient.request<TractionReceiveInvitationResponse>({
          method: 'POST',
          url: `${context.endpointUrl}/out-of-band/receive-invitation`,
          headers: { Authorization: `Bearer ${token}` },
          data: invitation,
        });

      return await this.fetchConnection(
        context,
        token,
        response.data.connection_id,
      );
    } catch (error) {
      throw this.mapHttpError(error, context);
    }
  }

  public async list(
    context: ConnectorContext,
    filters: ConnectionFilters,
  ): Promise<Connection[]> {
    const token = await this.tokenManager.getToken(context);

    try {
      const response =
        await this.httpClient.request<TractionConnectionListResponse>({
          method: 'GET',
          url: `${context.endpointUrl}/connections`,
          headers: { Authorization: `Bearer ${token}` },
          params: {
            invitation_msg_id: filters.invitationId,
            alias: filters.alias,
            state: filters.state,
            limit: filters.limit,
            offset: filters.offset,
          },
        });

      return response.data.results.map((record) => this.toConnection(record));
    } catch (error) {
      throw this.mapHttpError(error, context);
    }
  }

  public async getById(
    context: ConnectorContext,
    id: string,
  ): Promise<Connection> {
    const token = await this.tokenManager.getToken(context);

    try {
      return await this.fetchConnection(context, token, id);
    } catch (error) {
      throw this.mapHttpError(error, context);
    }
  }

  public async deleteById(
    context: ConnectorContext,
    id: string,
  ): Promise<void> {
    const token = await this.tokenManager.getToken(context);

    try {
      await this.httpClient.request({
        method: 'DELETE',
        url: `${context.endpointUrl}/connections/${id}`,
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (error) {
      // A connection Traction no longer knows about (already deleted there
      // directly, or by a previous delete attempt that failed after the
      // connector-side call succeeded) is already the caller's desired end
      // state, not a failure — treat it the same as a successful delete so
      // ConnectionService.delete() can still remove its local row instead of
      // being permanently stuck on a connection it can never clear.
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        return;
      }

      throw this.mapHttpError(error, context);
    }
  }

  public revoke(
    _context: ConnectorContext,
    _credentialId: string,
  ): Promise<RevocationResult> {
    return Promise.reject(this.notImplemented('revoke'));
  }

  public batchRevoke(
    _context: ConnectorContext,
    _ids: readonly string[],
  ): Promise<RevocationResult[]> {
    return Promise.reject(this.notImplemented('batchRevoke'));
  }

  public async publishRevocations(
    context: ConnectorContext,
    request: PublishRevocationsRequest,
  ): Promise<PublishRevocationsResult> {
    const token = await this.tokenManager.getToken(context);
    const headers = { Authorization: `Bearer ${token}` };

    try {
      const marked: RevocationEntry[] = [];
      const rejections = new Map<RevocationEntry, RevocationError>();
      for (const entry of request.entries) {
        const result = await this.markRevocationPending(
          context,
          headers,
          entry,
        );
        if (result.kind === 'marked') {
          marked.push(entry);
        } else {
          rejections.set(entry, result.error);
        }
      }

      let claimedPublished: Readonly<Record<string, readonly string[]>> = {};
      if (marked.length > 0) {
        const rrid2crid: Record<string, string[]> = {};
        for (const entry of marked) {
          (rrid2crid[entry.statusListId] ??= []).push(entry.index);
        }

        const publishResponse = await this.httpClient.request<{
          readonly rrid2crid?: unknown;
        }>(
          {
            method: 'POST',
            url: `${context.endpointUrl}/anoncreds/revocation/publish-revocations`,
            headers,
            data: { rrid2crid },
            maxRedirects: 0,
          },
          false,
        );

        claimedPublished = this.parsePublishRevocationsResponse(
          publishResponse.data,
        );
      }

      return await this.reconcilePublishedRevocations(
        context,
        headers,
        request.entries,
        claimedPublished,
        rejections,
      );
    } catch (error) {
      throw this.mapHttpError(error, context, {
        treatAuthAsUnavailable: true,
      });
    }
  }

  /**
   * Queues one revocation in ACA-Py without publishing it. `notify` is always
   * sent explicitly: ACA-Py otherwise falls back to the agent's
   * `revocation.notify` setting and rejects `notify` without a connection.
   * Returns `rejected` when Traction refuses this entry (e.g. an unknown
   * registry) so one bad credential does not block the rest of the batch.
   */
  private async markRevocationPending(
    context: ConnectorContext,
    headers: Readonly<Record<string, string>>,
    entry: RevocationEntry,
  ): Promise<
    | { readonly kind: 'marked' }
    | { readonly kind: 'rejected'; readonly error: RevocationError }
  > {
    const notify = entry.notifyConnectionId !== undefined;

    try {
      await this.httpClient.request(
        {
          method: 'POST',
          url: `${context.endpointUrl}/anoncreds/revocation/revoke`,
          headers,
          data: {
            rev_reg_id: entry.statusListId,
            cred_rev_id: entry.index,
            publish: false,
            notify,
            ...(notify
              ? {
                  connection_id: entry.notifyConnectionId,
                  notify_version: 'v1_0',
                }
              : {}),
          },
          maxRedirects: 0,
        },
        false,
      );
      return { kind: 'marked' };
    } catch (error) {
      const mapped = this.mapHttpError(error, context, {
        treatAuthAsUnavailable: true,
      });
      if (
        mapped instanceof ValidationError ||
        mapped instanceof BackendNotFoundError
      ) {
        const reason = axios.isAxiosError(error)
          ? `${error.response?.statusText ?? ''} ${String(error.response?.data ?? '')}`
          : mapped.message;
        const rejection = classifyRevocationRejection(reason);
        this.logger.warn(
          `Traction rejected revocation of ${entry.statusListId}#${entry.index} on connector ${context.connectorId}: ${rejection.code} - ${reason}`,
        );
        return { kind: 'rejected', error: rejection };
      }
      throw mapped;
    }
  }

  /**
   * Verifies each requested entry against its ACA-Py issuer revocation record
   * and the current ledger revocation delta.
   * This serves two purposes:
   * 1. On endorsement-backed agents, `publish-revocations` still returns
   *    `rrid2crid` even when the ledger write is waiting for endorsement
   *    (`STATE_WAIT`); requiring both `result.state === 'revoked'` and the
   *    revocation to appear in the ledger delta prevents treating unendorsed
   *    writes as published.
   * 2. On retries after a previously completed publish, ACA-Py may omit the
   *    entry from `rrid2crid` or reject `/revoke` with 400; checking the
   *    credential record and ledger delta reconciles those already-revoked
   *    entries.
   * Per-entry lookup errors are logged and skipped so confirmed entries are
   * never discarded.
   */
  private async reconcilePublishedRevocations(
    context: ConnectorContext,
    headers: Readonly<Record<string, string>>,
    entries: readonly RevocationEntry[],
    claimedPublished: Readonly<Record<string, readonly string[]>>,
    rejections: ReadonlyMap<RevocationEntry, RevocationError>,
  ): Promise<PublishRevocationsResult> {
    const recordCandidates = new Map<string, Set<string>>();
    const awaitingLedger = new Set<RevocationEntry>();

    for (const entry of entries) {
      const wasClaimed =
        claimedPublished[entry.statusListId]?.includes(entry.index) ?? false;

      try {
        const response = await this.httpClient.request<{
          readonly result?: { readonly state?: unknown };
        }>({
          method: 'GET',
          url: `${context.endpointUrl}/anoncreds/revocation/credential-record`,
          headers,
          params: { rev_reg_id: entry.statusListId, cred_rev_id: entry.index },
          maxRedirects: 0,
        });

        if (response.data?.result?.state === 'revoked') {
          const candidates =
            recordCandidates.get(entry.statusListId) ?? new Set<string>();
          candidates.add(entry.index);
          recordCandidates.set(entry.statusListId, candidates);
          awaitingLedger.add(entry);
        } else if (wasClaimed) {
          awaitingLedger.add(entry);
        }
      } catch (error) {
        const mapped = this.mapHttpError(error, context, {
          treatAuthAsUnavailable: true,
        });
        this.logger.warn(
          `Failed to verify revocation record ${entry.statusListId}#${entry.index} on connector ${context.connectorId}: ${mapped.message}`,
        );
      }
    }

    const confirmed = await this.confirmLedgerFinality(
      context,
      headers,
      recordCandidates,
    );

    return {
      outcomes: entries.map((entry) =>
        toEntryOutcome(entry, { confirmed, awaitingLedger, rejections }),
      ),
    };
  }

  private async confirmLedgerFinality(
    context: ConnectorContext,
    headers: Readonly<Record<string, string>>,
    recordCandidates: ReadonlyMap<string, ReadonlySet<string>>,
  ): Promise<Record<string, string[]>> {
    const confirmed: Record<string, string[]> = {};

    for (const [statusListId, indices] of recordCandidates.entries()) {
      try {
        const response = await this.httpClient.request<{
          readonly rev_reg_delta?: unknown;
        }>({
          method: 'GET',
          url: `${context.endpointUrl}/anoncreds/revocation/registry/${encodeURIComponent(statusListId)}/issued/indy_recs`,
          headers,
          maxRedirects: 0,
        });

        const ledgerRevoked = this.parseLedgerRevokedIndices(response.data);
        const ledgerConfirmed = [...indices].filter((index) =>
          ledgerRevoked.has(index),
        );
        if (ledgerConfirmed.length > 0) {
          confirmed[statusListId] = ledgerConfirmed;
        }
      } catch (error) {
        const mapped = this.mapHttpError(error, context, {
          treatAuthAsUnavailable: true,
        });
        this.logger.warn(
          `Failed to verify ledger finality for revocation registry ${statusListId} on connector ${context.connectorId}: ${mapped.message}`,
        );
      }
    }

    return confirmed;
  }

  private parseLedgerRevokedIndices(
    data: { readonly rev_reg_delta?: unknown } | undefined,
  ): Set<string> {
    const revRegDelta = data?.rev_reg_delta;
    const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === 'object' && value !== null && !Array.isArray(value);

    if (!isPlainRecord(revRegDelta)) {
      throw new ValidationError(
        ['Expected rev_reg_delta to be an object'],
        'Invalid ledger revocation response from Traction',
      );
    }

    const rawValue = revRegDelta.value;
    if (!isPlainRecord(rawValue)) {
      throw new ValidationError(
        ['Expected rev_reg_delta.value to be an object'],
        'Invalid ledger revocation response from Traction',
      );
    }

    const rawRevoked = rawValue.revoked;
    if (rawRevoked === undefined) {
      return new Set();
    }
    if (!Array.isArray(rawRevoked)) {
      throw new ValidationError(
        ['Expected rev_reg_delta.value.revoked to be an array'],
        'Invalid ledger revocation response from Traction',
      );
    }

    const parseIndex = (entry: unknown): string => {
      if (typeof entry === 'string' && entry.length > 0) {
        return entry;
      }
      if (
        typeof entry === 'number' &&
        Number.isSafeInteger(entry) &&
        entry >= 0
      ) {
        return String(entry);
      }
      throw new ValidationError(
        [
          'Expected revoked entries to be non-empty strings or non-negative safe integers',
        ],
        'Invalid ledger revocation response from Traction',
      );
    };

    return new Set(rawRevoked.map(parseIndex));
  }

  private parsePublishRevocationsResponse(
    data: { readonly rrid2crid?: unknown } | undefined,
  ): Readonly<Record<string, readonly string[]>> {
    const rawPublishedMap = data?.rrid2crid;
    const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === 'object' && value !== null && !Array.isArray(value);

    if (!isPlainRecord(rawPublishedMap)) {
      throw new ValidationError(
        ['Expected rrid2crid to be an object mapping registry IDs to lists'],
        'Invalid publish revocations response from Traction',
      );
    }

    const invalidEntryError = (): ValidationError =>
      new ValidationError(
        [
          'Expected every rrid2crid value to be an array of non-empty strings or non-negative safe integers',
        ],
        'Invalid publish revocations response from Traction',
      );

    const parseRevocationId = (entry: unknown): string => {
      if (typeof entry === 'string' && entry.length > 0) {
        return entry;
      }

      if (
        typeof entry === 'number' &&
        Number.isSafeInteger(entry) &&
        entry >= 0
      ) {
        return String(entry);
      }

      throw invalidEntryError();
    };

    const parseRegistryEntry = ([registryId, rawIds]: readonly [
      string,
      unknown,
    ]): readonly [string, readonly string[]] => {
      if (!Array.isArray(rawIds)) {
        throw invalidEntryError();
      }

      return [registryId, rawIds.map(parseRevocationId)];
    };

    return Object.fromEntries(
      Object.entries(rawPublishedMap).map(parseRegistryEntry),
    );
  }

  private notImplemented(method: string): NotImplementedException {
    this.logger.warn(`${method} called before implementation landed`);

    return new NotImplementedException(
      `TractionAdapter.${method} is not yet implemented`,
    );
  }

  /**
   * Extracts the base64url-encoded invitation JSON out of an OOB invitation
   * URL's `oob` query parameter — this is the body ACA-Py's
   * /out-of-band/receive-invitation endpoint expects, not the URL itself.
   */
  private decodeInvitationUrl(url: string): Record<string, unknown> {
    let oobParam: string | null;

    try {
      oobParam = new URL(url).searchParams.get('oob');
    } catch {
      throw new ValidationError(
        [`'${url}' is not a valid invitation URL`],
        'Invalid invitation URL',
      );
    }

    if (!oobParam) {
      throw new ValidationError(
        [`'${url}' is missing an 'oob' query parameter`],
        'Invalid invitation URL',
      );
    }

    try {
      return JSON.parse(
        Buffer.from(oobParam, 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
    } catch {
      throw new ValidationError(
        ["the invitation URL's 'oob' parameter is not valid base64url JSON"],
        'Invalid invitation URL',
      );
    }
  }

  private async fetchConnection(
    context: ConnectorContext,
    token: string,
    connectionId: string,
  ): Promise<Connection> {
    const response = await this.httpClient.request<TractionConnectionRecord>({
      method: 'GET',
      url: `${context.endpointUrl}/connections/${connectionId}`,
      headers: { Authorization: `Bearer ${token}` },
    });

    return this.toConnection(response.data);
  }

  private toConnection(record: TractionConnectionRecord): Connection {
    return {
      id: record.connection_id,
      externalId: record.connection_id,
      state: record.state as ConnectionState,
      alias: record.alias,
      protocol: 'didcomm-v1',
      theirLabel: record.their_label,
      theirDid: record.their_did,
      invitationId: record.invitation_msg_id,
      createdAt: record.created_at,
      updatedAt: record.updated_at,
    };
  }

  /**
   * Maps a raw HTTP-layer failure (an AxiosError, or a cockatiel
   * BrokenCircuitError once the circuit is open) to the AdapterError family
   * the port contract documents. A 4xx other than 429 is treated as a
   * request validation error unless the caller opts into treating auth
   * failures as connector-level outages. Anything else reaching here has
   * already exhausted retries in TractionHttpClient.
   */
  private mapHttpError(
    error: unknown,
    context: ConnectorContext,
    options: { treatAuthAsUnavailable?: boolean } = {},
  ): AdapterError {
    if (error instanceof AdapterError) {
      return error;
    }

    if (axios.isAxiosError(error)) {
      const status = error.response?.status;

      if (status === 404) {
        return new BackendNotFoundError('Traction record was not found', {
          connectorId: context.connectorId,
        });
      }

      if (
        status === 429 ||
        (options.treatAuthAsUnavailable === true &&
          (status === 401 || status === 403))
      ) {
        return new ConnectorUnavailableError(
          `Traction request failed with status ${status}`,
          { connectorId: context.connectorId },
        );
      }

      if (status !== undefined && status < 500) {
        return new ValidationError(
          [error.message],
          'Traction rejected the request',
        );
      }

      if (error.code === 'ECONNABORTED') {
        return new TimeoutError(error.message, {
          connectorId: context.connectorId,
        });
      }
    }

    const message = error instanceof Error ? error.message : String(error);

    return new ConnectorUnavailableError(message, {
      connectorId: context.connectorId,
    });
  }
}
