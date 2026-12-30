# Unified exchange delivery

**Status:** Proposed. Breaking API changes are acceptable before MVP. §9 lists the implementation issues.

[toc]

## 1. Overview

Every issuance or verification is one durable **exchange** with `kind` `credential` or `presentation`. Offers and presentation requests share the same request contract, response shape, `/exchanges` resource, expiry, cancellation and reconciliation. The service owns protocol orchestration; callers never choose the protocol or delivery mode.

The profile decides how an exchange is delivered. Each profile works one way, so delivering the same credential one-shot and over a long-lived connection needs two profiles:

| `delivery.recipient` | Default for | Behavior |
| --- | --- | --- |
| `required` | `didcomm-v1` | Every request carries `recipient_ref`. Reuse the recipient's usable DIDComm connection; if none, return an invitation and deliver once the connection is active. DIDComm sends the offer or proof request; OpenID sends its URL over the connection. The connection is kept for later exchanges (reissue, revocation notice, verification). |
| `optional` | OpenID | Every request is a new single-use interaction; `recipient_ref` is audit-only. OpenID returns its URL with the offer or request. DIDComm (MVP) invites a single-use connection and closes it when the exchange ends; after MVP the message can be embedded in the out-of-band invitation. No usable long-lived connection remains. |

OpenID sessions are never connection rows. `POST /connections` remains for callers that want to set up or replace a recipient's connection ahead of time.

Every URL a holder opens, whether a DIDComm out-of-band invitation or an OpenID offer or authorization request, is an **invitation** record with the same type, status and expiry. A DIDComm invitation belongs to its connection; an OpenID invitation belongs to its exchange (§6).

Out of scope: combined revoke/reissue, holder matching across OpenID exchanges, the OpenID adapter itself, detecting unusable connections (including trust ping), UI, and holder accept/reject. When holder actions are built, define them against exchanges and don't assume operation and exchange IDs are interchangeable.

## 2. API contract

### Starting an exchange

**Credential offer:** `POST /api/v1/tenants/{tenantId}/credentials/offer`

```json
{
  "profile_id": "employee/1.0",
  "claims": { "given_name": "Alice" },
  "recipient_ref": "customer-42",
  "options": { "auto_issue": true, "expires_in": "7d" }
}
```

**Presentation request:** `POST /api/v1/tenants/{tenantId}/presentations/request`

```json
{
  "profile_id": "age-check",
  "recipient_ref": "customer-42",
  "variables": { "min_age": 19 }
}
```

| Field | Contract |
| --- | --- |
| `profile_id` | Issuance or verification profile, as a UUID (exact version), `name/version`, or `name`. |
| `recipient_ref` | The only recipient selector: an opaque, stable ID from the tenant's system (not a name, email, wallet label or claim). Required by `required` profiles (400 `RECIPIENT_REQUIRED` if missing or empty); stored for audit only by `optional` profiles. The service does not authenticate the reference; callers are responsible for targeting only their own recipients. |
| `options.expires_in` | Exchange lifetime from when the offer or request is sent (§5). Same formats as `operation_ttl`. Above the maximum: 400 `EXPIRY_OUT_OF_RANGE` (not capped). |
| `options.auto_issue` | Credential only; default `true`. The service issues, not the agent (§4). |
| `variables` | Presentation only; typed values for the profile's declared parameters (§2, "Presentation variables"). The verification counterpart of an offer's `claims`. |

A bare `name` resolves to the highest published version by semver precedence, ignoring drafts and deprecated versions; profile versions must be semver, validated on create and publish. The resolved version is stored on the exchange. Published versions are immutable, so a queued exchange is dispatched exactly as accepted even if a newer version is published.

Requests reject `connection_id` and request-level `delivery` (strict validation, 400). Unsupported delivery is rejected with `PROTOCOL_NOT_SUPPORTED` or `DELIVERY_MODE_NOT_ALLOWED` before any write or connector call. Raw presentations (`presentation_definition` and `format`, no profile) always use DIDComm with `recipient: required`; one-shot verification needs a profile.

Issuance and verification profiles both gain:

```json
{
  "delivery": {
    "protocol": "didcomm-v1",
    "recipient": "required"
  }
}
```

`recipient` defaults from the protocol. `delivery` is immutable once a version is published; changing it requires a new version. Existing profiles are backfilled to `didcomm-v1` / `required`. Every invitation the service creates uses the tenant display name as label and the connector from profile resolution.

### Presentation variables

