# Credential workflows

Register credential definitions, create issuance profiles, offer credentials and request presentations.

Back to the [developer guide](../DEVELOPER.md).

## Connection invitation links

Creating a DIDComm connection invitation returns the original `invitation_url`
and, when shortening succeeds, a separate `short_invitation_url` with
`short_invitation_expires_at` in the operation result. If shortening fails
(for example, an unsupported format or missing `APP_PUBLIC_URL`), creation
still completes and preserves the original invitation and connector identity.
The short-link fields are omitted and a warning is logged without the
invitation URL or payload. The short URL is built from `APP_PUBLIC_URL` and resolves
without authentication to the invitation JSON; anyone with the link can read
the invitation. It expires after 24 hours and can be revoked sooner when the
connection's invitation is removed. Resolution checks the target tenant's
current status and refuses inactive tenants with `403`; expired links and
abandoned connections return `410`. Reactivating a tenant does not restore
invitations on connections abandoned during deactivation.
Connection metadata retains the short URL
and expiry while the invitation remains available. The UI uses the short URL
for its QR code and falls back to the original URL after expiry or for older
invitations. API clients accepting an invitation should use the original URL.
`GET /api/v1/tenants/{tenantId}/connections/{connectionId}/qr` returns a PNG QR
code of the short URL (`connections:manage`, `Cache-Control: no-store`). It
responds 404 when the connection has no short link and 410 once it expires or
the connection is abandoned; there is no fallback to the original URL.
`APP_PUBLIC_URL` must be reachable by the wallet resolving the link; outside
production it defaults to `http://localhost:$PORT`, as for the OIDC issuer.
Short links resolve at `/api/v1/tenants/{tenantId}/invitation-id/{code}`.
The shared `common/short-link` module stores tenant-scoped codes, target URLs,
expiry, and revocation in the independent `short_link` table. Its service can
create, resolve, and revoke links without a connection or a URL decoder; it
does not fetch targets or prescribe an HTTP response. Existing metadata-only
links are not migrated and must be recreated.

The `short-link.purge` job runs hourly on worker-enabled pods and physically
deletes expired or revoked links, including their target URLs. Each run deletes
at most 50 batches of 500 links; any backlog remains for the next run. The queue
is cluster-exclusive, and separate expiry and partial revocation indexes support
the bounded selections. Active, unrevoked links are retained. Completed or deleted
connections do not extend link lifetime; their detached links are removed after
expiry. Once purged, a link resolves as not found (`404`) rather than gone (`410`).

The connection-specific invitation handler associates the stored link with a
connection through `invitation_short_link_id`, enforces connection lifecycle
rules, and decodes the target into invitation JSON. Connection metadata keeps
only the short URL and expiry for presentation, not the lookup code. Future
handlers can use the same storage for other URL types and responses, such as
redirects; no generic HTTP endpoint or OpenID handler is provided yet.
The shared `common/decoder` module selects the first registered URL decoder
matching the URL. Decoder, registry, and short-invitation service result types
are generic and default to `unknown`; the OOB decoder returns an invitation
object. Currently only out-of-band (`oob`) invitation URLs are supported.

## AnonCreds credential-definition registration

`POST /api/v1/tenants/{tenantId}/credential-definitions` now accepts
`name`, `schema`, required `options`, and optional `issuer`, `connector_id`, and
`metadata`. Immutable format-specific publication settings belong in `options`;
`metadata` remains free-form client annotations. This replaces the old
`schema_definition`, `external_id`, and `connector_type` request fields.
The required `options.format` enum selects the format-specific options class;
there is no root-level `format` request field. This deliberately differs from
the review wording that described `format` as a shared root field. Responses
continue to expose their root `format` value, which is kept equal to
`options.format`.
Independent schema management and existing credential-definition imports are
not part of this workflow.

```json
{
  "name": "Employee Credential",
  "schema": {
    "definition": {
      "schema_name": "employee",
      "schema_version": "1.0",
      "attr_names": ["given_name", "family_name", "employee_id"]
    }
  },
  "issuer": { "method": "indy" },
  "options": {
    "format": "anoncreds",
    "tag": "default",
    "status": {
      "revocation": { "enabled": true }
    }
  },
  "metadata": {
    "issuer": "DMV"
  }
}
```

Alternatively, use `schema.id` to resolve an existing published schema and
create this issuer's credential definition against it. Exactly one schema
source is required. `options.format` selects the handler that interprets the
free-form `schema.definition`. AnonCreds requires `schema_name`,
`schema_version`, and `attr_names`; other formats define their own schema
shape. An inline AnonCreds `schema_version` must be two or three numbers
separated by dots, such as `1.0` or `1.0.0`, because the ledger rejects any
other form. Formats without a schema validator may accept the object as-is.
Select an existing issuer with either `issuer.id` or `issuer.method`,
never both, or omit `issuer` to use the connector's default. Traction selections
must match its configured
public DID; the abstraction layer never creates, promotes, or endorses DIDs.
The wallet must already use `askar-anoncreds` and its public DID's registry key
must match its wallet key.

For ACA-Py 1.6.0 legacy-Indy registrar compatibility, the Traction adapter maps
an unnamespaced `did:indy:<21-or-22-character-base58-identifier>` to the bare
backend registry identifier for schema/definition publication, issuer lookup filters,
and definition ownership comparison. The canonical wallet DID remains unchanged
in issuer selection, registry-key verification, and local registration state.
Namespaced or malformed `did:indy` identifiers are rejected rather than stripped.
This workaround is marked `BUG`/`TODO` for removal when the deployed registrar
supports the wallet representation; it does not establish end-to-end publication
or revocation readiness.

For AnonCreds, revocation defaults to **enabled** and the tag defaults to
`default`. Set `options.status.revocation.enabled` to false for non-revocable
issuance. Status settings are nested under each format's options so other
formats can define their own status settings. Each format handler strictly
validates and normalizes its own options.
Options are stored in a separate JSONB column, returned read-only, and rejected
on PATCH; metadata remains editable free-form annotations. All declared
credential-definition formats pass DTO validation, but only AnonCreds has a
registered handler. Other formats return `FORMAT_NOT_SUPPORTED` without
creating a definition or operation. The no-registration handler is an
unregistered placeholder, not a supported issuance path. Signing keys never
enter the registration request or application database.

The response is a `202` Operation with `result.credential_definition_id`.
Poll the existing operation endpoint; the definition's GET response includes
`registration_state`, `registration_operation_id`, resolved `issuer`/`schema`/`cred_def`,
and its pinned `connector_id`. The `credential-definition.register` queue
processes AnonCreds definitions only; it has no recurring reconciliation job.

