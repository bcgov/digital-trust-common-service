# Authorization

Scope catalog, role-to-scope overrides, tenant guards, tenant switching and JWT audience.

Back to the [developer guide](../DEVELOPER.md).

## Authorization scope catalog

The canonical OAuth scope names live in `@app/auth` (`libs/auth/src/constants/scopes.constants.ts`) and are seeded into the `role_scope` table by migration `000013_create-role-scopes`.

### Scope levels

| Level | Scopes |
|-------|--------|
| **Level 1 — tenant superuser** | `tenants:admin` (implicitly grants all Level 2 + Level 3 scopes) |
| **Level 2 — domain operations** | `credentials:offer`, `credentials:verify`, `credentials:hold`, `credentials:revoke`, `connections:manage`, `profiles:manage`, `users:manage`, `clients:manage` |
| **Level 3 — read-only** | `logs:read`, `audit:read` |

### Role → scope seed (`role_scope` table)

| Role | Scopes |
|------|--------|
| `owner` | `tenants:admin` |
| `admin` | all Level 2 + Level 3 scopes (including `credentials:hold` / `credentials:revoke`) |
| `member` | `credentials:offer`, `credentials:verify` |
| `readonly` | _(none — GET endpoints that require no specific scope)_ |

`platform-admin` is **not** a scope. It is a JWT **role** claim that bypasses `ScopeGuard` and `TenantGuard`. Machine clients may carry `platform-admin` or a tenant-scoped role (`owner`, `admin`, `member`, `readonly`) via the `oauth_client.roles` column.

**Setting `oauth_client.roles`:**

1. Prefer the OAuth client API: `POST /api/v1/tenants/:tenantId/clients` with a `roles` array, or `PATCH /api/v1/tenants/:tenantId/clients/:clientId` with the same field. Tenant admins may assign tenant-scoped roles to their own clients. Only a `platform-admin` caller may assign or clear `platform-admin`. Responses include `roles`. `tenantId` comes from the path (not the body); `created_by` is recorded from the authenticated user `sub`.
2. Tokens issued via `client_credentials` for that client include a `roles` claim, which `ScopeGuard` uses (e.g. for `GET /admin/operations/stats` when the claim is `platform-admin`).

Client IDs are globally unique, immutable, and prefixed `dtcs_`. The UI suggests an ID derived from the client name, which callers can customize. API callers may omit `client_id` to receive a random generated ID. The plaintext `client_secret` is returned once on create and on `POST .../rotate-secret`; list/get responses never include it.

Assigned scopes must be in the published catalog, present in `OIDC_SCOPES`, and a subset of the caller's effective scopes (`tenants:admin` expands to all Level 2 + Level 3). `platform-admin` bypasses the caller-subset check.

