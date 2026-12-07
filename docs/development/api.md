# API

API client lifecycle, rate limits, errors, CORS and health endpoints.

Back to the [developer guide](../DEVELOPER.md).

## Connector names

Connector create and update requests accept an optional `name` of 1–255
characters. Existing connectors remain unnamed (`name: null`), and new connectors
may omit the name. On update, omitting `name` preserves it; sending `name: null`
clears it. Connector responses include the name or null. A name-only update does
not contact the connector agent.
The connector creation drawer and tenant onboarding form accept an optional name.
The connectors page displays it in the list, details, and delete confirmation.
Its edit drawer can rename or clear it; name-only edits do not run a connectivity
test.

## API client management

The UI's **API integrations** sidebar entry manages the signed-in user's active
tenant and requires `clients:manage` (also implied by `tenants:admin`). The drawer
creates confidential clients with generated IDs and secrets, selected scopes and
grant types, and optional redirect URIs. Authorization Code needs a redirect URI;
the deployment's grant-type and scope allowlists remain authoritative.

Client secrets appear only immediately after creation or rotation. They are not
stored in the client-list query cache, browser storage, or normal edit views.
Closing the result discards it. Public PKCE clients have no secret and cannot
rotate one. Existing clients can be renamed and have scopes, grants and redirect
URIs edited; unchanged fields are omitted from PATCH.

Disabling uses `DELETE /api/v1/tenants/{tenantId}/clients/{clientId}` and blocks
new token grants. Existing access tokens remain valid until expiry. Reactivation
uses `POST /api/v1/tenants/{tenantId}/clients/{clientId}/reactivate` and reuses the
existing credentials. Rotate a confidential client's secret if the old value is
compromised; rotation invalidates the old secret immediately. There is no separate
secret-only revocation endpoint: disable the client to block secret-based grants.

## Per-tenant rate limiting

Two guards share one Postgres-backed store (`rate_limit_hits`, migration
`000024_create-rate-limit-hits-table`), counted with a **sliding window** (`COUNT` of hits in the
last `RATE_LIMIT_WINDOW_MS`), not the package's default fixed-window in-memory store —
`RateLimitStorageService` implements `ThrottlerStorage` against Postgres so limits are enforced
consistently across replicas.