The nullable `issuer_id`, `schema_id`, and `cred_def_id` columns hold confirmed
identities. Provisional artifact IDs remain in registration progress until
confirmed. Definition responses and issuance use the identity columns.

The identity cutover migration requires a coordinated deployment: stop old API
and worker instances before running it, then start the new version. It stops
if identities are missing, inconsistent, or duplicated and need operator
reconciliation; it does not resolve ambiguous records automatically.
Deployments with legacy demo placeholders should run the previous version's
seeder first, so those known placeholders become unverified drafts.

The `issuer`, `schema`, and `cred_def` response objects are always present, each
with a nullable `id`. Their meanings depend on format:

| Format    | `issuer.id`                                | `schema.id`                       | `cred_def.id`                   |
| --------- | ------------------------------------------ | --------------------------------- | ------------------------------- |
| AnonCreds | Issuer DID                                 | Ledger schema ID                  | Ledger credential-definition ID |
| mDL       | IACA AKI, lowercase hex without separators | doctype                           | null                            |
| SD-JWT VC | iss                                        | vct                               | null                            |
| W3C VC    | Issuer DID/URL                             | Explicitly selected specific type | null                            |

Unknown identifiers are `null`, including on unverified drafts. Provisional
artifact IDs remain registration progress only. The root `id` and `connector_id`
remain internal UUIDs. Use `cred_def.id` for the confirmed AnonCreds identifier.

The UI shows these native identifiers separately from the internal definition
UUID, with unknown values displayed as unavailable. Issuance-profile selection and
onboarding readiness polling require a published, registered definition with a
connector and nonblank `issuer.id` and `schema.id`, plus `cred_def.id` for
AnonCreds. They do not fall back to `external_id`. Other formats do not require a
credential-definition ID; their registration support is unchanged.

Seeded credential definitions are unverified drafts without native identifiers.
Their seeded issuance profiles cannot issue credentials until the definitions
have been registered. Reseeding preserves definitions with registration
progress or real external identifiers.

Create is idempotent by `(tenantId, name, format)`. A matching request must
resolve to the same connector, issuer, schema, and normalized immutable options,
otherwise it returns `409`. Metadata is free-form annotation data and does not
affect publication identity.
An explicit `schema.id` must match the original artifact ID, even when two
published schemas have identical content. The transactional lookup prefers an
active row and locks it so concurrent failed replays return one new operation.
An inactive fallback is selected deterministically by newest creation time and ID.
A ready definition returns its completed
operation. A pending definition returns its current operation and enqueues a
singleton-keyed continuation. A failed definition gets a new operation and
continues from its saved progress. A deactivated ready definition returns
`409 REGISTRATION_REPLAY_UNAVAILABLE`, with its existing ID and no reactivation.

The worker looks up deterministic schema and definition IDs before publishing.
It stores the backend job/transaction correlation as soon as a publication
response arrives, then checks the deterministic lookup on later runs instead
of repeating a pending publication. Endorsement (`wait`/`action`) and
revocation-registry readiness are pending states: the worker schedules one
follow-up after 15 seconds, up to 20 checks (about five minutes). When that
window ends the operation remains `PROCESSING`; repeating POST queues another
check. Backend rejection or another error settles the operation as `FAILED`;
there is no automatic failure retry. Repeating POST creates a new operation
and resumes from the definition's saved progress.

Before either schema or definition publication, a short transaction records
durable intent keyed by tenant, pinned connector wallet and deterministic
artifact identity. Different local definitions sharing that identity cannot
both publish it. No database connection is retained across backend calls.
A lost response, timeout or indeterminate backend error leaves that intent
closed: later runs perform lookup and adopt the artifact once visible, without
submitting it again. These checks use `awaiting_schema_discovery` or
`awaiting_definition_discovery` rather than claiming endorsement is pending.
A conclusive rejection (an explicit failed publication or
a non-transient 4xx response) permits a new attempt after lookup finds nothing.
Pending and uncertain outcomes are never treated as rejection.
If the backend never exposes an uncertain artifact, backend-aware manual
investigation is still needed; repeating POST does not clear the intent.
Deleting a local definition also does not clear it. Published artifacts are
not deleted on local failure.
Revocable definitions remain pending until the backend's active registry is
finished, an initial accumulator exists, capacity remains, and its public
tails file is reachable. ACA-Py owns registry initialization and rollover.

Webhook-driven progress is a follow-up, not implemented here. A later change
can use `endorse_transaction` and `revocation_registry` topics matched against
the saved transaction ID; note that ACA-Py's wire topic `revocation_registry`
differs from our internal `ProtocolTopic` of the same name.

### Operation Response Contract

Operation reads require an authenticated tenant-scoped token, not a dedicated
operations scope. The routes under `/api/v1/tenants/:tenantId/operations` are:

- `GET /:operationId`: operation status and result; supports `Prefer: wait=30`.
- `GET /`: list with optional `state`, `type`, `cursor`, and `limit` filters.
- `GET /:operationId/items`: batch children with optional `state`, `cursor`,
  and `limit`; returns 404 for a missing, foreign, or non-batch parent.
- `GET /:operationId/request`: original `{ method, path, body }`, unredacted,
  with `Cache-Control: no-store`. Each successful retrieval synchronously
  records a `read` audit entry with user/client actor identity, access time,
  resource type `operation_request`, and the operation ID. Audit metadata does
  not contain the request body or credential attributes. If auditing fails,
  the endpoint fails without returning the payload. Unknown or foreign
  operations return 404 without a successful-access audit entry.

Migration `000039` adds the audit `read` action and must be applied before using
request retrieval. Its rollback refuses to remove the enum value while any
retained audit entry uses it, preserving append-only audit history.

List responses use `{ data, pagination: { next_cursor, has_more } }`, with
default limit 20 and maximum 100. Cursors use the shared cursor-pagination
utility.

Status reads accept `Prefer: wait=30` to wait for the requested operation's
state or steps to change, for standalone operations and batch parents alike.
Batch-item reads additionally support the same preference, watching the parent
and all tenant-scoped child states and steps, not just the requested page or
state filter.
The wait is capped at 30 seconds; `wait=0` or no wait preference returns
immediately. Invalid or duplicate wait values return 400. Checks run once per
second. Terminal operations return immediately. Timeout returns HTTP 200 with
the normal operation envelope (status) or paginated response (items), without
extra fields. First-view TTL treatment applies only when preparing the final
response, not during the wait. Missing or purged operations return 404.
Client disconnects stop further reads and response preparation; database calls
already in flight may finish, but no connection is held between checks.