Verification profiles may declare typed `parameters` used by predicate templates (for example "today minus `min_age` years"). Applications supply values as `variables` on the presentation request; raw presentations have none. Validation, templating and rendering are specified in the profile templating design, not here.

### Response

Offers, presentation requests and `POST /connections` return `202 Accepted` with the same shape (`exchange_id` is omitted for connections):

```json
{
  "operation_id": "<uuid>",
  "exchange_id": "<uuid>",
  "connection_id": "<uuid>",
  "interaction": {
    "type": "didcomm-oob",
    "status": "pending",
    "url": "<invitation-url>",
    "expires_at": "2026-12-15T20:30:00Z"
  }
}
```

- `connection_id` is informational and `null` when no DIDComm connection is involved.
- `interaction` is the invitation the holder opens, or `null` when none is needed (DIDComm over a usable connection). For DIDComm it is the connection's invitation, shared by every exchange waiting on that connection; for OpenID it is the exchange's own URL. `type` is `didcomm-oob`, `openid-credential-offer` or `openid-authorization-request`; `status` is `pending`, `used` or `expired`.
- `connection_invitation` has the same shape and is present only for OpenID `required` exchanges whose DIDComm connection is pending; otherwise it is omitted.
- Clients render the QR code. `GET /exchanges/{id}` returns the URL while the invitation is pending and the exchange is not final; otherwise `url` is `null`. A DIDComm invitation is used when its connection becomes `active`; the OpenID adapter reports use. Lists never include URLs.

### Routes

Replace `/credential-exchanges` with kind-neutral routes under `/tenants/{tenantId}`, all in the dc Swagger document. Exchange routes use a new `Exchanges` tag added to the dc tag list; `POST /credentials/issue` stays under `Credentials`.

| Route | Purpose |
| --- | --- |
| `GET /exchanges/{exchangeId}` | Read an exchange. |
| `GET /exchanges` | Cursor-paginated; filter by `recipient_ref`, `connection_id`, `kind`, `state`. |
| `POST /exchanges/{exchangeId}/reconcile` | Refresh from the agent without resubmitting. |
| `POST /exchanges/{exchangeId}/cancel` | Cancel before the holder responds (§5). |
| `POST /credentials/issue` `{exchange_id}` | Manual issue when `auto_issue` is false. 409 unless `request-received`; 404 for presentations or other tenants. Same claim logic as `exchange.issue`. |
| `POST /connections` `{recipient_ref, connector_id?, expires_in?, replace?, reason?}` | Create a recipient's connection ahead of time, or replace it with `replace: true` and a required `reason` (§3). `expires_in` sets invitation expiry (default 15 minutes, maximum 30 days). |

Remove `POST /credentials/offer/{operationId}/reconcile`; it duplicates exchange reconcile.

### Errors

| Code | Status | When |
| --- | ---: | --- |
| `RECIPIENT_REQUIRED` | 400 | `required` profile without `recipient_ref`. |
| `PROTOCOL_NOT_SUPPORTED` | 400 | The resolved connector has no adapter for the profile's protocol. |
| `DELIVERY_MODE_NOT_ALLOWED` | 400 | The adapter cannot deliver the profile's mode (`supportsDelivery` returns `false`). |
| `EXPIRY_OUT_OF_RANGE` | 400 | `expires_in` above its maximum. |
| `RECIPIENT_NOT_CONNECTED` | 404 | `POST /connections` with `replace: true` and no current connection for the recipient on that connector. |
| `EXCHANGE_NOT_CANCELLABLE` | 409 | Cancel after the holder responded or in another final state. |
| `RECIPIENT_ALIAS_CONFLICT` | 409 | `POST /connections` without `replace` for a recipient that already has a current or pending connection. |
| `RECONNECT_PENDING` | 409 | `POST /connections` with `replace: true` for a recipient whose replacement connection is already pending. |

Operations fail with `EXCHANGE_EXPIRED`, `EXCHANGE_CANCELLED` or `CORRELATION_LOST` (§4 Dispatch). Existing connection ownership errors are kept.

## 3. Recipients and connections

### Recipient binding

`recipient_ref` is stored as the connection's existing `metadata.alias` and passed to the agent as its local alias (never sent to the holder). The binding comes from connection state; no extra column:

- Two partial unique indexes on `(tenant_id, connector_id, (metadata->>'alias'))`, both `WHERE NOT single_use`: **current** where `state IN ('active','completed')`, **pending** where `state IN ('invited','requested','responded')`. Each recipient has at most one usable connection and one replacement in flight per connector. Lookup reads only these rows, never the agent's alias list.
- Every connection has an alias. `POST /connections` requires `recipient_ref`.
- The migration fails, listing the affected connection IDs, if any connection has no alias or shares an alias within the same index. An operator fixes them before upgrading; the migration never picks one automatically.
- A replaced connection is marked `abandoned`, never deleted or reused for a new agent connection, so credentials and exchanges keep their original `connection_id` and late webhooks cannot land on the new one.

### Lookup for `required` profiles

All steps use the connector from profile resolution.

1. **Usable connection:** the existing pre-send check (`resolveForIssuance`) still runs. A confirmed unusable connection is marked `abandoned` and falls through to step 2; otherwise the exchange is queued for dispatch on it and the response has `interaction: null`.
2. **No usable connection:** if the recipient has a pending connection, attach the exchange to it; otherwise create a pending connection with the same alias. Either way return the connection's invitation; the caller does nothing special. Waiting exchanges are dispatched oldest first once the connection is active.
3. **Promotion:** when the new connection becomes active, the row-locked `onEstablished` hook abandons any other current connection with that alias (reason `replaced`), abandons that connection's open exchanges and queues their remote cleanup (§5), then activates the new row and queues dispatch, all in one transaction.
4. **Invitation expiry:** a pending connection is abandoned when its invitation expires, which expires every exchange waiting on it. An old connection that may still work is untouched.

Once submission starts, never switch connections or resend an uncertain exchange; reconcile first. Send invitations through a channel the tenant trusts for that recipient: the handshake proves control of a wallet, not identity. Credentials issued over a replaced connection get no further DIDComm revocation notices; this is correct when the old wallet is gone and the accepted trade-off otherwise.

### Unusable connections

An agent can keep a connection `active` after the holder deleted it or lost the wallet, so `active` does not guarantee delivery. How a connection is judged unusable (agent state, not-found responses, trust ping, holder reports) is defined separately. This design only needs two paths to a new connection:

- **Confirmed unusable:** mark the connection `abandoned` with a reason. The next exchange for that `recipient_ref` finds no usable connection and returns an invitation (lookup step 2).
- **Suspected unusable:** never switch automatically. The tenant calls `POST /connections` with `replace: true` and a `reason` (connection-management scope). It creates the pending connection and returns its invitation while the current connection stays active; promotion follows lookup step 3, and if the invitation expires the current connection stays.

### One-shot connections

DIDComm connections created for `optional` exchanges have `single_use = true`. Their alias is the `recipient_ref`, or `exchange:<exchange_id>` when none is given. They never satisfy a lookup and are rejected by replace, basic messages and other exchanges.

1. When the exchange becomes final (credential acknowledged or abandoned; presentation verified, failed or abandoned; expired; cancelled), the same transaction marks the connection `abandoned` (reason `one-shot-complete`) and queues `connection.close`.
2. The worker calls the existing `ConnectionPort.deleteById` on the pinned connector. Not-found counts as done; other failures retry, then dead-letter and alert an operator.
3. Close only after the final protocol message. If a credential is issued but no ack arrives, the sweep closes the connection after a one-hour grace period (service constant).
4. Late webhooks are ignored. The wallet may still list the connection; sending a hang-up first is a later improvement.

`credential.connection_id` is kept for audit. One-shot credentials get no DIDComm revocation notice; holders learn of revocation from the registry.

## 4. Delivery flows

### DIDComm sequence (MVP)

```mermaid
sequenceDiagram
    participant C as Caller
    participant S as Exchange service
    participant A as DIDComm agent
    participant W as Holder wallet

    C->>S: POST /credentials/offer or /presentations/request
    S->>S: Resolve profile and, if recipient required, look up recipient_ref

    alt Recipient required with usable connection
        S->>S: Save queued exchange and operation, queue exchange.dispatch
        S-->>C: 202 with IDs and interaction = null
    else Recipient optional, or no usable connection
        S->>S: Save queued exchange and operation on a new or pending connection
        S->>A: Create single-use invitation (new connection only)
        A-->>S: Invitation URL
        S-->>C: 202 with IDs and invitation
        C->>W: Share invitation URL or QR code
        W->>A: Complete DIDComm handshake
        A-->>S: Connection active
        S->>S: Mark invitation used and queue exchange.dispatch atomically
    end
    S->>A: Worker submits offer or proof request
    A->>W: Deliver offer or proof request

    alt Issuance
        W->>A: Request credential
        A-->>S: Credential request received
        alt Automatic issue
            S->>S: Record request and queue exchange.issue atomically
        else Manual issue
            S->>S: Record request-received
            C->>S: POST /credentials/issue with exchange_id
        end
        S->>A: Claim issuance and instruct agent to issue
        A->>W: Deliver credential
        A-->>S: Report issuance outcome
    else Verification
        W->>A: Submit presentation
        A-->>S: Report verification result
    end

    S->>S: Record outcome on exchange and operation
    S-->>C: Deliver outcome webhook if subscribed
```

