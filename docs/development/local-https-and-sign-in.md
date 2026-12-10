# Local HTTPS and sign-in

Configure the local Caddy and Keycloak HTTPS front door and use the real OIDC sign-in flow.

Back to the [developer guide](../DEVELOPER.md).

The application supports upstream OIDC federation with Keycloak using the `openid-client` library. This library **strictly enforces HTTPS** connections for all OIDC discovery and token endpoints.

For local development, this repo uses **Caddy** with locally trusted TLS as a
same-origin front door that mirrors the production topology (SPA + `/oidc` +
`/api` on one origin):

- `https://app.localhost` -> the whole app: `/api/*`, `/oidc/*` and `/health/*`
  go to the local API on port `3000`; everything else goes to the Vite dev
  server on port `5173` (see [Serving the UI through Caddy](#serving-the-ui-through-caddy))
- `https://keycloak.localhost` -> Keycloak in Docker on port `8080`

## Start the local HTTPS stack

Keycloak, Caddy and the API are all unprofiled, because the API performs
upstream OIDC discovery in `onModuleInit` and cannot start without them. So a
bare `up` brings up the whole backend; name services explicitly when you want
only the infrastructure:

```bash
# infra only — API and UI run on the host (default workflow)
docker compose up -d db caddy keycloak

# or everything containerized, including the app on :3000 and the UI on :5173
docker compose --profile ui up
```

The containerized API is handed the public trust bundle automatically —
`caddy-ca` publishes Caddy's root CA, plus Mailpit's certificate when the `mail`
profile is enabled, on a dedicated volume — so it needs no certificate export. The export below is for host-mode
Node and for your browser.

## Export and trust the Caddy local CA

Caddy issues its own local development certificates. Export its root CA certificate from the running container:

```bash
docker compose cp \
  caddy:/data/caddy/pki/authorities/local/root.crt \
  ./caddy/root.crt
```

Install that certificate into your system trust store so browsers and other local tooling trust `*.localhost` served by Caddy:

```bash
# Linux
sudo cp ./caddy/root.crt /usr/local/share/ca-certificates/caddy-local.crt
sudo update-ca-certificates

# macOS
sudo security add-trusted-cert -d -r trustRoot \
  -k /Library/Keychains/System.keychain ./caddy/root.crt
```

```powershell
# Windows (admin PowerShell)
Import-Certificate -FilePath .\caddy\root.crt -CertStoreLocation Cert:\LocalMachine\Root

# or, without admin — browsers trust the per-user store too
Import-Certificate -FilePath .\caddy\root.crt -CertStoreLocation Cert:\CurrentUser\Root
```

Note: recreating the `caddy_data` volume (e.g. `docker compose down -v`) generates a new CA — re-export and re-trust the cert afterwards.

## Hosts entries (macOS and Windows)

Only needed when running **the API on the host**. Containers resolve these
names through aliases on the `caddy` service, and browsers resolve
`*.localhost` themselves — so the fully containerized workflow needs no hosts
entries at all. A host-run Node process is the exception: the OS resolver on
macOS and Windows does not handle `.localhost` subdomains, and Node fails with
`getaddrinfo ENOTFOUND keycloak.localhost` during upstream federation calls.
(Most Linux distros resolve `*.localhost` natively and can skip this.)

```bash
# macOS
echo "127.0.0.1 app.localhost keycloak.localhost grafana.localhost" | sudo tee -a /etc/hosts
```

```powershell
# Windows (admin PowerShell)
Add-Content C:\Windows\System32\drivers\etc\hosts "`n127.0.0.1 app.localhost", "127.0.0.1 keycloak.localhost", "127.0.0.1 grafana.localhost"
```

## Configure Node.js to trust the local CA

Node does not automatically use your OS trust store in every setup, so local OIDC calls should also trust the exported certificate explicitly.

For a host-run Node process, export this before starting the process. Node reads
`NODE_EXTRA_CA_CERTS` before the application loads `.env`:

```bash
export NODE_EXTRA_CA_CERTS="$PWD/caddy/root.crt"
```

This allows the host-run app to call `https://keycloak.localhost` successfully
during upstream federation flows. The containerized `app` needs none of this:
the `caddy-ca` service publishes the public trust bundle on its own volume and
compose points `NODE_EXTRA_CA_CERTS` at it. For host-run SMTP testing, use the
combined bundle described in [Local SMTP with Mailpit](configuration.md#local-smtp-with-mailpit).

## Configure Keycloak Endpoint

Update **`config/upstream-identity-federation.json`** to point at the local Keycloak issuer exposed by Caddy (realm and client as defined in the checked-in `keycloak/config/realm.json`):

```json
{
  "url": "https://keycloak.localhost/realms/digital-trust-common-service",
  "clientId": "dtsc-oidc-provider",
  "clientSecret": "my-secret"
}
```

## Configure Docker Compose

The local compose file already sets the Keycloak hostname correctly:

```yaml
environment:
  KC_HOSTNAME: 'https://keycloak.localhost'
```

The checked-in **`keycloak/config/realm.json`** already uses the local front-door hostname for redirect URIs:

```json
{
  "clientId": "dtsc-oidc-provider",
  "redirectUris": ["https://app.localhost/*"],
  "webOrigins": ["https://app.localhost"]
}
```

## Configure the app's public URL

Set the **`APP_PUBLIC_URL`** environment variable to the local Caddy front
door's origin. The OIDC provider is mounted at `${APP_PUBLIC_URL}/oidc`:

```env
APP_PUBLIC_URL=https://app.localhost
```

This URL is used by Keycloak clients to discover the OIDC provider configuration and validate tokens.

**Important**: The local CA certificate must be trusted both by your system and by Node via `NODE_EXTRA_CA_CERTS`, or OIDC discovery/token requests will fail with TLS errors.

## Serving the UI through Caddy

`https://app.localhost` serves the SPA and the API on one HTTPS origin — the
local twin of the production Caddy config and a prerequisite for the
interactive PKCE flow, which needs the SPA, `/oidc` and cookies on the
same origin.

Caddy proxies non-API paths to a Vite dev server on port `5173`. Run it either
way:

```bash
# Default workflow: on the host
cd apps/ui && npm run dev

# Or containerized (behind the `ui` profile) — convenience only: first start
# runs `npm ci`, and hot reload isn't guaranteed across bind mounts. For
# actual hot reload UI development, run the dev server on the host.
docker compose --profile ui up ui
```

Both publish port `5173`, so Caddy reaches the dev server at
`host.docker.internal:5173` in either case. Once the dev stack
(`docker compose up -d db caddy keycloak`) and a dev server are
running, open
`https://app.localhost` — HMR works through the proxy, and `/api`, `/oidc` and
`/health` hit the API without any CORS or cross-site cookie concerns.

## Signing in for real

The SPA ships in **mock** auth mode by default: a fake local session, with
`/api` answered from fixtures in the browser (MSW). To exercise the real
Authorization Code + PKCE flow and the real API, set in `apps/ui/.env`:

```env
VITE_AUTH_MODE=oidc
```

and reach the app at `https://app.localhost` — **not** `http://localhost:5173`.
`APP_PUBLIC_URL` is `https://app.localhost`, the OIDC provider is mounted at
its `/oidc` path, and every endpoint in the discovery document points there,
so the raw Vite origin would put authorize/token cross-origin and drop the
provider's session cookie.

Prerequisites, all covered above: Keycloak running with the realm imported,
`config/upstream-identity-federation.json` pointing at it, migrations applied,
and the seed loaded (it registers the SPA's OIDC client locally and in PR
previews; a hosted environment registers it with the bootstrap CLI instead —
see [Bootstrapping a hosted environment](hosted-environments.md#bootstrapping-a-hosted-environment)).
Sign in with one of the realm's `acme-corp` accounts (the password is the
username). The seed holds an unclaimed invitation for each, so the first
sign-in claims the matching `tenant_user` row and lands with that role:

| Username | Email | Role |
|----------|-------|------|
| `acme-owner` | `owner@acme-corp.example.test` | owner |
| `acme-admin` | `admin@acme-corp.example.test` | admin |
| `acme-member` | `member@acme-corp.example.test` | member |
| `multi-tenant` | `multi-tenant@example.test` | admin in `acme-corp`, owner in `test-org`, member in `suspended-co` |
| `admin` | `admin@example.com` | owner in `acme-corp` and platform admin |

`multi-tenant` is the odd one out: its rows are seeded already active, in
three tenants, so it exists to exercise the tenant switcher. It signs in to
`acme-corp` and can switch to `test-org` from the header; `suspended-co` is
listed but not switchable. Its Keycloak id is pinned in the realm file, since
the seed has to know the subject to create active rows for it.

A sign-in claims every unclaimed invitation at that email, in **every** tenant
— not just the one the SPA's OIDC client belongs to. So inviting a user who
already has a membership into a second tenant now takes effect on their next
sign-in, and the tenant appears in the switcher at the role it was invited at.
There is no seeded fixture for this; invite someone from a tenant's Users page
and sign in again to exercise it. Invitations into suspended, deactivated or
pending-approval tenants are claimed too, and the tenant is listed with its
status; switching in is still refused until the tenant is active. Three kinds
are passed over: invitations in soft-deleted tenants, invitations in a tenant
where the account already holds a membership row, and any second invitation in
a tenant that has already been claimed from — at most one per tenant, oldest
first.

The realm's `admin` account is the local platform admin: `.env.example` lists
it in `SEED_PLATFORM_OPERATOR_EMAILS` (described below), so the seed holds an
`acme-corp` owner invitation for it carrying the platform-operator flag. Drop
it from the list to see what an unlisted account gets: a `readonly` row the
login callback creates on the fly, which holds no API scopes. A Keycloak volume
created before these accounts existed keeps the realm it first imported; reset
it to pick them up:

```bash
docker compose rm -sf keycloak keycloak-db
docker volume rm $(docker volume ls -q --filter name=keycloak-db-data)
```

(avoid `docker compose down -v` here — it removes *every* project volume,
including your Postgres data and the Caddy CA.)

Likewise, a database seeded before these invitations existed still holds
active `dev-acme-corp-*` rows at these emails. The seed leaves them alone, and
a sign-in would then fail on the email uniqueness constraint, so clear them
and run `docker compose up seed` again:

```sql
DELETE FROM tenant_user WHERE external_user_id LIKE 'dev-acme-corp-%';
```

`SEED_GRAFANA_URL` (a public https URL) makes the seed also register
Grafana's `dtsc-grafana` client; PR environments set it to their Grafana route.

A PR environment signs in through the shared dev loginproxy, where none of the
realm accounts above exist, so a first sign-in would land in `acme-corp` as
`readonly`. `SEED_PLATFORM_OPERATOR_EMAILS` (comma- or newline-separated;
`pr-deploy.yml` fills it from the `PR_ENV_OPERATOR_EMAILS` repository variable)
makes the seed hold an `acme-corp` owner invitation carrying the
platform-operator flag for each listed email, so that account's first sign-in
lands as owner and platform admin. An account that already signed in as
`readonly` is promoted in place on the next seed run and keeps its name and
subject. The `acme-*` and `multi-tenant` accounts are skipped with a warning:
demo accounts keep their seeded roles. The list is additive and every seed run
puts owner and the flag back on a listed email, so to revoke: remove the email
from the list first, then clear the flag with
`PATCH /admin/users/:id/platform-operator`. Changing the tenant role on the
Users page leaves the flag, and so platform admin, in place.

The client the SPA uses:

| Property | Value | Why |
|----------|-------|-----|
| `client_id` | `dtsc-ui` | The SPA reads the id it presents from its runtime config (`oidcClientId` in `apps/ui/public/config.json`; `frontend.config.oidcClientId` in the chart), so one image works in any environment. |
| Kind | Public (PKCE, no secret) | A browser cannot keep a secret. Registered with `token_endpoint_auth_method=none`. |
| Grants | `authorization_code`, `refresh_token` | `refresh_token` is what keeps the session past the 5-minute access token. |
| Redirect URI | `<APP_PUBLIC_URL>/auth/callback` | `https://app.localhost/auth/callback` locally. The seed derives the origin from `APP_PUBLIC_URL` because the front door serves the SPA and `/oidc` on one origin, so the same seed registers the right URIs in a PR environment. |
| Post-logout URI | `<APP_PUBLIC_URL>/login` | Validated separately from the login redirect. |
| Scopes | `openid profile email tenant offline_access` | Identity scopes only, the set **every** role holds. The SPA never requests API scopes: the provider derives them from the user's role — see the caveat below. |
| Tenant | `acme-corp` locally (seed); the operator tenant in a hosted environment (bootstrap) | Interactive login is tenant-scoped through the client (see below). |

Two constraints worth knowing before changing any of that:

- **API scopes come from the role, not from the request.** The interaction
  handler *rejects* a sign-in that requests scopes the user's role lacks
  rather than trimming them, and `readonly` carries no API scopes at all — so
  the SPA requests identity scopes only, and adding e.g. `tenants:admin` to
  `oidcScopes` in the SPA's runtime config would lock out every user below
  that role. What puts API scopes on the token is the provider: as it signs a
  user's access-token JWT it stamps the effective scopes of the user's role
  (the tenant's override included) onto the `scope` claim — at login, on
  every refresh, and on a tenant switch. An owner's token carries
  `tenants:admin`, a `readonly` user signs in with none, and a role change
  reaches the token at the next refresh in both directions: the role is the
  upper limit, so a scope it no longer holds is dropped even though the Grant
  still carries it. Only the signed JWT carries the derived scopes; the token
  response's own `scope` parameter still lists what was requested.
- **The API-JWT decision is the provider's, not the SPA's.** A browser client
  cannot send an RFC 8707 `resource` on the token request — oidc-client-ts
  appends it to the authorize URL only, and that is not where oidc-provider
  reads it. What makes the access token an API-audience JWT is
  `features.resourceIndicators.useGrantedResource` in the provider config.
  Without it, any grant carrying `openid` gets an access token scoped to the
  *userinfo* endpoint instead, and — because that token has no `aud` —
  oidc-provider also withholds the identity claims from the id_token. Both
  failures are silent: sign-in appears to work, then every API call 401s and
  the profile has only `sub`.

Non-dev environments register their own `dtsc-ui` client. The tenant-facing
`POST /api/v1/clients` API deliberately creates confidential clients only, so
provisioning a public one is a platform/deployment step today.