Operation representations share six core fields: `id`, `type`, `state`,
`created_at`, `updated_at`, and `result`. They also include `batch_id`, which
is null for standalone operations and batch parents and identifies the parent
for batch children, plus `steps`, a persisted array of `{ type, state }`
progress entries. Known phase names include `register`, `offer`, `request`, and
`issue`; phase names remain open strings, while step states are
`pending`, `processing`, `waiting`, `completed`, `failed`, or `skipped`.
Credential-registration operations additionally include `problem_details`;
other operation types omit it.

Non-batch pending and processing reads return `result: null`. Completed results
contain operation-type-specific data; ordinary failures contain `code` and
`message`.
Historical failures without usable details return `OPERATION_FAILED` and
`Operation failed`. Credential registration currently also retains resource
references and progress in `result`, including while processing and on failure.
Request bodies and internal tenant, external-ID, view, and expiry fields are
not included in these representations. Original requests may contain PII and
remain transient data stored on the Operation, subject to its TTL and purge.

Batch parents have a type ending in `-batch` and no `batch_id`. Processing
parent reads compute `{ total, pending, processing, completed, failed }` from
their tenant-scoped children. Settlement marks the parent `failed` if any
child fails, otherwise `completed`. Completed parents and failed parents
with stored settlement counts return
`{ total, completed, failed, errors }`, using the final counts stored at
settlement so totals survive child purge. Older completed parents without
stored counts fall back to counting retained children. Errors are sampled from
retained children, capped at 100, and shaped as `{ id, code, message }`; individual
failure details remain subject to child TTL. Reads do not overwrite the stored
settlement counts.
Pending parents return null. Parent-level failures without settlement counts
use the ordinary `{ code, message }` failure shape rather than a batch summary.
Terminal operations returned by single or list reads are marked viewed on
first retrieval, using the existing TTL calculation without moving `updated_at`.

Registration Operation responses include `problem_details: null` when no
diagnostic is recorded. When a worker step encounters an error, this becomes
an RFC 9457-aligned object with `type`, `title`, `detail`, `instance`,
`stage`, `retryable`, and optional
`backend_status`/`backend_code`. `detail` is a bounded, sanitized backend reason
or a safe local message. Only selected backend error fields are read; headers,
request configurations, response objects, credentials, and stack traces are
not copied into this object. Polling remains HTTP 200 even when an operation
has failed; `backend_status` describes the upstream request.
This uses the RFC 9457 data model as an embedded diagnostic, not an
`application/problem+json` HTTP error response. Successful POST and GET
responses remain `application/json` Operation representations with HTTP
202 and 200 respectively. `status` is deliberately omitted: an upstream
400 must not be represented as the status of a successful polling response.
`backend_status`, `backend_code`, `stage`, and `retryable` are documented
extension members. Consumers must ignore extensions they do not recognize
and must not parse `detail` or `title` for machine decisions.
Each newly recorded occurrence gets a persisted `urn:uuid:` `instance`,
an opaque identifier rather than a URL to fetch. Repeated reads retain
that identifier. A later error occurrence has a new instance.
The global synchronous HTTP `{ error: { code, message, ... } }` envelope and
other operation types are unchanged. Historical failures without retained
backend errors expose null rather than fabricated details.
Earlier stored `about:blank` diagnostics are normalized to the documented
registration type/title on reads, without fabricating an instance.

The `result` retains `credential_definition_id` on failure, along with
`cred_def: { id }`, `code`, `message`, and `registration`
progress. Newly created and retried operations include `cred_def` immediately,
with a null ID until confirmed. Worker results use the same confirmed identity
written to the definition columns, including while revocation setup is pending
or has failed. Existing stored operations are not rewritten, so historical
results and idempotent replays of those operations may omit `cred_def` and
include the former `external_id`.
Progress exposes
`stage`, the active `artifact`, and that artifact's `id`, `job_id`,
`transaction_id`, and `state`. An `id` returned with `wait` or `action` is
provisional; only `finished` establishes a published artifact ID. Preflight
and completed stages have no active artifact. Resolved identities are exposed
separately as the definition response's `issuer.id`, `schema.id`, and `cred_def.id`.
Per-artifact correlations remain persisted internally so a repeated POST can
continue.
`wait`/`action` responses are accepted pending progress, never proof of
publication or issuance-readiness. A schema must resolve before definition
creation; definition lookup and revocation checks still gate readiness.

### Credential registration failed

Problem type:
`https://github.com/bcgov/digital-trust-common-service/blob/main/docs/DEVELOPER.md#credential-registration-failed`

Stable title: `Credential registration failed`. A prerequisite validation,
explicit backend failure, or permanent backend rejection stopped this
registration. The recommended status for a standalone HTTP representation of
this domain problem is 422; this API currently embeds it in an Operation and
does not use that status for polling. The upstream status, if known, is
`backend_status`. `retryable` is false. Correct the reported prerequisite or
backend rejection, then repeat POST to start a new operation from saved
progress. Do not clear the progress or publication correlations.

Existing database records migrate to `unverified`: an external identifier alone
does not prove wallet ownership. They remain readable, but must be replaced with
verified registrations before new profile creation/publication or issuance.
Profiles cannot substitute another connector wallet for a registered definition.
The migration's rollback refuses null or oversized external identifiers instead
of deleting data or fabricating references; resolve those records before rollback.

The Traction issuer uses issue-credential v2 with the native `anoncreds` filter,
automatic issuance after holder requests, and retained exchange records.
When a credential transitions to issued, the same database transaction enqueues
`credential.issuance`. Its format-specific handler currently supports issuer-side
AnonCreds exchanges on Traction. It reads
`GET /issue-credential-2.0/records/{cred_ex_id}` and saves the AnonCreds detail
record's `rev_reg_id` and `cred_rev_id` under credential metadata `_issuance`.
That namespace is internal and omitted from credential list/detail responses.
The revocation request timestamp is stored as `revocation_requested_at`, and
its operation ID remains in `metadata.revocation_request.operation_id`; both
are visible on credentials. The operation ID is retained even after the
corresponding operation expires. Rolling back the timestamp migration is
refused while any revocation request timestamps remain.

### Publishing pending revocations

`POST /api/v1/tenants/:tenantId/credentials/publish-revocations` requires
`credentials:revoke`. With no body, it publishes every pending revocation for
the tenant; with `issuance_profile_id`, it scopes publication to one profile.
Unknown or cross-tenant profile IDs return 404.

The service selects pending credentials from local state
(`revocation_requested_at` set, `revoked_at` null, `state = issued`) and plans
connector/format-specific publish targets. For Traction AnonCreds targets, it
uses the persisted `_issuance.rev_reg_id` and `_issuance.cred_rev_id` values
from issuance metadata and publishes only those requested entries. It does not
publish all pending entries from the remote registry.