### OpenID sequence (post-MVP)

```mermaid
sequenceDiagram
    participant C as Caller
    participant S as Exchange service
    participant A as DIDComm agent
    participant W as Holder wallet
    participant O as OpenID backend

    C->>S: POST /credentials/offer or /presentations/request
    S->>S: Resolve profile protocol and validate delivery
    S->>S: Create exchange and operation
    S->>O: Create offer or authorization request
    O-->>S: Interaction URL, stored as the exchange's invitation

    alt Recipient required with usable DIDComm connection
        S-->>C: 202 with IDs and OpenID URL
        S->>A: Worker sends URL as DIDComm basic message
        A->>W: Deliver URL over existing connection
    else Recipient required without usable DIDComm connection
        S->>A: Create single-use DIDComm invitation
        S-->>C: 202 with IDs, OpenID URL and connection_invitation
        C->>W: Share invitation URL or QR code
        W->>A: Complete DIDComm handshake
        A-->>S: Connection active
        S->>A: Worker sends URL as DIDComm basic message
        A->>W: Deliver URL
    else Recipient optional
        S-->>C: 202 with IDs, OpenID URL and connection_id = null
        C->>W: Share OpenID URL or QR code
    end
    W->>O: Open URL and complete OpenID interaction
    O-->>S: Report exchange outcome
    S->>S: Record outcome on exchange and operation
    S-->>C: Deliver outcome webhook if subscribed
```

For OpenID `required` profiles the dispatched payload is the basic message, sent exactly like a DIDComm offer. Its content is an open question (§10).

### Dispatch (MVP)

Every send goes through the `exchange.dispatch` worker; requests never call the agent to send an offer or proof request.

1. One transaction creates the `queued` exchange (`send_submission=not-submitted`) and its operation. With a usable connection it also queues `exchange.dispatch` for that connection. Otherwise it attaches the exchange to the recipient's pending connection, or creates an invited connection with its invitation row (`single_use` for `optional` profiles).
2. For a new connection, create the single-use invitation through the agent and record its external ID, URL and expiry. On failure, fail and abandon the local records and return the error.
3. `ConnectionRepository`'s row-locked `onEstablished(manager)` callback (shared by webhook and reconcile) marks the invitation `used` and queues `exchange.dispatch` for the connection via `jobsService.sendInTransaction`. Only the transition that wins dispatches, so duplicate webhooks cannot double-send. If the invitation is already past `expires_at`, it abandons the connection instead (§5). `connection.established` is unchanged.
4. `exchange.dispatch` is a per-connection drain job `{tenantId, connectionId}` with singleton key `connection:<id>` on a `stately` queue, so duplicate enqueues coalesce without losing work. The worker returns if the connection is not active, then repeatedly locks the oldest `queued`, `not-submitted` exchange on that connection (by `tenant_id`) until none remain. It stops without sending while any exchange on the connection is `uncertain` (step 6).
5. For each exchange it claims `submitting`, sets `expires_at`, rebuilds the payload from `operation.request.body` and the stored profile version, and calls the pinned connector. Success records the agent's `external_id`, `submitted` and `offer-sent` / `request-sent`, and queues `exchange.offer-sent` / `exchange.request-sent`; rejection fails the exchange; ambiguity records `uncertain`, which is never resent.
6. **Lost correlation:** an ambiguous send may reach the agent without returning its `external_id`. Because a connection has at most one submission in flight, reconcile asks the adapter for agent records on that connection created after the claim (`findExchangesByConnection`). Exactly one match: store its ID and reconcile normally. Otherwise retry on later sweeps; at the exchange deadline fail it with `CORRELATION_LOST`, alert an operator, and resume draining. Never resend.

Batch child operations store their item as `request.body`, so dispatch works the same for batch items. Verification-first works the same with `kind=presentation`; once the connection is active, a later offer with the same `recipient_ref` reuses it when the profile resolves to the same connector.