- **`RateLimitGuard`** (global `APP_GUARD`, extends `@nestjs/throttler`'s `ThrottlerGuard`) throttles
  every request by the caller's IP, at the flat `RATE_LIMIT_GLOBAL_PER_MINUTE` rate. It runs before
  per-controller auth guards, so `request.auth`/`request.tenantId` are not available yet — keying on
  IP instead of a route's `:tenantId` param avoids letting an unauthenticated caller who merely knows
  a (non-secret) tenant UUID burn that tenant's quota. This is pre-auth flood protection only; it does
  not vary by tenant tier, and its default is deliberately set above
  `RATE_LIMIT_PREMIUM_PER_MINUTE` so it never becomes the binding ceiling for a legitimate premium
  tenant — it exists to absorb floods, not to cap real traffic.
- **`TenantTierRateLimitGuard`** (applied per-controller, after `TenantGuard`, on every controller
  scoped to `tenants/:tenantId/...`) enforces the tenant's own standard/premium quota, keyed on
  `request.tenantId` — the JWT-verified tenant id `TenantGuard` stamps only after confirming it
  against the caller's own `tenant_id` claim. Because it runs after authentication, it cannot be
  exhausted by an unauthenticated caller, and 401s from earlier guards never count against it.

Limit tier is resolved per request from `Tenant.config.rate_limits.tier` (`'standard'` | `'premium'`,
defaulting to `'standard'` for anything missing or unrecognized — a lookup failure fails open to the
lower tier rather than the request). This is the same reserved `rate_limits` config key
`TenantService.updateConfig` already protects from `PATCH /tenants/{tenantId}/config` — it stays
read-only there and currently has no endpoint that writes it. `RateLimitGuard`'s `429` responses and
`Retry-After` / `X-RateLimit-*` headers are handled entirely by the base `ThrottlerGuard`;
`TenantTierRateLimitGuard` is a plain `CanActivate` (not a `ThrottlerGuard` subclass, since it isn't
registered with `ThrottlerModule`'s automatic throttlers array) that manually sets `Retry-After` and
throws `ThrottlerException` on block.

**Environment variables** (see `.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `RATE_LIMIT_ENABLED` | `true` | Master switch for both guards. Set `false` to disable (the integration/e2e test setup does this by default). |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Sliding window length, in milliseconds. |
| `RATE_LIMIT_GLOBAL_PER_MINUTE` | `2000` | Flat rate `RateLimitGuard` applies to every caller, regardless of tenant tier. Kept above `RATE_LIMIT_PREMIUM_PER_MINUTE` on purpose — see above. |
| `RATE_LIMIT_STANDARD_PER_MINUTE` | `100` | Request limit for the `standard` tier, enforced by `TenantTierRateLimitGuard` only. |
| `RATE_LIMIT_PREMIUM_PER_MINUTE` | `1000` | Request limit for the `premium` tier, enforced by `TenantTierRateLimitGuard` only. |
| `RATE_LIMIT_PRUNE_CRON` | `0 * * * *` | Cron schedule for the pg-boss pruning worker. |
| `RATE_LIMIT_HIT_RETENTION_MINUTES` | `5` | How long a hit row is kept before pruning. Must stay comfortably above `RATE_LIMIT_WINDOW_MS`, or the sliding window loses hits it still needs to count. |
| `CORS_ALLOWED_ORIGINS` | `*` | Comma-separated list of exact allowed origins (scheme + host + port, no path), or `*` to allow any origin. Refused at startup when `NODE_ENV=production` — with `credentials: false` this is not the usual reflect-any-origin-with-credentials hole, but a wildcard reaching a deployed environment is far more likely a forgotten override than intent. |

A pg-boss worker (`rate-limit-prune.worker.ts`, queue `rate-limit.prune`) runs on the
`RATE_LIMIT_PRUNE_CRON` schedule and deletes hit rows older than `RATE_LIMIT_HIT_RETENTION_MINUTES`,
gated by `PG_BOSS_WORKERS_ENABLED` like the other maintenance workers.

**Admin endpoints** (platform-admin role required, subject only to the global `RateLimitGuard`, not
`TenantTierRateLimitGuard`):

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/admin/rate-limits/{tenantId}` | Resolved tier, limit, and per-route hit counts for the tenant within the current window. |
| `POST /api/v1/admin/rate-limits/{tenantId}/reset` | Deletes every recorded hit for the tenant, clearing it back to zero across every route. |


`RateLimitGuard` always keys on the caller's IP, never on route params, so these two admin routes
are throttled at the flat global rate against the calling admin — the same as every other route —
not against the target tenant's own quota/tier.

> **Note:** Per-endpoint `@Throttle()` overrides are not yet used anywhere (no controller currently
> needs a tighter limit than its tier default). This section will be extended if one is added.

## Error handling

`GlobalExceptionFilter` (`APP_FILTER`, `apps/.../common/filters/global-exception.filter.ts`) catches
every exception and normalizes the response into the `ErrorResponse` envelope documented in
`docs/openapi.yaml`:

```json
{ "error": { "code": "RESOURCE_NOT_FOUND", "message": "Tenant not found", "request_id": "..." } }
```

- `code`/`message`/extra fields are taken as-is from exceptions that already build this shape (e.g.
  `AuthenticationRequiredException`, `InsufficientScopeException`, `TenantAccessDeniedException`).
  Everything else falls back to a generic code derived from the HTTP status (`RESOURCE_NOT_FOUND` for
  404, `DUPLICATE_RESOURCE` for 409, `BAD_REQUEST` for 400, etc.) — no service call site needs to
  change to get an envelope.
- `request_id` is the same correlation id as the `X-Request-Id` response header
  (`RequestContextService.getRequestId()`).
- A 5xx response always carries a generic message; the original exception's message/stack never
  reaches the client, only the logs.
- Outside production (`NODE_ENV !== 'production'`), the stack trace is appended as a `details` entry
  for local debugging. Omitted entirely in production.
- Logged at `warn` for 4xx and `error` for 5xx; `request_id`/`tenant_id` are attached automatically by
  the pino mixin, not by the filter itself.
- DTO validation failures (`ValidationPipe`) go through `buildValidationExceptionFactory()`
  (`apps/.../common/filters/validation-exception-factory.ts`), which builds the `VALIDATION_FAILED`
  envelope directly with one `details` entry per failed constraint (`field`, `message`).

## CORS

`configureApp()` (`app.config.ts`) calls `app.enableCors()` with options built by
`buildCorsOptions()` (`common/cors-options.ts`). The bundled UI is same-origin behind Caddy/the
OpenShift route (see `APP_PUBLIC_URL`) and does not need this — it exists for other cross-origin API
callers.

- `allowedHeaders` is fixed: `Authorization`, `Content-Type`, `X-Request-Id`,
  `Idempotency-Key`, `Prefer` (for operation status and batch-item long-polling).
- `exposedHeaders` is fixed: `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `X-Request-Id` — the
  latter two are set by `RateLimitGuard` (global, IP-keyed flood protection; see
  [Per-tenant rate limiting](#per-tenant-rate-limiting)) on every response via the base
  `@nestjs/throttler` `ThrottlerGuard`. `TenantTierRateLimitGuard` does not set them.
- `credentials` is always `false` — auth is Bearer-token only, never a cross-origin cookie.

## Useful Development Endpoints

- Liveness check: `GET http://localhost:3000/health/live`
- Readiness check: `GET http://localhost:3000/health/ready`
- Dependency diagnostics: `GET http://localhost:3000/health/status`
- API Documentation: Check `docs/openapi.yaml`

`/health/ready` is the Kubernetes routing contract: it checks graceful shutdown state and database connectivity only. It does not check pg-boss, the in-process OIDC provider, Traction, or migration state. pg-boss and OIDC provider state are visible on `/health/status` so operators can alert on them without removing every pod from service for a shared or non-routing dependency. Migration state is not rechecked at runtime because the Helm chart runs migrations as a hook before application pods start.