Credentials are marked `revoked` only when ACA-Py confirms publication for the
requested entry. If publish returns a subset, the operation settles `failed`
with `REVOCATION_NOT_PUBLISHED` and includes both the published map and the
unpublished credential IDs in failure details. Credentials that cannot be
published because they have no revocation identifiers also fail with explicit
per-credential diagnostics and are not sent to Traction.

Each entry of the operation result's `failures` has a `code`. When ACA-Py
refuses one credential, the rest of the batch still publishes and that
credential is reported with a backend-neutral revocation code:

| Code | Meaning |
| --- | --- |
| `REVOCATION_REGISTRY_NOT_FOUND` | Revocation registry or status list is unknown |
| `REVOCATION_LIST_NOT_FOUND` | Registry has no revocation list |
| `REVOCATION_NOT_SUPPORTED` | Credential cannot be revoked |
| `REVOCATION_REQUEST_INVALID` | The request sent to the connector was invalid |
| `REVOCATION_REJECTED` | Refused for any other reason |
| `REVOCATION_IDENTIFIERS_MISSING` | No status list entry recorded yet; retry |
| `REVOCATION_NOT_PUBLISHED` | Not confirmed as published; retry |
| `ASYNC_PUBLISH_UNSUPPORTED` | Ledger write was deferred by the connector |

Connector outages and timeouts fail the whole target with codes such as
`CONNECTOR_UNAVAILABLE` or `TIMEOUT`.

Traction/ACA-Py holder notifications are requested explicitly per credential:
when the credential has an associated connection, the adapter sends
`notify: true` with `connection_id` and `notify_version: 'v1_0'`; otherwise it
sends `notify: false` so ACA-Py does not fail when no connection is available.

Remote calls run outside database transactions. The identifiers must commit
before the handler deletes the remote exchange using
`DELETE /issue-credential-2.0/records/{cred_ex_id}`. Cleanup waits for remote
state `done` so the issuer can process the holder's acknowledgement. Local
credential and exchange records remain; the local exchange is advanced to `done`
before deletion, and reconciling a completed local exchange no longer requires
the remote record. Explicitly non-revocable credentials store null identifiers.
Missing or inconsistent identifiers retain the exchange and fail the job rather
than guessing a revocation ID from a credential signature.

For credentials linked to a local exchange, the handler records cleanup as
`pending` in the same transaction that saves issuance metadata and observes
`done`. Terminal `done` and `abandoned` observations also enqueue cleanup in
their state-transition transaction. After deletion, cleanup is recorded as
`completed`; a failed deletion leaves it pending. The internal cleanup state
also supports `attention-required` when issuance or its revocation identifiers
cannot be established safely. A null state means cleanup is not tracked,
including for existing records; it does not establish that a remote record is
absent. Legacy credentials without a linked exchange continue to use their
issuance metadata alone.
Rolling back the cleanup-state migration is refused while any cleanup state is
recorded.

For Traction issuer exchanges, `done` and `abandoned` are terminal protocol
states; terminal status alone does not establish that deletion is safe.
`credential-issued` (also reported as `credential_issued`) is not terminal:
the holder's acknowledgement may still be pending, even though the local
credential is issued and its operation has completed. Active, unknown, and
local-only failure states must not be treated as terminal remote states.

Cleanup scheduling and worker dispatch are shared across registered
format/protocol handlers. Only exchanges with a matching handler are queued;
connector I/O is performed through the issuer adapter. For `abandoned`
AnonCreds exchanges, the format handler verifies the correlated issuer record.
It deletes without a credential only when the remote record has no
`cred_issue` attachment and local issuance was never submitted. If issuance did
occur, its revocation identifiers are committed before adapter deletion. If an
abandonment was observed first, confirmed issuance also corrects the credential
to `issued` in that transaction, without changing a `revoked` credential. When
no issuance timestamp was recorded, `issued_at` is the time issuance was
confirmed during cleanup, not necessarily when the credential was issued. The
earlier operation outcome and its notifications are not revised.
Missing or ambiguous evidence, or missing required identifiers, leaves the
record for attention rather than guessing. If the live remote exchange is still
active, cleanup is deferred without marking it for attention; a later terminal
observation can enqueue another attempt. Operation expiry is a retention
deadline, not proof that the exchange is terminal.

The `credential-exchange.cleanup` worker retries retrieval, persistence, and
cleanup failures with backoff, then sends exhausted jobs to its dead-letter
queue for investigation/replay. It dispatches cleanup to the registered
handler matching the exchange's format and protocol. Observing `done` or
`abandoned` enqueues cleanup transactionally, including duplicate terminal
observations when cleanup remains pending. Jobs are keyed by the local
exchange ID.
`credential.issuance` independently retries the same handler through
`credential.issuance.dlq`. Both issuance producers use the credential ID as
`singletonKey`. The queue's `stately` policy permits only one active job per
credential, while allowing different credentials to run concurrently and
coalescing duplicate enqueues in the `created` state. An enqueue returning null
because a matching `created` job exists is expected.
Observing a later transition of the local exchange to `done` enqueues another
cleanup attempt for an already-issued credential, without repeating issuance.
Retries preserve existing metadata and saved identifiers. A remote 404 is
accepted after issuance metadata has been saved. Abandoned cleanup also accepts
it without metadata when issuance was never submitted and any credential is
neither `issued` nor `revoked`, so a retry can finish after a successful delete.
Successful cleanup is marked internally so duplicate jobs do not repeat
connector calls. Credo issuance handling is not implemented and never deletes
remote records.

For an existing `credential.issuance` queue created with the `standard` policy,
coordinate the rollout: pause issuance producers, drain outstanding issuance
jobs, stop its workers, and recreate the empty queue with `stately` before
resuming keyed producers and workers. Preserve any required job history first.
pg-boss queue policies are immutable, and startup `createQueue` calls do not
change an existing queue's policy. Do not mix old unkeyed producers with the new
workers; no automatic deletion or recreation of existing queues is performed.

State updates normally arrive through a reachable, authenticated Traction webhook.
For local development without an inbound webhook, use the explicit offer
reconciliation read below. OID4VCI and VC proof/envelope configuration remain
out of scope.

### Creating an issuance profile

`POST /api/v1/tenants/:tenantId/profiles/issuance` requires `profiles:manage`.
The profile inherits its connector and credential format from its tenant-owned
credential definition. Profiles start as drafts and must be published before use.

```json
{
  "name": "employee",
  "version": "1.0",
  "credential_definition_id": "<local-definition-uuid>",
  "claims": {
    "required": ["given_name"],
    "properties": {
      "country": { "enum": ["CA", "US"] }
    }
  }
}
```