### Embedded invitation (after MVP)

A DIDComm `optional` profile may embed the offer or proof request in the out-of-band invitation (for example connectionless proof requests for VC-AuthN). An adapter with `attached` support creates the exchange and invitation together, stores `external_id` and returns the same response; no dispatch is needed, and the invitation is used on the first holder response. Profile setting `delivery.connection: "none"` skips the handshake, owns the invitation on the exchange and returns `connection_id: null`; whether it becomes the default is an open question (§10). With a handshake the connection is closed as in §3. Verify ACA-Py and BC Wallet support both ways first; Traction reports `queued` until then.

### Service-driven auto-issue

The agent always receives `auto_issue: false` so it cannot issue outside expiry, cancellation or audit controls:

1. The webhook or reconcile transaction that records `request-received` also queues `exchange.issue` when `exchange.auto_issue` is true.
2. The worker reuses `CredentialExchangeService` issue logic and `issue_submission` claims, checking under the row lock that the exchange is not final or expired. Manual issue, auto-issue, expiry and cancel race safely; uncertain submissions are not resent.

Holders wait while the service is down rather than receive credentials it cannot record. `auto_verify` stays enabled.

### Sweep

`exchange.sweep` runs every five minutes across tenants in bounded batches. Each item is processed under its own tenant scope and row lock on its pinned connector:

- **Deadlines:** expires invitations and exchanges past `expires_at` (§5).
- **Drain:** queues `exchange.dispatch` for active connections that still have queued exchanges.
- **Reconcile:** reconciles non-final exchanges whose `last_reconciled_at` (or `updated_at` if never reconciled) is older than their tier. 15 minutes for service- or agent-owed states (`submitting`, `uncertain`, `request-received` with auto-issue pending, issued awaiting ack); 24 hours for holder-owed states. Both are service constants.
- **One-shot close:** closes one-shot connections whose credential was issued without ack after the grace period (§3).

## 5. Expiry and cancellation

Expiry has two stages, each with its own deadline:

| Stage | Owner | Starts | Default | Maximum | Set by |
| --- | --- | --- | ---: | ---: | --- |
| Invitation | Invitation | Creation | 15 minutes | 30 days | `POST /connections` `expires_in`; service default for invitations created by exchanges |
| Exchange | Exchange | Dispatch claim | 7 days | 30 days | `options.expires_in` |

Defaults and maximums are service constants. `exchange.expires_at` is `null` while the exchange is queued; it is set when dispatch claims submission. Callers who need a longer-lived invitation create the connection with `POST /connections` first.

- **Deadlines:** the sweep enforces both stages, so expiry may act up to one sweep interval late. Handlers that advance an exchange or connection (webhooks, reconcile, `onEstablished`, workers) check deadlines under the same lock, depending on state: an invitation deadline applies only while the invitation is `pending`, and an exchange deadline only while the exchange is `queued`, `offer-sent` or `request-sent`. A passed deadline in those states expires the record and ignores the event; after the holder responds, events are processed normally (for example, manual issue after the deadline).
- **Invitation expiry:** marks the invitation `expired`. For a DIDComm invitation it abandons the pending connection, which expires every exchange waiting on it.
- **Exchange expiry:** acts only on exchanges that are queued or sent but unanswered; a holder response makes the exchange ineligible. The sweep reconciles once before finalizing. In one transaction it finalizes the exchange, fails the operation with `EXCHANGE_EXPIRED`, closes a one-shot connection (§3), queues `exchange.expired`, and queues remote abandonment if submission was `submitted` or `uncertain`.
- **Cancel:** same locking and cleanup, emits `exchange.cancelled`, fails the operation with `EXCHANGE_CANCELLED`. A pending connection with no other waiting exchange is abandoned. Returns 409 `EXCHANGE_NOT_CANCELLABLE` after the holder responded or in another final state; repeating a completed cancel returns 200.
- **Connection removal:** deleting or abandoning a connection, including promotion, abandons its open exchanges and queues remote cleanup.
- **Remote abandonment:** `exchange.abandon-remote` tells the wallet the exchange is void. It retries, then dead-letters with an operator alert; local state is never rolled back. Late webhooks cannot revive an exchange; late presentations produce no verified event.
- **Operations:** extend `computeOperationExpiresAt` so an operation is never purged while its exchange is non-final (dispatch reads its request); failed-operation retention (default 72 hours) applies after that.

## 6. Persistence