**User-token scope resolution:** the provider derives a user token's API
scopes from the role at every issuance — login, refresh, and
`POST /api/v1/auth/switch-tenant` — by resolving `role_scope` (and the
tenant's `tenant_role_scope` override) for the token's `tenant_role` and
`tenant_id` as it signs the JWT, so a user JWT's API scopes are exactly the
`OIDC_SCOPES`-allowlisted scopes of the *current* role for the active tenant: a
scope the Grant still holds from login or a tenant switch is dropped once the
role loses it, and only the
non-API scopes (`openid`, `offline_access`, and any identity scope the token
was issued with) are kept as granted. The interaction handler also checks an
API scope a client explicitly requests against the same mapping and rejects a
request the role does not cover. `extraTokenClaims` stamps `tenant_id`,
`tenant_role`, and `roles: [<tenant_user.role>]`. Client-credentials tokens
continue to take scopes from `oauth_client.scopes` at registration.

The server-wide allowlist is configured via `OIDC_SCOPES` (see `.env.example`). Every scope granted to an `oauth_client` must appear in that allowlist.

## Role → scope overrides

The `role_scope` seed above is the platform default. A tenant can replace the
scopes of a role for itself; overrides live in `tenant_role_scope`
(migration `000019_create-tenant-role-scope`) and are resolved at token
issuance, so they reach the JWT `scope` claim.

### Endpoints

| Method | Path | Auth |
|--------|------|------|
| `GET` | `/api/v1/scopes` | Any valid JWT |
| `GET` | `/api/v1/roles` | Any valid JWT — platform defaults |
| `GET` | `/api/v1/tenants/:tenantId/roles` | Any valid JWT for that tenant — effective mapping |
| `PATCH` | `/api/v1/tenants/:tenantId/roles/:role/scopes` | `tenants:admin` |
| `DELETE` | `/api/v1/tenants/:tenantId/roles/:role/scopes` | `tenants:admin` |

The two catalog `GET`s require authentication but no scope. "Public
information" here means non-secret, not anonymous: serving it unauthenticated
publishes the platform's full capability taxonomy and adds pre-auth surface
that now sits behind the global per-tenant rate limiter rather than
unlimited, though a scope-gated endpoint would still narrow it further.

Writes require `tenants:admin` rather than `users:manage`. `admin` holds
`users:manage`, so guarding with it would let an admin grant themselves any
scope.

A caller may not grant a scope it does not itself hold. This is a no-op while
the route requires `tenants:admin` — which expands to everything — but it is
the invariant that keeps the endpoint safe if role management is ever
delegated to a lesser principal.

Two things about how it is applied:

- It runs on the **resulting** scopes, inside the write transaction, so it
  covers `DELETE` as well as `PATCH`. The platform default can be wider than
  the override it replaces, so checking only the submitted body would leave
  reset as a way around the check: a principal that cannot raise a role to the
  default could simply reset it there instead.
- `platform-admin` is exempt. `ScopeGuard` admits it on the role claim alone,
  so its token legitimately carries no tenant scopes, and applying the check
  would reject every non-empty write from a principal the guards already trust
  above the tenant.

### Absent row vs. empty array

This is the easiest thing to get wrong. In the global `role_scope` table,
"no rows for a role" means the role has no scopes — that is how `readonly` is
represented. In `tenant_role_scope` the semantics are deliberately different:

| State | Meaning |
|-------|---------|
| No row for `(tenant_id, role)` | Inherit the platform default |
| Row with `scopes = '{}'` | The role has been deliberately stripped to no scopes |

`readonly` legitimately has zero scopes, so an empty array cannot double as
"reset". `PATCH` always writes a row; `DELETE` removes it. That is why reset is
a separate verb rather than `PATCH` with `scopes: []`.

`GET /tenants/:tenantId/roles` reports `source: "default" | "override"` per
role so a client can show what has been customised.

### Hierarchy validation

`owner > admin > member > readonly`. Every role must be a subset of the one
above it. Two things about how this is checked:

- It runs on **expanded** scopes. `owner` holds only `tenants:admin`, which
  `ScopeAuthorizationService.expandEffectiveScopes` turns into every scope, so
  a raw set comparison reports the seeded defaults as invalid.
- It runs across the **whole mapping**, not just the edited role. Narrowing
  `admin` alone would otherwise leave `member` holding scopes its parent lacks.

Violations are rejected with `400` naming the offending role and scopes. They
are not cascade-pruned: one call quietly revoking privileges from roles the
caller never named is a surprising side effect, and the audit entry would not
reflect what the caller asked for. A client that wants the cascade can read the
400 and issue the second call explicitly.

### Narrowing forces a logout

Removing a scope from a role deletes every OIDC session, grant, and token
belonging to the tenant's active users in that role.

This is not defensive over-reach. The `scope` claim comes from the
oidc-provider Grant persisted at login, and oidc-provider does not re-save the
Grant when a refresh token rotates (see `libs/oidc/src/oidc-config.service.ts`).
A user's scopes are therefore frozen for the entire refresh chain — days, in
practice — so without revocation an admin who "removed" a permission would find
it still live long after the fact.

Widening needs no action and applies at the next login.

The write, the revocation, and the audit entry share one transaction, which
begins by taking `pg_advisory_xact_lock` on the tenant. The lock is what makes
this safe at `replicaCount: 3`: validation reads the whole mapping, decides,
then writes, so two concurrent writes to different roles could otherwise each
pass against a stale snapshot and commit a combined state that violates the
hierarchy. Row locks cannot close it, because "inherit the default" is the
*absence* of a row and `FOR UPDATE` has nothing to lock.

The advisory lock serializes writers only — nothing on the login path takes
it — so a login that read the old, wider mapping can save its grant after the
in-transaction delete has already passed over it. The write therefore sweeps a
second time after commit, once the new mapping is visible everywhere, and
audits anything that sweep catches as a `revoke`.

That shrinks the window rather than closing it: a login that read the old
mapping before commit can still save after the sweep. Closing it fully means
holding a shared lock across the grant write, which is not reachable today —
oidc-provider saves grants through its own adapter connection, not an
`EntityManager` the write transaction could enlist, so a shared lock taken on
our connection would not cover the insert that matters.

### Not cached

Override resolution hits the database on each login, and should stay that way.
There is no cross-replica invalidation bus, so a TTL cache would leave other
replicas handing out revoked scopes until it expired. If profiling ever demands
one, it needs explicit invalidation (`LISTEN`/`NOTIFY`), not a bare TTL.

### Auditing

The controller carries `@SkipAutoAudit()` and the service writes its own entry
inside the write transaction. This is not an opt-out:
`AuditAutoInterceptor.resolveResourceId` reads `params.id` only, so it silently
drops routes keyed on `:role`. Writing directly also captures the
revoked-session count, which the interceptor cannot see.

Two details worth preserving:

- `PATCH` records `AuditAction.UPDATE` and `DELETE` records
  `AuditAction.DELETE`, even though both run through the same write path.
  Flattening them would leave consumers unable to distinguish an override
  replacement from its removal.
- The actor type follows `AuthContext.tokenType`, so a `client_credentials`
  caller is recorded as `AuditActorType.CLIENT` rather than a user.
- A write that changes nothing writes no entry, so the table stays a change
  log. "Changes nothing" compares the source as well as the scope list: pinning
  a role to scopes identical to the current default still flips it from inherit
  to override, which is a real change and is recorded.

`audit_log.resource_id` is `UUID NOT NULL` and a role name is not a UUID, so
the entry identifies the tenant and carries `role` in `metadata`.

### Client credentials are unaffected

Machine tokens take their scopes from `oauth_client.scopes` at registration.
Tenant role overrides do not touch them.

## TenantGuard

`TenantGuard` enforces tenant isolation after `JwtGuard` and `ScopeGuard`:

1. If the route has no `:tenantId` param (or it is blank), the guard is a **no-op** (safe on admin / mixed stacks).
2. `platform-admin` bypasses the check and may access any `:tenantId`.
3. Otherwise the JWT `tenant_id` claim must equal the route `:tenantId`.
4. On success, the resolved id is stamped on `request.tenantId` for downstream handlers (distinct from `request.auth.tenantId`, which is the JWT claim).

Missing `request.auth` (JwtGuard not run) → **401** `AUTHENTICATION_REQUIRED`.
Mismatch / missing `tenant_id` claim → **403** `{ error: { code: "TENANT_ACCESS_DENIED", required_tenant_id, token_tenant_id } }`.

**v1 is claim-match only for `:tenantId` route params.** Body/`/:id` routes
use the shared `assertTenantAccess` helper (same claim-match + platform-admin
bypass). Live `TenantUser` membership lookup is used by
`POST /api/v1/auth/switch-tenant` (and `GET /api/v1/auth/tenants`) rather than
by TenantGuard. Client-credentials tokens already carry a fixed `tenant_id`
from `oauth_client` and cannot switch.

## Tenant switching

Users who belong to more than one tenant get a token scoped to their **oldest
active membership** at login. To change context, the SPA calls
`POST /api/v1/auth/switch-tenant` with a valid user Bearer token. The API:

1. Rejects machine (`client_credentials`) tokens with 403.
2. Requires an active `tenant_user` row for the same Keycloak subject in the target tenant, unless
   the caller is an active platform operator with an active browser session.
3. Requires the target tenant itself to be `active`; a suspended or deactivated target is refused with the same `TENANT_NOT_ACTIVE` error the tenant status guard returns.
4. Issues a new access token and refresh token scoped to the target. For a platform operator, the
   original identity and platform role remain intact even without a target membership. The selected
   tenant is bound to the browser session so a subsequent log-viewer sign-in uses that tenant.
5. Revokes the previous grant so both tokens cannot be used at once (the old JWT may still verify until `exp`, at most 5 minutes).

`GET /api/v1/auth/tenants` lists the caller's active memberships for the UI selector, including each tenant's lifecycle `status`; memberships in soft-deleted tenants are omitted. `GET /api/v1/tenants` is not membership-filtered.

Platform operator user tokens include `logs:read` when it is allowed by the server, including when
their tenant role lacks that scope. The log gateway still authorizes only the token's selected tenant
and includes its eligible connectors; the platform role does not bypass this boundary.
Switched platform refresh tokens require their original, unexpired tenant selection and fail rather
than reverting to the home tenant if it is lost. After platform access is revoked, an unexpired
access token can still switch its browser session to an active membership; other sessions are not
rebound.

### Controller auth inventory

| Surface | Controller | Guards | Scope / notes |
|---------|------------|--------|---------------|
| Platform admin | `admin-operations`, `admin-sessions` | Jwt + Scope (+ `@RequireRoles(platform-admin)`) | Role, not scope |
| Tenant CRUD | `tenant` | Jwt + Scope | `tenants:admin` on mutating routes; list filtered by claim |
| Tenant users | `tenant-user` | Jwt + Scope + Tenant + membership | `users:manage` |
| Role/scope catalog | `role`, `scope` | Jwt | Authenticated read |
| Tenant role overrides | `tenant-role-scope` | Jwt + Scope + Tenant | `tenants:admin` on writes |
| Audit logs | `audit-log` | Jwt + Scope + Tenant | `audit:read` |
| Connections | `connection` | Jwt + Scope + Tenant (`:tenantId` lists) | `connections:manage`; body create → `assertTenantAccess` (403); load-by-id → `assertResourceTenantOrNotFound` (404) in the service |
| OAuth clients | `oauth-client` | Jwt + Scope + Tenant | `clients:manage`; nested at `tenants/:tenantId/clients` so TenantGuard enforces the path |
| Connector credentials | `connector-credential` | Jwt + Scope + Tenant | `tenants:admin`; same create/load pattern in the service |
| Credential definitions | `credential-definition` | Jwt + Scope + Tenant | `tenants:admin`; format/connector lists are tenant-scoped in SQL (platform-admin sees all) |
| Health / hello / OIDC | `health`, `app`, `oidc-interaction` | none | Intentionally public |

Integration coverage for the guard stack uses ephemeral
`/api/v1/integration/tenant-check/:tenantId` routes. Product-controller 401
smoke lives in `test/product-controller-auth.e2e-spec.ts`.

### Agent log identifier binding

Each connector type defines where its agent log identifier comes from and its
format, through its `AbstractConnector`; shared code only requires the identifier
to be Loki-safe (`[a-z0-9-]`, 1-100 characters). For a Traction connector,
`TractionConnector` reads the `wallet_id` claim (a canonical lowercase
UUID) from the token the agent issues during the connectivity check, and the
service stores it as `agentLogId` inside `connector_credential.credentials_encrypted`. It is
system-populated: a caller-supplied value is never persisted, and it is not
returned by the API. Uniqueness is enforced by `agent_log_id_hash`, an HMAC of
the connector type and identifier, under a partial unique index over active
rows, so one sub-wallet binds to one active connector and there is no
plaintext lookup from an identifier to a tenant. Deleting or deactivating a
connector releases the binding, and re-saving the same sub-wallet is
idempotent. A losing bind returns `409`.

The HMAC is keyed with encryption key **version 1**, so lazy key rotation never
changes a stored hash; do not remove version 1 from
`CONNECTOR_ENCRYPTION_KEYS_PATH`. Connectors created before this change have no
identifier until their next credential or endpoint update.
`a-<connector_type>-<agent_log_id>` is the agent's Loki partition key
(`buildAgentPartitionKey`); it and the uniqueness hash are both derived from
the same `(connectorType, agentLogId)` pair.

### Guard rollout gaps (remaining)

`TenantGuard` only reads **`params.tenantId`**. Body and resource-`:id` routes
are covered by `assertTenantAccess` today; nesting under
`/tenants/:tenantId/...` (as OpenAPI documents) is still a follow-up:

| Shape | Examples today | TenantGuard behavior | Status |
|-------|----------------|----------------------|--------|
| Path `:tenantId` | `tenants/:tenantId/audit-logs`, `tenants/:tenantId/clients` | Enforced | Wired |
| Tenant UUID as `:id` | `GET/PUT/DELETE /tenants/:id` | **No-op** (param name is `id`) | `assertTenantAccess` in `TenantController` |
| Body-only `tenantId` | create connection / credential-definition / etc. | **No-op** | `assertTenantAccess` in the service on create (403); nesting still open |
| Resource `:id` | `GET /connections/:id` | **No-op** | `assertResourceTenantOrNotFound` in the service after load (404, no cross-tenant oracle) |
| Admin / no tenant | `/admin/operations/stats` | No-op (correct) | Wired |

Do **not** treat every `:id` as a tenant id — most are resource primary keys.

## JWT audience

App-issued access tokens carry a stable API `aud`, not the OIDC issuer URL:

- Default `JWT_AUDIENCE` / RFC 8707 default resource: `https://digital-trust-common-service`
- `JwtGuard` accepts **only** that audience
- Clients omit `resource` at `/oidc/token` for API tokens
- Downstream gateways (such as the Loki gateway) request `resource=<absolute URI>` and must be listed in `JWT_ADDITIONAL_AUDIENCES` (e.g. `https://loki-gateway`). Those JWTs are rejected by `JwtGuard` by design.
- A token carries exactly one audience. `JwtGuard` rejects a token whose `aud` holds more than one value, so a token cannot be made to satisfy both this API and a downstream gateway.
- `LOG_GATEWAY_AUDIENCE` names the audience the internal log-access endpoint accepts. It must also appear in `JWT_ADDITIONAL_AUDIENCES`; when unset or not listed, every request is denied. `LOG_ACCESS_INTERNAL_PORT`, `LOG_ACCESS_INTERNAL_TLS_CERT_PATH` and `LOG_ACCESS_INTERNAL_TLS_KEY_PATH` enable the separate TLS listener for that endpoint (off when the port is unset). Helm: `logAccess.*`, with certificate rotation requiring a pod restart.

`JWT_AUDIENCE` and extra resources must be absolute URIs without fragments (RFC 8707 / oidc-provider). Override via `.env` if needed; Helm `config.JWT_AUDIENCE` defaults to the same URI in every environment and `config.JWT_ADDITIONAL_AUDIENCES` defaults to empty.