Delivery currently supports `didcomm-v1` and defaults to it when omitted.
`claims` is an optional profile overlay shaped like the claims document:
`required` adds required claim names, and `properties.<name>.enum` or `const`
restricts values. Every claim must exist in the credential definition.
Definition constraints remain in force; profile rules may only tighten them.
Format-mandatory claims cannot be made optional. Defaults and other validation
keywords are not allowed in profile overlays. Optional `display`, `metadata`,
and `description` retain their existing purpose. Draft edits can replace
`claims` and `delivery`; published profiles remain immutable.

Create, update, publish, and deprecate return an `IssuanceProfile` directly
(creation uses HTTP 201; the other mutations use HTTP 200). Delete returns
HTTP 204.

For AnonCreds, define `schema.definition.attributes` as a flat map of attribute
names to semantic types, for example `{ "given_name": "string", "age": "integer" }`,
alongside the native schema name/version metadata. The adapter translates
semantic values to AnonCreds' flat wire representation, where raw values are
strings. AnonCreds definitions may instead supply JSON Schema `properties`;
registration rejects them with HTTP 400 unless issuance profiles can compile
them under strict Ajv, so non-standard keywords such as `x-label` are refused
before registration is queued. Inline schemas are checked before any connector
call; imported `schema.id` schemas are checked after the issuer and schema are
looked up on the connector. Other formats may define claims with JSON Schema. Existing profile
migrations derive `claims.required` from legacy required and optional-attribute
metadata, and discard legacy defaults; no defaults are applied to offers.
Credential-definition registration persists a `register` step whose current
state is updated by the owning registration service or worker; detailed backend
stage, artifact, and correlation data remains in `result.registration`.

### AnonCreds verification queries

The query a verification profile stores for AnonCreds is an OpenID4VP 1.0 DCQL
query, plus predicates listed beside it. It is validated by
`verification-profile/dcql/anoncreds-query.ts`. The verification profile
endpoints do not accept this format yet; they still take a DIF Presentation
Exchange `presentation_definition`.

```json
{
  "query": {
    "credentials": [
      {
        "id": "person",
        "format": "anoncreds",
        "meta": {
          "schema_id_values": ["Th7MpTaRZVRYnPiabds81Y:2:Person:1.0"]
        },
        "trusted_authorities": [
          {
            "type": "did",
            "values": ["did:indy:bcovrin:test:Th7MpTaRZVRYnPiabds81Y"]
          }
        ],
        "claims": [{ "id": "given_name", "path": ["given_name"] }]
      }
    ]
  },
  "predicates": [
    {
      "id": "adult",
      "credential": "person",
      "path": ["birthdate_dateint"],
      "op": "<=",
      "value": "{{dateint (years_before @today 19)}}"
    }
  ]
}
```

The `anoncreds` format and the `did` and `anoncreds_cred_def` trusted-authority
types are defined by this service, not by OpenID4VP.

Each credential query has:

- `id` and `format: "anoncreds"`.
- `trusted_authorities`, required and non-empty. `did` entries list issuer
  DIDs and `anoncreds_cred_def` entries list credential definition ids. Trusting
  an issuer alone is allowed; trusting a schema alone is not.
- `meta.schema_id_values`, optional. The credential must use one of the listed
  schemas and come from one of the trusted authorities.
- `claims`, optional: the attributes to reveal, each `{ "id", "path" }` where
  `path` is a single attribute name.

Each predicate has `id`, `credential` (the id of a credential query), a
single-attribute `path`, an `op` of `>=`, `>`, `<=` or `<`, and a `value`. The
value is a 32-bit integer or a string that is exactly one `{{…}}` template.
The query validator checks the template's shape. The separate template checker
described below checks its contents.

The validator rejects, with HTTP 400:

- DCQL `credential_sets`, `claim_sets`, `multiple` and claim `values`, and any
  unknown property.
- An id used twice among credential queries, among one credential query's
  claims, or among predicates.
- A predicate whose `credential` matches no credential query.
- A credential query with neither claims nor predicates.
- Two attribute names in one credential query, across its claims and
  predicates, that differ only by case or spaces. AnonCreds treats them as the
  same attribute.

Attribute types are not checked. The error lists every issue found, each with
its location as path segments:

```json
{
  "code": "BAD_REQUEST",
  "message": "AnonCreds query failed validation",
  "details": [
    {
      "path": ["query", "credentials", 0, "multiple"],
      "message": "Unknown property"
    }
  ]
}
```

Shape problems are reported first; the rules that span the query are checked
once the shape is valid. The `dcql` library is imported only inside
`verification-profile/dcql/`, which an ESLint rule enforces.

#### Parameter contract

The OpenAPI components `VerificationParameters`, `VerificationParameter`, and
`VerificationVariablesSchema` define the upcoming per-exchange variable contract.
They are not accepted by the current DIF-based profile endpoints yet.

A profile declares up to 64 scalar parameters, each with a `type` and optional
bounds, enum, format, default, and description. For example, `minimum_age` can
declare `type: integer`, `minimum: 19`, `maximum: 100`, and `default: 19`, for use
in `{{dateint (years_before @today minimum_age)}}`. The bounds are policy:
applications can request a stricter age check but cannot lower it below 19.

The read-only `variables_schema` copies those parameter definitions into its
`properties`, requires exactly the names without defaults, and sets
`additionalProperties: false`. Application variables cannot override the separate
system values `@now` and `@today`.

The pure `verification-profile/verification-parameters.ts` module validates
declarations and derives this schema. It rejects unknown keywords, incompatible
types, non-finite or inconsistent bounds, enums and defaults outside their
constraints, invalid dates, and timestamps without a timezone. Declaration shape
errors are reported first; once the shape is valid, cross-field errors are
collected in the same `{code, message, details[]}` response shape as query errors.
Derivation does not apply defaults or mutate the declarations.

`validateVerificationVariables(schema, variables)` in the same module validates
application values against the server-derived `variables_schema`, independently
of credential format. Omitted `variables` means `{}`; explicit null, arrays, and
other non-object values are rejected. Defaults apply only to omitted properties,
including defaults of `0`, `false`, or `""`. Supplied invalid values are never
coerced, replaced, or removed.

Compiled variable validators are reused by schema content in a bounded
process-local cache of 128 entries; variable values are validated on every call.
Equivalent schema objects share a validator, while changed constraints use a
separate validator.

The function returns a fresh object containing resolved scalar values and never
mutates the input or schema. Missing, unknown, mistyped, out-of-bounds, enum, and
format errors are collected in one HTTP 400 response, with paths under
`["variables", ...]` and no supplied values echoed in error details. Template
syntax inside variable strings stays literal. Callers must validate variables
before any exchange write or connector call; endpoint wiring follows separately.