A new migration renames `credential_exchange` to `exchange` (registered migrations are never edited) and backfills existing rows:

| Column | Notes |
| --- | --- |
| `kind varchar(16) NOT NULL` | `credential` / `presentation`; backfill `credential`. |
| `delivery_mode varchar(16) NOT NULL` | Route actually taken: `connection` or `invitation`; backfill `connection`. |
| `recipient_ref varchar(255)` | Nullable (`optional` profiles); for listing and audit. Also the alias of any connection the exchange creates (§3). |
| `state varchar(32)` | Add `queued` and presentation states (`request-sent`, `presentation-received`, `verified`, `verification-failed`, terminal). |
| `send_submission varchar(32) NOT NULL` | Same claim states as `issue_submission`; backfill `submitted`. |
| `auto_issue boolean NOT NULL` | Backfill `false` (existing agent behavior unchanged). |
| `expires_at timestamptz` | Null while queued; backfill from `created_at` plus the exchange default. |
| `last_reconciled_at timestamptz` | Sweep tiering (§4). |
| `profile_id uuid` | Resolved issuance or verification profile version (null for raw presentations); backfill from the credential's `issuance_profile_id` where present. |

New `invitation` table, tenant-scoped:

| Column | Notes |
| --- | --- |
| `id uuid`, `tenant_id uuid NOT NULL` | |
| `connection_id uuid`, `exchange_id uuid` | Exactly one is set (check constraint): DIDComm invitations belong to the connection, OpenID and connectionless ones to the exchange. |
| `type varchar(40) NOT NULL` | `didcomm-oob`, `openid-credential-offer`, `openid-authorization-request`. |
| `status varchar(16) NOT NULL`, `expires_at timestamptz NOT NULL` | `pending` / `used` / `expired`; index `(status, expires_at)` for the sweep. |
| `url text`, `external_id varchar(255)` | URL cleared when used or expired; external ID for correlation. |

- `connection` gains `single_use boolean NOT NULL DEFAULT false`.
- Keep `issue_submission`, `issue_operation_id` and nullable `external_id`; rename `uq_credential_exchange_backend` to `uq_exchange_backend`; add index `(tenant_id, connection_id, state, created_at)`.
- Batch membership uses the existing `operation.batch_id`; the exchange has no batch column.
- Remove `ConnectionProtocol.OPENID4VC`; the migration fails if such rows exist.
- Presentation operations set `operation.exchange_id`. Invitation delivery adds a leading `invitation` step: `invitation → offer → request → issue` and `invitation → request → presentation → verify`.
- Every DIDComm-issued credential records `credential.connection_id`.

## 7. Adapter ports and queues

```ts
type ExchangeDelivery =
  | { kind: 'connection'; connectionId: string }
  | { kind: 'invitation'; label?: string; expiresAt?: string };
```

- `ExchangeDelivery` replaces the optional `connectionId` on `OfferCredentialRequest` / `PresentationRequest`. Issuer/verifier results gain optional invitation data (type, URL, external ID, expiry), stored as an `invitation` row.
- `supportsDelivery(protocol, kind, mode)` returns `'native' | 'attached' | 'queued' | false`: `queued` uses the service dispatch path, `attached` is adapter-managed, `false` rejects before writes.
- Issuer/verifier `findExchangesByConnection(context, connectionId, createdAfter)` lists agent records on a connection for lost-correlation recovery (§4 Dispatch). Traction supports the `connection_id` filter; the creation-time filter is applied by the adapter.
- Issuer/verifier `abandonExchange(context, id, reason)` sends problem-report cleanup. Only `SubmissionRejectedError` guarantees the agent changed nothing.
- `ConnectionPort.sendInteraction` sends a basic message (RFC 0095) carrying an OpenID URL. After MVP.
- MVP Traction: native connection delivery, queued invitations for both kinds, `auto_issue: false` always.
- New pg-boss queues with DLQs and the repo's default retry policy: `exchange.dispatch`, `exchange.issue`, `exchange.abandon-remote`, `exchange.sweep` (every five minutes), `connection.close`. Deadlines have no per-row jobs. Batch items use the existing `credential.bulk-item` queue.

## 8. Consistency and events

### Invariants

- Every query and worker reload is tenant-scoped. Jobs carry only `tenantId` and IDs and always reload.
- `connector_id` is pinned at creation; dispatch, expiry and cancel use it, so a connection in another wallet cannot trigger dispatch.
- Initial sends use `send_submission` claims; issuance uses `issue_submission`. Reconcile and sweep never resend.
- Webhook routing extends to `present_proof`, updating exchange and operation together.
- Audit creation, dispatch, expiry, cancellation and connection closure; never log claims, variables or invitation URLs.