#### Predicate templates

The pure `verification-profile/verification-template.checker.ts` module accepts
`query`, optional `predicates` and `parameters`, and an explicit time context
from `createVerificationTimeContext(instant)`.
It validates declarations and template contents and returns `variablesSchema`
and checked template sources. Query-format validation is the caller's
responsibility and must run separately before this checker. The checker does
not select formats, validate DCQL semantics, or strip format-specific fields:
AnonCreds, SD-JWT, mdoc, and mixed-format queries use the same template checks.
It only guards the input containers and predicate value types needed for safe
template checking. It is not wired to publishing endpoints yet.

Templates occupy an entire predicate `value`, contain exactly one `{{...}}`
expression, and are limited to 1,024 JavaScript UTF-16 code units and eight
expression levels (the outer expression is level one). Only declared scalar
parameters, `@now`, `@today`, number literals, and these helpers are permitted:

- `years_before(date, years)` subtracts calendar years and returns `YYYY-MM-DD`.
  The offset must be a nonnegative integer. A parameter used as the offset must
  have a nonnegative domain through its minimum or enum. February 29 is clamped
  to February 28 when the target year is not a leap year.
- `dateint(date)` returns numeric `YYYYMMDD`.

Both helpers accept valid `YYYY-MM-DD` dates or timestamps with `T`, seconds,
and a timezone of `Z` or a colonized offset. Leap seconds are not supported.
Timestamps are converted to their `America/Vancouver` date. The input date and
the converted date must both be in years 0001 through 9999; invalid dates,
unsupported timestamps, missing/extra arguments, and out-of-range results
throw rather than normalize. Date parameters must declare `format: date` or
`format: date-time`; defaults, enum values, and variables follow these same
format restrictions.

For example:

```json
{
  "parameters": {
    "minimum_age": {
      "type": "integer",
      "minimum": 19,
      "maximum": 100,
      "default": 19
    }
  },
  "value": "{{dateint (years_before @today minimum_age)}}"
}
```

The `value` belongs to a predicate beside the query; the example omits the other
profile fields. On December 21, 2026 in Vancouver, the default computes
`20071221`. With a `birthdate_dateint <= value` predicate this proves the holder
is at least 19 without revealing their birthdate. February 29 birthdays become
eligible on March 1 in non-leap years under this cutoff policy.

`@now` is the supplied instant as a UTC ISO timestamp; `@today` is its Vancouver
calendar date. Both are captured once for all checks in a call and remain
separate from ordinary parameters named `now` or `today`.

Every declared parameter must be used, and every parameter reference must be
declared. Blocks, partials, decorators, comments, built-in/unknown helpers,
property/parent/bracket traversal, hash arguments, string/boolean/null literals,
unescaped output, and templates outside predicate values are rejected.

The checker precompiles each accepted source and trial-renders defaults,
representative required values, numeric bounds, and each enum member. Every
result must be an int32. Trials vary one parameter at a time; they are not an
exhaustive proof over all combinations or future dates. Runtime validation
remains mandatory.

#### Exchange rendering

`VerificationTemplateRenderer.render(profile, variables, instant)` accepts an
immutable published profile descriptor: `tenantId`, `id`, `version`, `status`,
the caller-validated `query`, optional `predicates`, and the server-derived
`variablesSchema`. Draft and deprecated profiles cannot be rendered. The
descriptor must come from a tenant-scoped server lookup, never an application
request body. Query-format validation remains the caller's responsibility.

Every call validates variables, resolves defaults, and derives `@now`/`@today`
once for all predicates from the supplied instant. The caller must capture the
instant once per exchange and reuse it across related operations. Pass
`undefined` for variables when none are supplied. The result contains fresh
`variables`, `time`, and deeply copied `predicates`, with every `value` converted
to an int32. No query or predicate metadata is normalized or stripped.
Runtime helper failures and invalid int32 outputs produce an HTTP 400 with
predicate-value paths; no partial result is returned.

Each renderer instance has an isolated Handlebars environment and a process-local
LRU cache of at most 128 published profile versions, keyed by tenant ID, profile
ID, and version. A cache miss checks declarations, structure, and template
sources before compiling them, but does not repeat publish-time trial renders.
Only sources and compiled templates are cached, never variables, timestamps,
or rendered results. Reusing an identity with a changed cached template source
or an invalid published profile produces an HTTP 500; published definitions
must be immutable. Endpoint wiring and conversion to connector-specific proof
requests follow separately.

### Traction presentation requests

The Traction adapter sends connected AnonCreds proof requests with
`auto_verify: true` and `auto_remove: false`. Fixed non-revocation intervals
and AnonCreds predicates are supported at the adapter port. A terminal `done`
or `verified` state is successful only with an explicit `verified: true` result.
Verified adapter records expose revealed attributes and satisfied predicates;
self-attested values are not exposed as verified attributes. Do not retry a
submission after an ambiguous response: the agent may have sent the request.

Failed-record preservation is agent-configured, not guaranteed by
`auto_remove: false`. ACA-Py 1.6's connected
[send-request route](https://github.com/openwallet-foundation/acapy/blob/1.6.0/acapy_agent/protocols/present_proof/v2_0/routes.py)
does not pass its `auto_remove_on_failure` option to the
[manager](https://github.com/openwallet-foundation/acapy/blob/1.6.0/acapy_agent/protocols/present_proof/v2_0/manager.py).
Leave
`--no-preserve-failed-exchange-records` (or
`ACAPY_NO_PRESERVE_FAILED_EXCHANGE_RECORDS`) disabled to preserve failed
records. The adapter warns when the returned record does not confirm failure
retention; it does not block or replay the request. If the agent removes a
failed record, a later read returns backend-not-found.

### Offering a credential

`POST /api/v1/tenants/:tenantId/credentials/offer` requires `credentials:offer`:

```json
{
  "profile_id": "employee/1.0",
  "claims": {
    "given_name": "Alice",
    "family_name": "Smith",
    "employee_id": "TEST-001"
  },
  "delivery": {
    "connection_id": "<local-connection-uuid>"
  }
}
```

Use a published `profile_id` (UUID or `name/version`). Direct offers using
`credential_definition_id` are no longer supported. The profile supplies
`delivery.protocol`; caller-supplied protocol fields are rejected.
The stored definition determines format; identifiers are not parsed to guess it.
`claims` is an unsigned JSON object validated against the definition and profile
overlay; nested objects and arrays are supported when declared by the definition.
No defaults are applied. AnonCreds supports flat scalar attributes only; its
adapter converts semantic integer, number, and boolean values to strings and
sends omitted optional attributes as empty strings. This unsigned input does not
select W3C-form AnonCreds or supply a proof.
The offer operation persists the format-neutral `offer`, `request`, and `issue`
steps as their owning service or protocol worker observes transitions. For
example, after an offer is sent and the service is waiting for a holder request:

```json
{
  "steps": [
    { "type": "offer", "state": "completed" },
    { "type": "request", "state": "waiting" },
    { "type": "issue", "state": "pending" }
  ]
}
```

Protocol-specific registration or exchange details stay in `result`; operation
reads do not reconstruct steps from stage strings or live exchange rows.

The delivery connection is a tenant-owned local UUID, not Traction's ID. New
connections pin the connector used to create them.
Connection creation and invitation acceptance use AnonCreds with DIDComm v1;
the request does not include a `protocol` field.
`POST /api/v1/tenants/{tenantId}/connections` accepts an optional `connector_id`:
a tenant-owned active connector UUID selects that connector; omitting it or
using `"default"` selects the tenant's configured default, falling back to the
sole active connector when no default is configured. Before offering, the service
verifies the completed handshake in the definition's connector wallet and
resolves its external connection ID. An unbound legacy row is adopted only by
exact invitation correlation in that explicitly selected wallet; ambiguous,
missing, cross-wallet, or abandoned connections cannot issue. The original
top-level `format`, `attributes`, and `connection_id` fields are rejected.

An explicit connector UUID that is missing, belongs to another tenant, or is
inactive returns HTTP 400 with `CONNECTOR_SELECTION_INVALID`. These cases share
the same message and never fall back to another connector. A broken configured
default, missing adapter, or credential-decryption failure remains a server error.

`GET /api/v1/tenants/{tenantId}/connections` also accepts an optional
`connector_id` UUID query parameter. It can be combined with state, protocol,
and cursor pagination; keep the same filters when requesting the next page.

An incomplete handshake or unavailable/inconsistent connection binding returns
HTTP 409. Legacy invitation discovery sends `invitation_msg_id` to Traction's
`GET /connections` with `limit=2`, distinguishing zero, one, or multiple matches
without scanning the wallet. Every returned invitation ID must still match.
This filter is implemented before pagination in ACA-Py
[1.4.0](https://github.com/openwallet-foundation/acapy/blob/1.4.0/acapy_agent/connections/routes.py)
and [1.7.0](https://github.com/openwallet-foundation/acapy/blob/1.7.0/acapy_agent/connections/routes.py);
the [Traction plugin image](https://github.com/bcgov/traction/blob/2073ebeab8a0884f53eaf947482b44f29bc58123/plugins/docker/Dockerfile)
uses ACA-Py 1.7.0. An unrelated result is a correlation conflict, not a fallback
to wallet-wide discovery.

Optional `options: { "auto_issue": true }` preserves the default: the issuer
automatically issues after a holder requests the credential. Set `auto_issue`
to false to wait for the explicit issuer action after a holder request. This
flag does not control offer delivery or holder acceptance. Only actual booleans
are accepted, not null or string values. Backend exchange records are always
retained (`auto_remove: false`, `auto_remove_on_failure: false`) so
reconciliation can read them. These retention flags and `auto_offer` are not
caller options on this endpoint, which already sends an offer.

If webhook delivery is unavailable, call
`POST /api/v1/tenants/:tenantId/credentials/offer/:operationId/reconcile`
with the same scope. It returns HTTP 200 with the current operation, which may
still be processing. It reads the saved exchange in its pinned wallet, verifies
holder correlation, and reuses webhook state handling, including guarded
transitions and durable notifications. Existing-exchange observation verifies
tenant, pinned connector, and holder identity without requiring an active
handshake or reviving an abandoned connection. Legacy connector bindings are
adopted only through an exact, unambiguous invitation match in that pinned
connector. New offers still require a completed handshake. A newly observed
connection establishment and its durable notification commit together; delayed
or racing webhooks do not send a second establishment notification.
Reconciliation and webhook processing share the guarded ACTIVE-boundary helper,
including direct-to-completed observations. Reconciliation returns an explicit
`established` result after its row-locked state writes and durable enqueue commit;
only then may the caller emit the in-process event.
Reconciliation never resends an offer. Missing backend exchange or holder records
and inconsistent exchange correlation return 409; transient backend failures
remain failures, not missing-record conflicts. Do not retry offer submission
after an uncertain response. `issued` means the issuer sent the credential;
verify backend `done`/holder receipt separately before claiming wallet delivery.

An offer's local exchange, operation, and credential are created before the
Traction request; the backend exchange ID is saved only after a response is
received. A webhook processed before that ID is saved can match nothing. The
worker logs the unmatched state change and completes the job without retrying
it. If the ID is subsequently saved, explicit reconciliation can read the
current backend state, but it does not replay the lost event and still obeys
the normal local state-transition guards.

If Traction creates an exchange but the response is lost, invalid, or cannot be
persisted, the local exchange may have no backend ID. The reconciliation
endpoint then returns 409 and cannot discover it. The adapter may also mark an
offer failed after an uncertain backend response; reconciliation does not
reverse terminal local states. An authenticated webhook supplies a backend ID,
but the queued state change does not retain the originating connector ID or a
local offer identifier. An unmatched webhook therefore does not by itself
establish which local offer owns the remote record.

ACA-Py 1.7.0 can
[list issuer exchange records](https://github.com/openwallet-foundation/acapy/blob/1.7.0/acapy_agent/protocols/issue_credential/v2_0/routes.py)
by connection, thread, role, and state. The current offer path does not save a
thread ID before submission, and multiple offers can share a connection, so
listing alone does not establish a safe association. There is currently no
supported API to attach an uncorrelated backend ID to a local offer. Do not
guess a match, resend the offer, or delete an uncertain record; retain it for
operator investigation, including recovery of any required revocation
identifiers.

The offer response includes a local `exchange_id`; use it with
`GET /api/v1/tenants/:tenantId/credential-exchanges/:exchangeId` to read its
durable normalized state, or `POST .../:exchangeId/reconcile` to refresh it
without resubmission. Explicit issuance is
`POST .../:exchangeId/issue`: it is valid only for an issuer exchange after
`request-received`, returns a `credential.issue` operation, and concurrent or
repeated calls reuse the same retained tenant-owned action without contacting
the backend, including during an outage, unless the previous attempt was
definitively rejected or never sent. Token acquisition failure returns 502,
backend request rejection returns 400, and a missing backend exchange returns 409. A definite failed attempt ends its operation with
`{ code: "SUBMISSION_REJECTED", message: "Credential issue was not submitted" }`
and releases the claim to `not-submitted`; a repeated POST creates a new issue
operation after fresh holder/exchange verification. The failed operation remains
available until normal retention. Its parent offer stays processing because the
holder request is still valid. Failure notification and claim release commit
together; an interrupted failure transaction keeps the claim protected instead
of risking a replay.

Use reconciliation to refresh an ambiguous outcome. A timed-out, uncertain,
malformed-success-response, or interrupted
submission is never replayed, even after operation retention; reconcile the
exchange instead. Existing offer operation IDs remain unchanged.
Backfilled connections without a connector binding are adopted only through
exact invitation identity in the exchange's pinned connector. Exchange
observation does not require or advance the connection's handshake state.
Missing remote exchange records return 409 from both exchange actions, before
an issue claim is created. Transient read failures are not converted into
missing-record conflicts.

A newly observed holder request enqueues a `webhook.dispatch` notification for
`credential-exchange.request-received`, with the local exchange UUID as
`resourceId`, even when the offer is already processing.
Notification enqueue and monotonic progress commit together: concurrent,
duplicate, or delayed observations do not send a second request notification.
Use that UUID to read the exchange and explicitly issue when `auto_issue` is
false. The current dispatcher is a stub that acknowledges intents without HTTP
delivery; callers must poll the exchange for now. Without inbound backend
webhooks, reconcile to discover the request.

The additive retry migration removes the redundant issue unique index while
retaining the latest-action FK/index and the durable marker. Rolling it back
after multiple attempts for an exchange fails the old uniqueness constraint
rather than deleting operation history; plan a forward fix instead.

## Adapter registry

`AdapterRegistry` (`apps/digital-trust-common-service/src/adapter-registry/`) maps a connector type
to the adapter that implements the credential ports, and resolves which adapter serves a given
tenant. Callers never name Traction or Credo directly.

Adapters register themselves at startup and advertise their own capabilities — the registry holds no
per-connector knowledge:

```ts
// In an adapter module's onModuleInit
this.registry.register(this.tractionAdapter);
```

`AgentAdapter` therefore carries `connectorType` and `supportedFormats` (`AdapterCapabilities` in
`@app/credential-ports`). The registry keys its map on the adapter's own `connectorType`, so an
adapter cannot be filed under a type it does not implement. The first entry of `supportedFormats` is
the connector's **primary** format, used when a caller omits one; the type is a non-empty tuple
(`SupportedFormats`), so an adapter with no formats is a compile error, and `register()` rejects one
at startup for callers that reach it untyped.

### Resolution order

`resolve(tenantId, format?, options?)` returns `{ adapter, connector, format }`:

1. **`options.adapterOverride`** — platform-admin escape hatch (see below).
2. **`options.connectorId`** — explicit connector, e.g. an issuance profile's `connector_id`.
3. **`tenant.config.default_connector`** — the tenant default, set via
   `PATCH /api/v1/tenants/:id/config`.
4. **Fallback** — the tenant's single active `ConnectorCredential`.

Setting a default is optional, so step 4 serves tenants that have never configured one. It is
deliberately strict: **zero** active connectors and **more than one** are both errors. Guessing
which connector a tenant meant could issue a credential from the wrong agent, and nothing about
that failure is visible afterwards.

A connector reached by id — from tenant config or from a caller — is selected out of the tenant's
own connectors rather than fetched by id, so isolation is structural: another tenant's row is never
in the candidate list. It must also be `active`. A `default_connector` that is missing, not a
string, or names a row the tenant does not own is refused, never silently followed. The config
endpoint validates the same things on write, but that is not enough on its own: `config` is JSONB
with no foreign key, and a connector can be deactivated after the default was set. Deleting the
tenant's default connector returns HTTP 409; change or clear `default_connector` through the config
endpoint before deleting it. Deletion and default selection serialize on a tenant-row lock, so a
concurrent config update cannot select a connector that has been deleted. This also applies to
automatic default assignment and config replacement through the general tenant update endpoint.
Default selection also locks the connector row through active-state validation and assignment,
preventing a concurrent deactivation between those steps. Deactivation after the assignment commits
remains allowed; connectors are not automatically reactivated with their tenant.

Connector updates run health checks and Traction webhook registration outside database transactions.
Persistence briefly locks the tenant-scoped connector row and compares its endpoint, connector type,
active state, encryption key version, and encrypted credentials with the validated snapshot. A changed
snapshot triggers a fresh merge and remote validation, up to three attempts; continued contention
returns HTTP 409 without persisting stale credentials. Remote webhook effects cannot be rolled back
with the database, so a failed write or exhausted retries can still require webhook reconciliation.

Note that `ConnectorCredentialService.findById()` is deliberately **not** used here. It is the
HTTP-caller entry point and answers "not found" unless given an `AuthContext`, which an internal
resolver has no way to supply.

### Errors

| Condition                                                                                          | Error                            | `code`                                   |
| -------------------------------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------- |
| No adapter registered for the connector type                                                       | `ConnectorUnavailableError`      | `CONNECTOR_UNAVAILABLE`                  |
| Caller-supplied `connector_id` (connection creation) missing, inactive, or owned by another tenant | `ConnectorSelectionInvalidError` | `CONNECTOR_SELECTION_INVALID` (HTTP 400) |
| Stored or configured default connector missing, inactive, or owned by another tenant               | `ConnectorUnavailableError`      | `CONNECTOR_UNAVAILABLE`                  |
| No active connector, or an ambiguous fallback                                                      | `ConnectorUnavailableError`      | `CONNECTOR_UNAVAILABLE`                  |
| Requested format not in `supportedFormats`                                                         | `FormatNotSupportedError`        | `FORMAT_NOT_SUPPORTED`                   |
| Override requested but not permitted                                                               | `ForbiddenException`             | HTTP 403                                 |

Registering two adapters for the same connector type throws a plain `Error` at startup — a
misconfiguration should be loud, not silently resolved to whichever registered last.

### `ADAPTER_OVERRIDE_ENABLED`

Defaults to `false`. When on, a **platform-admin** caller may pass `adapterOverride` to route an
operation through a different connector type than the tenant's configured one. Both conditions must
hold; either failing raises `ForbiddenException` rather than silently ignoring the override, so a
privilege failure is never hidden from the caller. The override still requires the tenant to have an
active connector of the overridden type — it selects an adapter, it does not conjure credentials.

The override is a service-level parameter only; no credential controller accepts an `?adapter=`
query parameter yet.

> **Note:** `ConnectorType` currently exists twice — `@app/credential-ports` (the port-layer enum)
> and `connection/connection.entity.ts` (the entity enum). The string values are identical;
> `toPortConnectorType()` bridges them. Collapsing the two is a tracked follow-up.