### Events

Progress events use `exchange.*`, include `kind` and use the exchange UUID as `resourceId`; outcomes stay on their resource. The renames are breaking, accepted before MVP.

| Event | Meaning |
| --- | --- |
| `connection.established` | Unchanged. |
| `exchange.offer-sent`, `exchange.request-sent` | Offer / proof request (or its OpenID URL) reached the agent. |
| `exchange.request-received` | Holder requested the credential (was `credential-exchange.request-received`). |
| `exchange.presentation-received` | Every presentation on receipt, before verification; followed by `presentation.verified` or `presentation.verification-failed`. |
| `exchange.expired`, `exchange.cancelled`, `exchange.failed` | Expiry, cancellation, or rejected submission / agent abandonment. |
| `credential.issued`, `.accepted`, `.rejected`, `.revoked` | Unchanged. |
| `presentation.verified` | Was `credential.verified`. |
| `presentation.verification-failed` | Verification completed unsuccessfully. |

### Batch

Batches are credential-only. Items follow their profile's recipient mode and use `recipient_ref` like single offers. Each item gets its own exchange and child operation; invitation items return their recipient's invitation. `required` items with the same tenant, resolved connector and `recipient_ref`, in the same batch or across requests, share one connection: no usable connection means one invitation, and all items are dispatched once it is active. `optional` items each get their own single-use connection (§3). Item `options.expires_in` overrides the batch's, which overrides the service default. This is many holders per batch; OpenID4VCI multi-credential issuance to one holder is later.

## 9. Rollout

One GitHub issue per phase. Each phase builds, lints and passes tests on its own, and updates Swagger decorators, `docs/openapi.yaml` and the generated UI types for the API it changes. Phases 1–6 are MVP and API-only.

| # | Issue | Scope | Design | Depends on |
| ---: | --- | --- | --- | --- |
| 1 | Exchange schema | Rename `credential_exchange` to `exchange`; add and backfill columns; `invitation` table; `connection.single_use`; update entities and repositories. No behavior change. | §6 | — |
| 2 | Unified exchange records | Presentations as exchanges, `present_proof` webhook routing, `/exchanges` routes, `POST /credentials/issue`, remove offer-operation reconcile, `exchange.*` event renames. Breaking. | §2 Routes, §6, §8 | 1 |
| 3 | Recipients and dispatch | Alias indexes (the migration fails on unaliased or duplicate connections), lookup and promotion, `POST /connections` with `recipient_ref`, `expires_in` and `replace`, invitation records, the per-connection `exchange.dispatch` drain for every send, lost-correlation recovery, one-shot closure, abandoning confirmed unusable connections. Breaking. | §3, §4 Dispatch | 2 |
| 4 | Common request contract | Profile `delivery.{protocol,recipient}` with backfill; `profile_id` (UUID, `name/version` or `name`) replacing `verification_profile_id`; semver validation on create and publish (the migration fails, listing them, if any non-semver version exists); `recipient_ref` as the only selector; common offer, presentation, batch and connection responses; errors; `ExchangeDelivery` and `supportsDelivery` ports; presentation `variables`; batch items. Breaking. | §2, §7, §8 Batch | 3 |
| 5 | Exchange lifecycle | Service-driven auto-issue, the sweep (deadlines, tiered reconcile, one-shot close), two-stage expiry, cancellation, remote abandonment, operation retention. | §4 Auto-issue, §4 Sweep, §5 | 4 |
| 6 | Documentation | Architecture, workflow and config docs; remove "missing connection ID means OpenID." | — | 5 |
| 7 | Embedded DIDComm invitations (after MVP) | Embedded offers and proof requests, `delivery.connection: "none"`, once ACA-Py and BC Wallet support is verified. | §4 Embedded invitation | 5 |
| 8 | OpenID4VCI/VP adapter (after MVP) | Adapter, exchange-owned invitations, basic-message URL delivery, and the response's `connection_invitation`; no change to the request contract. Resolve the basic-message open question first. | §4 OpenID sequence, §7 | 5 |

## 10. Decisions and alternatives

Agreed:

- Profiles own delivery through `recipient: required | optional`; one way per profile; `recipient_ref` is the only selector.
- `recipient_ref` is the connection alias, unique per tenant and connector among current and pending connections. Exchanges for a recipient with a pending connection wait on it. Replaced connections and their open exchanges are abandoned. Confirmed unusable connections are replaced on the next exchange; suspected ones only through `POST /connections` with `replace: true`. Detection, including trust ping, is defined separately.
- One-shot interactions use `single_use` connections, leave no usable connection and get no DIDComm revocation notice. An issued credential with no ack closes its connection after a one-hour grace period.
- Every send goes through `exchange.dispatch`, a per-connection drain that sends one exchange at a time, oldest first, and rebuilds the payload from the operation request and the stored, immutable profile version; there is no separate pending payload. A send that loses its agent ID is matched by connection and time, or fails with `CORRELATION_LOST`; it is never resent.
- Every holder-facing URL is an `invitation` record owned by a connection (DIDComm) or an exchange (OpenID), so `interaction` behaves the same for every protocol.
- The service, not the agent, issues. Expiry has two stages: invitation (default 15 minutes) and exchange (default 7 days, from dispatch), both capped at 30 days by service constants. No tenant overrides in MVP.
- The five-minute sweep enforces deadlines and reconciles in two tiers (15 minutes, 24 hours); handlers treat passed deadlines as expired.
- `profile_id` accepts a UUID, `name/version`, or `name` (highest published semver version); the resolved version is stored on the exchange.
- Presentation requests supply `variables` for the profile's declared parameters; templating itself is defined separately.
- Cancellation and connection-mode expiry are in MVP. Interaction URLs stay readable until used or expired, never in lists.
- Every connection has an alias; migrations fail on unaliased or duplicate connections and on non-semver profile versions rather than fixing data automatically.
- Profile `delivery` is immutable per published version. OpenID `required` profiles reuse or invite a DIDComm connection to deliver the URL.
- Background queues use the repo's default retry policy. Batches are credential-only.
- No MVP UI. Exhausted remote-abandon retries dead-letter and alert an operator.

Rejected alternatives:

| Alternative | Reason |
| --- | --- |
| Callers set up connections and orchestrate offers themselves. | Duplicates orchestration and race handling in every consumer. |
| Accept `connection_id` as a selector alongside `recipient_ref`. | Two names for one recipient; callers would track IDs across reconnections. |
| Let a missing `recipient_ref` mean one-shot. | A dropped field silently sends an invitation, batches mix modes unnoticed, and audit cannot tell intent from error. |
| Let requests override the profile's delivery. | Same profile behaves differently per call; audit cannot tell intent, and callers start choosing protocols. |
| Separate recipient-binding column or table. | Duplicates connection state; the alias plus partial unique indexes already define the binding. |
| Replace suspected unusable connections automatically. | Silence is inconclusive; could strand a working connection and the credentials issued over it. |
| Reject exchanges for a recipient whose connection is pending. | Breaks batches with several items per recipient and forces callers to retry. |
| Separate reconnect route. | Same request and response as `POST /connections`; `replace: true` covers it. |
| Send inline when a connection is active. | Two send paths with duplicated claim and uncertainty handling; the response is 202 either way. |
| Encrypted pending payload on the exchange. | Duplicates `operation.request`, which already holds the request. |
| Invitation URL and status columns on the exchange. | DIDComm invitations are shared by every exchange waiting on a connection; a separate record keeps one shape for all protocols. |
| Per-row scheduled expiry jobs. | More queues and cancel/reschedule races; sweep latency is acceptable. |
| Tenant expiry overrides in MVP. | Per-request `expires_in` covers the need; add later if required. |
| Let the agent auto-issue. | Bypasses expiry, cancellation and audit. |
| Keep one-shot DIDComm connections after the exchange. | Leaves an unbound channel that outlives the interaction it was created for. |
| Kind-specific `issuance_profile_id` / `verification_profile_id`. | Same concept on different endpoints. |
| Infer protocol from `connection_id`. | Couples protocol to delivery; blocks OpenID-over-DIDComm and invitation flows. |
| Model OpenID sessions as connection rows. | No persistent channel or connection state machine. |
| Separate presentation-exchange table. | Duplicates dispatch, expiry and reconcile. |

Open questions (after MVP):

| Question | Resolve before |
| --- | --- |
| Basic-message content carrying an OpenID URL: bare URL or text plus URL. Agree with wallet teams. | Phase 8 |
| Whether `delivery.connection: "none"` becomes the default for DIDComm `optional` profiles. | Phase 7 |
