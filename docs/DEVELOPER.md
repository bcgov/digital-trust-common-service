# Developer Guide - Digital Credential Common Service

This guide covers local development setup, running the application, and managing database migrations.

## Prerequisites

- **Node.js**: v24 (pinned in `.mise.toml`; matches the `node:24-alpine` image)
- **npm**: Latest stable version
- **Docker** and **Docker Compose**: For database and containerized development
- **PostgreSQL**: v18.4 (or use Docker)

### Toolchain with mise (recommended)

[mise](https://mise.jdx.dev) reads `.mise.toml` and gives everyone — and CI — the same tool versions:

```bash
brew install mise                     # or see the mise install docs
echo 'eval "$(mise activate zsh)"' >> ~/.zshrc && exec zsh
mise install                          # installs everything pinned in .mise.toml
mise current                          # shows the resolved versions
```

| Tool       | Pinned | Used for                                                          |
| ---------- | ------ | ----------------------------------------------------------------- |
| node       | 24     | the application; matches `engines` and the `node:24-alpine` image |
| helm       | 3.16.2 | chart lint, template, and unit tests                              |
| helm-docs  | 1.14.2 | regenerating the chart README (CI fails if it is stale)           |
| actionlint | 1.7.12 | linting `.github/workflows/*.yml`                                 |
| yamllint   | latest | `--strict` checks on chart values and `Chart.yaml`                |

These versions mirror `.github/workflows/ci-checks.yml`. When you bump one, bump both.

mise itself is optional — CI installs each tool directly rather than through mise — but the Node
version is not: `.npmrc` sets `engine-strict=true`, so `npm ci` **fails** rather than warns on a
Node outside the `engines` range. Without shell activation, prefix commands with `mise exec --`.

## Environment Setup

### 1. Clone and Install Dependencies

```bash
# Install project dependencies
npm ci
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env` and update values as needed:

```bash
cp .env.example .env
```

No edits are needed for either workflow: the values that differ between them
(`DB_HOST`, `NODE_EXTRA_CA_CERTS`) are set inline in `docker-compose.yml`.

**Key environment variables:**

```env
PORT=3000                          # Application port
NODE_ENV=development               # Environment (development/production)

# Database Configuration
DB_HOST=localhost                  # Database host (compose overrides to `db`)
DB_PORT=5432                       # PostgreSQL default port
DB_USERNAME=postgres               # Database user
DB_PASSWORD=postgres               # Database password
DB_NAME=dc_common_service          # Database name
DB_LOGGING=false                   # SQL logging: true, false, all, or a comma-separated
                                   # list of TypeORM levels (query, schema, error, warn,
                                   # info, log, migration). "true" logs every statement.

# Database SSL (optional)
DB_SSL=false                       # Enable SSL connection
# DB_SSL_REJECT_UNAUTHORIZED=true
# DB_SSL_CA=/etc/postgres/certs/ca.crt

# Encryption Configuration
CONNECTOR_ENCRYPTION_KEYS_PATH='./config/encryption-keys.json'  # Path to encryption keys
```

For local invitation testing, set `MAIL_DRIVER=log` and `NODE_ENV=development`
in `.env`. The email worker logs the tenant name and public sign-in link,
without logging the recipient or sending mail. Use this only with a development
queue: log mode acknowledges pending email jobs. Leave `MAIL_DRIVER` blank to
keep email jobs queued.

For real delivery, set `MAIL_DRIVER=smtp`, `SMTP_HOST`, and `SMTP_FROM` (a
sender authorized by the relay). `SMTP_PORT` defaults to `587` and the transport
requires STARTTLS by default. For implicit TLS, set `SMTP_SECURE=true` and the
relay's implicit TLS port (typically `465`). Set both `SMTP_USER` and
`SMTP_PASSWORD` if the relay requires authentication. For Helm, set the plain
values under `config` and inject relay credentials from a pre-provisioned Secret
using `extraEnvFrom` so both the API and worker receive the settings.

With chart NetworkPolicies enabled, SMTP also requires explicitly opting in to
relay egress. Set `networkPolicy.smtp.enabled: true` and provide destination
peers under `networkPolicy.smtp.to`. For example, replace this documentation
address with the relay's actual IP range:

```yaml
networkPolicy:
  smtp:
    enabled: true
    to:
      - ipBlock:
          cidr: 192.0.2.10/32
```

The policy selects both API and worker pods and permits only TCP on
`config.SMTP_PORT`. Destinations are mandatory when enabled; Kubernetes
`namespaceSelector` and `podSelector` peers are also supported for in-cluster
relays. Standard NetworkPolicies cannot restrict destinations by DNS hostname,
so use the relay's IP ranges or pod selectors. SMTP egress is disabled by
default in every overlay. Leave it disabled for API-based email providers;
GC Notify support and its API egress will be configured separately when added.

Before enabling SMTP, use a development queue with no outstanding real
invitations. Invite one test mailbox that you control, confirm receipt, and
check that the link opens sign-in. Enabling SMTP can also send existing pending
invitations from that queue.

**Local SMTP with Mailpit**

Mailpit captures email without forwarding it. Generate a local certificate
before starting the optional `mail` profile:

```bash
mkdir -p .mailpit
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 365 \
  -subj '/CN=mailpit' -addext 'subjectAltName=DNS:mailpit,DNS:localhost' \
  -keyout .mailpit/mailpit.key -out caddy/mailpit.crt
docker compose --profile mail up -d mailpit
```

Set these values in `.env` for a Compose-run app. Leave `SMTP_USER` and
`SMTP_PASSWORD` blank:

```env
MAIL_DRIVER=smtp
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_SECURE=false
SMTP_FROM=sender@example.test
```

Run `docker compose up -d --force-recreate caddy-ca` to republish the local
trust bundle, then `docker compose --profile mail up -d --force-recreate app`
so Node picks it up. For a host-run app, use `SMTP_HOST=localhost` instead. Once
you have [exported Caddy's root certificate](#export-and-trust-the-caddy-local-ca), combine the public
certificates and set the bundle before starting Node:

```bash
cat caddy/root.crt caddy/mailpit.crt > .mailpit/ca-bundle.crt
export NODE_EXTRA_CA_CERTS="$PWD/.mailpit/ca-bundle.crt"
```

Invite a test address, then inspect the captured invitation at
<http://127.0.0.1:8025>. Both published Mailpit ports are loopback-only, and
SMTP requires STARTTLS with certificate verification enabled. Leave
`MAIL_DRIVER` blank when not testing delivery.

### 3. Encryption Keys Configuration

The application uses AES-256-GCM encryption to protect sensitive data. Encryption keys are managed via the `CONNECTOR_ENCRYPTION_KEYS_PATH` environment variable, which points to a JSON configuration file.

**Encryption keys file format** (`config/encryption-keys.json`):

```json
{
  "currentVersion": 1,
  "keys": {
    "1": "1111111111111111111111111111111111111111111111111111111111111111"
  }
}
```

- **currentVersion**: The active key version used for new encryptions
- **keys**: A map of version numbers to hex-encoded 256-bit (64-character) keys

**Key rotation workflow:**

1. Generate a new encryption key (64 hex characters = 32 bytes)
2. Add it to the `keys` map with a new version number
3. Update `currentVersion` to the new version number
4. The application will automatically use the new key for new encryptions
5. Existing data encrypted with old keys can still be decrypted for key rotation purposes

**Development vs. Production:**

- **Development**: Use the provided `config/encryption-keys.json` with default test keys
- **Production**: Generate strong random keys and store securely (e.g., in a secrets manager)

### 4. OIDC Signing Keys Configuration

The OIDC provider signs its tokens with an RS256 key from
`config/oidc-keys.json`. This file contains private key material, so it is
gitignored and must be generated once after cloning the repository.

For a Docker-only setup, generate the file through the Compose app image. The
app service mounts `config/` read-only, so generate into the repository root
and then move the file into place on the host:

```bash
docker compose run --build --rm --no-deps app node scripts/generate-oidc-keys.mjs oidc-keys.json
mv oidc-keys.json config/oidc-keys.json
```

On Windows PowerShell, use `Move-Item` for the second command:

```powershell
Move-Item .\oidc-keys.json .\config\oidc-keys.json
```

If Node 24 is installed locally, generate directly into `config/` instead:

```bash
node scripts/generate-oidc-keys.mjs config/oidc-keys.json
```

Never commit this file. See [OIDC-KEY-ROTATION.md](OIDC-KEY-ROTATION.md) for
production provisioning and rotation.

### 5. Upstream OIDC Federation Configuration

The application supports upstream OIDC federation with Keycloak using the `openid-client` library. This library **strictly enforces HTTPS** connections for all OIDC discovery and token endpoints.

For local development, this repo uses **Caddy** with locally trusted TLS as a
same-origin front door that mirrors the production topology (SPA + `/oidc` +
`/api` on one origin):

- `https://app.localhost` -> the whole app: `/api/*`, `/oidc/*` and `/health/*`
  go to the local API on port `3000`; everything else goes to the Vite dev
  server on port `5173` (see [Serving the UI through Caddy](#serving-the-ui-through-caddy))
- `https://keycloak.localhost` -> Keycloak in Docker on port `8080`

#### Start the local HTTPS stack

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

The containerized API is handed Caddy's root certificate automatically — the
`caddy-ca` service copies it onto a dedicated volume once Caddy has generated
it — so it needs no certificate export. The export below is for host-mode Node
and for your browser.

#### Export and trust the Caddy local CA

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

#### Hosts entries (macOS and Windows)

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

#### Configure Node.js to trust the local CA

Node does not automatically use your OS trust store in every setup, so local OIDC calls should also trust the exported certificate explicitly.

For a host-run Node process, export this before starting the process. Node reads
`NODE_EXTRA_CA_CERTS` before the application loads `.env`:

```bash
export NODE_EXTRA_CA_CERTS="$PWD/caddy/root.crt"
```

This allows the host-run app to call `https://keycloak.localhost` successfully
during upstream federation flows. The containerized `app` needs none of this:
the `caddy-ca` service publishes Caddy's root certificate on its own volume and
compose points `NODE_EXTRA_CA_CERTS` at it.

#### Configure Keycloak Endpoint

Update **`config/upstream-identity-federation.json`** to point at the local Keycloak issuer exposed by Caddy (realm and client as defined in the checked-in `keycloak/config/realm.json`):

```json
{
  "url": "https://keycloak.localhost/realms/digital-trust-common-service",
  "clientId": "dtsc-oidc-provider",
  "clientSecret": "my-secret"
}
```

#### Configure Docker Compose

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

#### Configure the app's public URL

Set the **`APP_PUBLIC_URL`** environment variable to the local Caddy front
door's origin. The OIDC provider is mounted at `${APP_PUBLIC_URL}/oidc`:

```env
APP_PUBLIC_URL=https://app.localhost
```

This URL is used by Keycloak clients to discover the OIDC provider configuration and validate tokens.

**Important**: The local CA certificate must be trusted both by your system and by Node via `NODE_EXTRA_CA_CERTS`, or OIDC discovery/token requests will fail with TLS errors.

#### Serving the UI through Caddy

`https://app.localhost` serves the SPA and the API on one HTTPS origin — the
local twin of the production Caddy config (#160) and a prerequisite for the
interactive PKCE flow (#83), which needs the SPA, `/oidc` and cookies on the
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

#### Signing in for real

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
see [Bootstrapping a hosted environment](#bootstrapping-a-hosted-environment)).
Sign in with one of the realm's `acme-corp` accounts (the password is the
username). The seed holds an unclaimed invitation for each, so the first
sign-in claims the matching `tenant_user` row and lands with that role:

| Username       | Email                           | Role                                                                |
| -------------- | ------------------------------- | ------------------------------------------------------------------- |
| `acme-owner`   | `owner@acme-corp.example.test`  | owner                                                               |
| `acme-admin`   | `admin@acme-corp.example.test`  | admin                                                               |
| `acme-member`  | `member@acme-corp.example.test` | member                                                              |
| `multi-tenant` | `multi-tenant@example.test`     | admin in `acme-corp`, owner in `test-org`, member in `suspended-co` |
| `admin`        | `admin@example.com`             | owner in `acme-corp` and platform admin                             |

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

(avoid `docker compose down -v` here — it removes _every_ project volume,
including your Postgres data and the Caddy CA.)

Likewise, a database seeded before these invitations existed still holds
active `dev-acme-corp-*` rows at these emails. The seed leaves them alone, and
a sign-in would then fail on the email uniqueness constraint, so clear them
and run `docker compose up seed` again:

```sql
DELETE FROM tenant_user WHERE external_user_id LIKE 'dev-acme-corp-%';
```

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

| Property        | Value                                                                               | Why                                                                                                                                                                                                                              |
| --------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client_id`     | `dtsc-ui`                                                                           | The SPA reads the id it presents from its runtime config (`oidcClientId` in `apps/ui/public/config.json`; `frontend.config.oidcClientId` in the chart), so one image works in any environment.                                   |
| Kind            | Public (PKCE, no secret)                                                            | A browser cannot keep a secret. Registered with `token_endpoint_auth_method=none`.                                                                                                                                               |
| Grants          | `authorization_code`, `refresh_token`                                               | `refresh_token` is what keeps the session past the 5-minute access token.                                                                                                                                                        |
| Redirect URI    | `<APP_PUBLIC_URL>/auth/callback`                                                    | `https://app.localhost/auth/callback` locally. The seed derives the origin from `APP_PUBLIC_URL` because the front door serves the SPA and `/oidc` on one origin, so the same seed registers the right URIs in a PR environment. |
| Post-logout URI | `<APP_PUBLIC_URL>/login`                                                            | Validated separately from the login redirect.                                                                                                                                                                                    |
| Scopes          | `openid profile email tenant offline_access`                                        | Identity scopes only, the set **every** role holds. The SPA never requests API scopes: the provider derives them from the user's role — see the caveat below.                                                                    |
| Tenant          | `acme-corp` locally (seed); the operator tenant in a hosted environment (bootstrap) | Interactive login is tenant-scoped through the client (see below).                                                                                                                                                               |

Two constraints worth knowing before changing any of that:

- **API scopes come from the role, not from the request.** The interaction
  handler _rejects_ a sign-in that requests scopes the user's role lacks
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
  _userinfo_ endpoint instead, and — because that token has no `aud` —
  oidc-provider also withholds the identity claims from the id_token. Both
  failures are silent: sign-in appears to work, then every API call 401s and
  the profile has only `sub`.

Non-dev environments register their own `dtsc-ui` client. The tenant-facing
`POST /api/v1/clients` API deliberately creates confidential clients only, so
provisioning a public one is a platform/deployment step today.

## API Client Management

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

## Running the Application

### Option 1: Docker Compose (Recommended for Development)

Start all services with one command:

```bash
docker compose up
```

This will:

- Start PostgreSQL, Keycloak (with the realm imported) and Caddy
- Run database migrations, then the development seed
- Start the application server on http://localhost:3000, fronted by Caddy at
  https://app.localhost

Add `--profile ui` for the containerized Vite dev server. Your browser still
needs Caddy's CA trusted — see
[Export and trust the Caddy local CA](#export-and-trust-the-caddy-local-ca).

Services start in sequence: `migrate` builds and applies migrations, then `app`
builds and boots, then `seed` runs once `app` reports healthy. That ordering is
deliberate — all three share one bind-mounted `dist/`, and `deleteOutDir` means
overlapping builds wipe each other's output mid-write.

`app` also waits on `keycloak-ready`, a one-shot service that polls until
Keycloak is serving the realm. The app discovers Keycloak in `onModuleInit`, so
starting before the realm is up kills it — and `nest start --watch` keeps the
container running afterwards, which surfaces as a permanently unhealthy `app`
rather than a crash.

For the same reason, apply a new migration against an already-running stack
with `docker compose exec app npm run migrate:up`, not `docker compose up
migrate` — the named service would rebuild and wipe the running app's `dist/`.

CI smoke-tests this whole path on pull requests that touch the stack's own
files (`docker-compose.yml`, `.env.example`, `Dockerfile`, `caddy/`, `keycloak/`,
`config/`) — `compose-smoke.yml` runs the quick start from a clean checkout and
fails if the stack does not come up. Nothing else in CI reads `docker-compose.yml`.

**Useful commands:**

```bash
# Stop all services
docker compose down

# View logs
docker compose logs -f app

# Rebuild containers
docker compose up --build
```

### Option 2: Local Development (npm)

For faster development iterations, run locally with a separate database:

#### Start Database

```bash
# Using Docker for just the database
docker compose up db

# Or configure DB_HOST to an external PostgreSQL instance
```

#### Start Application

```bash
# Development mode with hot reload
npm run start:dev

# Production mode
npm run start:prod
```

The application will be available at http://localhost:3000

## Local Observability Stack

`grafana/otel-lgtm` packages Grafana, Loki, Tempo, Mimir, Pyroscope and an
OpenTelemetry Collector into one container — the same backends the deployed
stack runs. It exists so instrumentation can be proven on a laptop before it
reaches OpenShift. That matters more here than it might elsewhere: this is the
first service in the platform's OpenTelemetry rollout, so when a trace fails to
turn up in a cluster, having already watched it work locally is what separates
"our instrumentation is wrong" from "the cluster path is wrong".

### Start the stack

Start the development dependencies and observability stack:

```bash
docker compose --profile obs up -d db keycloak caddy lgtm
```

When running the API on the host, export and trust the Caddy certificate, then
apply the current schema:

```bash
docker compose cp \
  caddy:/data/caddy/pki/authorities/local/root.crt \
  ./caddy/root.crt
export NODE_EXTRA_CA_CERTS="$PWD/caddy/root.crt"
npm run build && npm run migrate:up
```

On macOS and Windows, add `app.localhost`, `keycloak.localhost`, and
`grafana.localhost` to the hosts file as described in
[Hosts entries (macOS and Windows)](#hosts-entries-macos-and-windows).

Copy the OpenTelemetry block from `.env.example` into `.env` and enable it:

```env
OTEL_ENABLED=true
OTEL_SERVICE_NAME=digital-trust-common-service
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_TRACES_EXPORTER=otlp
OTEL_METRICS_EXPORTER=otlp
```

The defaults target the host-run API. The Compose `app` service overrides the
endpoint to `http://lgtm:4318` when the API runs in a container. Telemetry is
disabled by default so tests and CI do not connect to an unavailable collector.

Start the API with `npm run start:dev`.

### Confirm it works

With the stack up and the API running, make a few requests, for example:

```bash
curl http://localhost:3000/health/live
```

Open <http://localhost:3001> (or <https://grafana.localhost>) and use
**Explore**:

- **Tempo** — traces for incoming HTTP requests, with NestJS handler and `pg`
  query spans nested underneath. A visible trace is the go/no-go signal that the
  SDK, the collector and the exporter are all wired correctly.
- **Prometheus** — HTTP, runtime, and database metrics. See
  [observability-metrics.md](./observability-metrics.md) for the full metric
  catalog, its dimensions, and the cardinality budget.
- **Loki** — structured stdout logs and trace correlation when available.

Telemetry exports are periodic; allow up to a minute for metrics to appear.
The local API currently exports traces and metrics, not continuous profiles.

The application instrumentation is the same locally and on OpenShift. Locally,
the LGTM container receives OTLP. In OpenShift, the platform Alloy collector
receives OTLP and ships stdout logs to Loki.

### Find one tenant's traces

Authenticated requests carry `tenant.id` on the HTTP server span, and
`operation.id` where the route has one. In **Explore → Tempo**, switch to
**TraceQL** and search:

```
{ .tenant.id = "<tenant uuid>" }
```

The attribute sits on the root `GET /api/v1/…` span, alongside `http.route`
and `http.response.status_code`, with the express, Nest, and `pg` spans nested
underneath.

Unauthenticated traffic carries no `tenant.id` at all; searching
`{ name = "GET /health/live" }` returns traces without it. Requests with no
trusted tenant context are deliberately left unattributed rather than assigned
to a placeholder tenant.

### Application logs

The service logs structured JSON to stdout — one object per line, from startup
onwards:

```json
{
  "level": "log",
  "timestamp": 1788464635181,
  "pid": 22814,
  "service": "digital-trust-common-service",
  "context": "NestFactory",
  "message": "Starting Nest application..."
}
```

Alloy parses these fields, so the set is a contract rather than an
implementation detail. `log-contract.spec.ts` asserts it — including that the
logger adds nothing beyond it, so a pino upgrade cannot quietly reintroduce
`hostname` or rename `message` back to `msg`. These are the fields the logger
attaches on its own; a call site is free to log fields of its own alongside
them.

| Field                                | Always | Meaning                                                                                                                                                                                     |
| ------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timestamp`                          | yes    | Epoch milliseconds.                                                                                                                                                                         |
| `level`                              | yes    | Nest's name for the level — `verbose`, `debug`, `log`, `warn`, `error`, `fatal`.                                                                                                            |
| `message`                            | yes    | The log message.                                                                                                                                                                            |
| `service`                            | yes    | Always `digital-trust-common-service`.                                                                                                                                                      |
| `pid`                                | yes    | Id of the emitting process. Not a way to tell API from worker — they are separate Deployments, and each container's process is usually PID 1. Use `source`, or the pod and workload labels. |
| `context`                            | no     | The `Logger` name at the call site, e.g. `NestFactory`.                                                                                                                                     |
| `source`                             | no     | `api` for a request, `job:<queue>` for a job. Absent on startup.                                                                                                                            |
| `request_id`                         | no     | Present for a request, and for a job enqueued by one.                                                                                                                                       |
| `tenant_id`                          | no     | Present once trusted context has resolved a tenant.                                                                                                                                         |
| `operation_id`                       | no     | Present once the line belongs to an operation.                                                                                                                                              |
| `trace_id`, `span_id`, `trace_flags` | no     | Injected by OpenTelemetry while a span is recording.                                                                                                                                        |

The correlation fields come from the request context rather than from call
sites, so a line logged by code that knows nothing about the request still
carries them.

One further record has a contract of its own: the access log, emitted once per
logged request — liveness and readiness probes are deliberately excluded, since
the kubelet polls them continuously and they carry no signal. On top of the
fields above it carries exactly `method`, `route`, `status_code`, and
`duration_ms` — `route` is the matched pattern, never the request path, and is
omitted when nothing matched. That "exactly" is asserted too, because it is
what keeps request headers and bodies out of the log.

`LOG_LEVEL` sets the threshold (`trace`, `debug`, `info`, `warn`, `error`,
`fatal`, `silent`). It defaults to `info`, and an unrecognised value falls back
to `info` rather than failing startup. Locally it comes from `.env`; deployed it
comes from the Helm ConfigMap, which already carries it in every overlay.

#### Making them readable locally

JSON one-liners are what Alloy parses, but they are hard to read while
developing. Set `LOG_PRETTY=true` in `.env` to render them through pino-pretty
instead:

```
[10:23:14.182] LOG: [NestFactory] Starting Nest application...
[10:23:14.311] WARN: [Db] slow query
    durationMs: 42
```

`docker compose` already defaults it on. Colour follows the terminal, so
redirecting to a file gives plain text.

This is local only. pino-pretty is a devDependency and the production image
installs with `--omit=dev`, so it is not present there; setting `LOG_PRETTY`
in a deployed environment logs one warning and stays on JSON. The Helm chart
does not expose it. Set `LOG_PRETTY=false` when you need to see exactly what
gets shipped — pretty output changes only the rendering, never the record, so
redaction and `trace_id` injection behave identically either way.

Sensitive values are redacted centrally in
`apps/digital-trust-common-service/src/logging/logger.config.ts` — tokens,
secrets, passwords, keys, cookies, and credential claim values. Redaction is a
backstop for mistakes, not the control: log identifiers and outcomes you have
chosen, never whole entities, upstream response bodies, or caught error
payloads. It matches a key by its exact spelling and only to a fixed nesting
depth, and it fails silently in both cases — `log-contract.spec.ts` pins where
those limits fall. See the redaction rules in
[ARCHITECTURE.md](./ARCHITECTURE.md#observability).

#### Reading them in Grafana

Locally the OpenTelemetry SDK ships log records to the LGTM collector over OTLP
(`OTEL_LOGS_EXPORTER=otlp`), so they land in Loki with no log-shipping setup. In
OpenShift they go to stdout and the platform Alloy collector picks them up.

In **Explore → Loki**:

```
{service_name="digital-trust-common-service"}
```

`context`, `severity_text` and `deployment_environment_name` are available as
labels for filtering.

#### Correlating a log line with its trace

When a log line is emitted inside an active span, the OpenTelemetry pino
instrumentation adds `trace_id`, `span_id` and `trace_flags` automatically —
there is no application code doing this, and
[trace-log-correlation.e2e-spec.ts](../apps/digital-trust-common-service/test/trace-log-correlation.e2e-spec.ts)
locks the behaviour in. Expanding such a line in Grafana shows a **Trace: …**
button that opens it in Tempo.

**The query differs between local and deployed**, because the two send logs to
Loki by different routes. Using the wrong one returns nothing and looks
identical to broken correlation.

|          | how the line reaches Loki                                    | where `trace_id` ends up                 |
| -------- | ------------------------------------------------------------ | ---------------------------------------- |
| local    | SDK pushes log records over OTLP (`OTEL_LOGS_EXPORTER=otlp`) | OTLP attribute → **structured metadata** |
| deployed | pod stdout → Alloy → Loki (`otel.logsExporter: none`)        | a field inside the JSON **body**         |

**This divergence is a gap in the local stack, not a design intent.** The local
stack runs no log shipper, so pushing records over OTLP is currently the only
way lines reach Grafana; deployed, the same push would duplicate what Alloy
already ships from stdout, which is why it is off there.

The consequence matters more than the cause: **confirming correlation locally
does not prove the deployed path works.** The two exercise different routes
into Loki, different query shapes, and different datasource matchers. Local is
useful for checking that the service _emits_ trace fields; only the deployed
query below tells you whether an operator can actually follow them. Local
should eventually ship stdout through a collector the way OpenShift does, which
would collapse both rows into one.

Locally, `trace_id` is structured metadata, so filter for it _after_ the
selector — putting it inside `{...}` matches nothing:

```
{service_name="digital-trust-common-service"} | trace_id != ""
```

Deployed, the whole JSON line is the log body, so the line must be parsed
first. **Without `| json` this returns nothing:**

```
{app="digital-trust-common-service"} | json | trace_id != ""
```

`app` selects the service but is identical for dev and every PR preview, so add
`instance` when you need one deployment — see
[Selecting one deployment](./observability-metrics.md#selecting-one-deployment).

#### Validating correlation end to end

1. Run the query above for the environment you are in and confirm `trace_id` is
   present on a line.
2. Expand the line and confirm a **Trace: …** link is rendered. If `trace_id` is
   visible but no link appears, the log side is fine and the Loki datasource's
   derived field is the problem.
3. Click it and confirm Tempo opens that trace rather than an empty result.
4. From a span in that trace, confirm the link back returns the service's lines.

The deployed Loki datasource matches the trace ID with a regex over the raw
line, because the ID is part of the JSON body:

```yaml
matcherType: regex
matcherRegex: '"trace_id":\s*"([a-f0-9]{32})"'
```

`matcherType: label` is not unavailable — it is simply the wrong matcher for
this ingest path, since it matches against structured metadata, which deployed
lines do not carry. It would become the better choice only if the platform
collector gained a JSON parsing stage that promoted `trace_id`. That is a
shared collector configuration, so such a stage would need to be scoped to this
service's lines rather than applied to every log line on the platform.

**Do not read an empty result as broken without checking what is being logged.**
The service emits a per-request access log, so request handling should produce a
line per request rather than only the startup and background work that has no
active span. That makes this query more informative than it used to be: an
access log that appears _without_ `trace_id` means correlation is broken for the
case operators care about most, not that there is simply little to correlate.
Either way, confirm the query returns _some_ line before concluding the
datasource is misconfigured.

#### Background job traces

Job spans exist to answer one question: **which tenant's background work is slow
or failing, and which request caused it?** Job failures are otherwise invisible —
nobody is waiting on a response to notice them.

Job handlers registered through `JobsService` run inside a span named
`<queue> process`, tagged with the queue, the pg-boss job id, and the tenant and
operation the job belongs to. The scheduled purge workers register with pg-boss
directly and do not appear. In Tempo:

```
{ span.messaging.system = "pg-boss" }
{ span.messaging.system = "pg-boss" && span.tenant.id = "<tenant-uuid>" }
{ span.messaging.destination.name = "audit.write" && duration > 5s }
```

To confirm a job is tied to the request that queued it:

1. Run the first query and open a job span.
2. Confirm it sits in the same trace as the HTTP request that enqueued it,
   rather than in a trace of its own. A job with no parent request — a cron
   schedule — correctly starts its own trace.
3. Take the `trace_id` from that trace and run the log query above with it. The
   worker's own lines should come back alongside the request's.
4. Confirm those worker lines carry `source` of `job:<queue>`, and the same
   `request_id` as the request.

A job span whose trace contains only the job means the trace context did not
survive the payload. A worker line with no `source` means the context was not
restored around the handler.

### Stop the stack

```bash
docker compose --profile obs down
```

Add `-v` to also remove local database and telemetry volumes. This also replaces
the Caddy CA, which must be exported and trusted again before restarting a
host-run API.

## Database Migrations

### Create a New Migration

```bash
npm run migration:create
```

This creates a new migration file in `libs/database/src/migrations/` following the naming convention: `XXXXXX_description.ts`

### Run Migrations (Up)

```bash
# After building the project
npm run build
npm run migrate:up
```

**In Docker**: Migrations run automatically when containers start. To re-run:

```bash
docker compose up migrate
```

### Rollback Last Migration (Down)

```bash
npm run build
npm run migrate:down
```

## Development Seed Data (IN-11)

After migrations, load idempotent demo data for local UI/API development:

```bash
npm run seed
```

Or with Docker Compose (runs migrate, then seed):

```bash
docker compose up seed
```

To seed automatically when the application starts, set in `.env`:

```env
SEED_ON_START=true
```

`SEED_ON_START` is ignored when `NODE_ENV=production` unless you also set `SEED_ALLOW_PRODUCTION=true`.

**What gets seeded**

| Resource             | Details                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tenants              | `acme-corp`, `test-org` (active), `suspended-co` (suspended)                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Users                | owner / admin / member per tenant. In `acme-corp` these are unclaimed invitations at the emails of the realm's accounts (see [Signing in for real](#signing-in-for-real)); elsewhere they are placeholders that cannot sign in. Plus `multi-tenant`, active in all three tenants, for the tenant switcher. When `SEED_PLATFORM_OPERATOR_EMAILS` is set, also an owner invitation per listed email in `acme-corp` carrying the platform-operator flag (see [Signing in for real](#signing-in-for-real)) |
| Connectors           | Mock Traction endpoint per tenant                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Credential defs      | Person credential, Employee badge (active tenants)                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Issuance profiles    | Published `person-credential/1.0`, draft `employee-badge/1.0`                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Verification profile | Published `identity-check/1.0` with age predicate                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| OAuth clients        | One confidential client per tenant (secret from `SEED_CLIENT_SECRET`; where unset — hosted previews — a random one nothing can replay), plus the public UI client `dtsc-ui` with redirect URIs on `APP_PUBLIC_URL`'s origin                                                                                                                                                                                                                                                                            |
| Connections          | Five states per active tenant                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Operations           | pending, completed, failed per active tenant                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Re-running the seed updates existing rows keyed by slug, email (users), external IDs, and profile name/version — it does not create duplicates. A user row that a real sign-in has claimed keeps its identity and status; the seed only refreshes its role and display name. A listed platform operator is made owner and flagged on every run, claimed or not; nothing else on the row changes.

## Bootstrapping a hosted environment

The seed is demo data for local development and PR previews. A hosted
environment (dev, test, prod) starts from an empty database and gets these
rows from the bootstrap CLI instead — the minimum for real sign-in and
for administering everything else through the API:

| Created                   | Details                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tenant                    | The operator's own tenant (`--tenant-slug`, `--tenant-name`). Left untouched if it already exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| UI client                 | The SPA's public client `dtsc-ui`, owned by that tenant, with redirect URIs on `APP_PUBLIC_URL`'s origin (`/auth/callback`, `/login`). Re-registered in place on every run, so a changed public URL is picked up by running it again.                                                                                                                                                                                                                                                                                                                                                           |
| Grafana client (optional) | `dtsc-grafana`: a public PKCE client for the tenant log viewer, created only when `--grafana-url https://<grafana host>` is given. It is owned by the same tenant, with the single redirect URI `<grafana host>/login/generic_oauth`. Its scopes are only `openid tenant offline_access`: every tenant shares one Grafana org, so Grafana keeps no names or emails. Any member can sign in, and the log gateway decides what each token may read: by default `owner` (through `tenants:admin`) and `admin` see their tenant's logs, and a role without `logs:read` sees an error on each panel. |
| Platform-admin client     | `dtsc-platform-admin`: a confidential `client_credentials` client with the `platform-admin` role and the `tenants:admin` scope. Its secret is printed **once**, on creation, and stored only as a hash; keep it with the environment's other secrets. A re-run leaves an existing one alone; `--rotate-admin-secret` mints and prints a new secret — also the recovery path when the only platform-admin secret is lost, since nothing can then authenticate to rotate it through the API.                                                                                                      |

Run it once per environment from a running API pod, which already has the
database credentials and `APP_PUBLIC_URL` in its environment:

```bash
oc -n <namespace> exec deploy/digital-trust-common-service -- \
  node dist/apps/digital-trust-common-service/src/bootstrap/run-bootstrap.js \
  --tenant-slug dts-platform --tenant-name "Digital Trust Services"
```

Locally the same thing is `npm run bootstrap -- --tenant-slug ... --tenant-name ...`.

From there, everything is API work with the platform-admin client's token
(`POST /oidc/token`, `grant_type=client_credentials`): further tenants,
invitations, consumers' clients. Sign-in is tenant-scoped through the UI
client, so a person with no membership yet lands in the bootstrap tenant as
`readonly` on first login and is promoted from there.

### Obtain an API client token in Swagger UI

Open `/api/docs` (or an audience-specific Swagger UI), select **Authorize**, and
enter the confidential API client's ID and secret under `oidcClientBasic`.
Under **OIDC**, select `POST /oidc/token`, then **Try it out**, and enter the
desired space-separated client scopes. Execute the request, then copy the
returned `access_token` into the bearer authorization to call the API.

Use a trusted HTTPS connection. Swagger's generated curl command contains the
client secret in its Basic authorization header; do not share or save it, the
secret, or the token. Clear the response and log out of the Swagger
authorizations when finished.

## Authorization scope catalog (AU-04)

The canonical OAuth scope names live in `@app/auth` (`libs/auth/src/constants/scopes.constants.ts`) and are seeded into the `role_scope` table by migration `000013_create-role-scopes`.

### Scope levels

| Level                           | Scopes                                                                                                                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Level 1 — tenant superuser**  | `tenants:admin` (implicitly grants all Level 2 + Level 3 scopes)                                                                                                                  |
| **Level 2 — domain operations** | `credentials:offer`, `credentials:verify`, `credentials:hold`, `credentials:revoke`, `connections:manage`, `profiles:manage`, `users:manage`, `clients:manage`, `webhooks:manage` |
| **Level 3 — read-only**         | `logs:read`, `audit:read`                                                                                                                                                         |

### Role → scope seed (`role_scope` table)

| Role       | Scopes                                                                             |
| ---------- | ---------------------------------------------------------------------------------- |
| `owner`    | `tenants:admin`                                                                    |
| `admin`    | all Level 2 + Level 3 scopes (including `credentials:hold` / `credentials:revoke`) |
| `member`   | `credentials:offer`, `credentials:verify`                                          |
| `readonly` | _(none — GET endpoints that require no specific scope)_                            |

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
`OIDC_SCOPES`-allowlisted scopes of the _current_ role for the active tenant: a
scope the Grant still holds from login or a tenant switch is dropped once the
role loses it, and only the
non-API scopes (`openid`, `offline_access`, and any identity scope the token
was issued with) are kept as granted. The interaction handler also checks an
API scope a client explicitly requests against the same mapping and rejects a
request the role does not cover. `extraTokenClaims` stamps `tenant_id`,
`tenant_role`, and `roles: [<tenant_user.role>]`. Client-credentials tokens
continue to take scopes from `oauth_client.scopes` at registration.

The server-wide allowlist is configured via `OIDC_SCOPES` (see `.env.example`). Every scope granted to an `oauth_client` must appear in that allowlist.

## Role → scope overrides (AU-07)

The `role_scope` seed above is the platform default. A tenant can replace the
scopes of a role for itself; overrides live in `tenant_role_scope`
(migration `000019_create-tenant-role-scope`) and are resolved at token
issuance, so they reach the JWT `scope` claim.

### Endpoints

| Method   | Path                                           | Auth                                              |
| -------- | ---------------------------------------------- | ------------------------------------------------- |
| `GET`    | `/api/v1/scopes`                               | Any valid JWT                                     |
| `GET`    | `/api/v1/roles`                                | Any valid JWT — platform defaults                 |
| `GET`    | `/api/v1/tenants/:tenantId/roles`              | Any valid JWT for that tenant — effective mapping |
| `PATCH`  | `/api/v1/tenants/:tenantId/roles/:role/scopes` | `tenants:admin`                                   |
| `DELETE` | `/api/v1/tenants/:tenantId/roles/:role/scopes` | `tenants:admin`                                   |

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
the invariant that keeps the endpoint safe if TM-02 ever delegates role
management to a lesser principal.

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

| State                          | Meaning                                              |
| ------------------------------ | ---------------------------------------------------- |
| No row for `(tenant_id, role)` | Inherit the platform default                         |
| Row with `scopes = '{}'`       | The role has been deliberately stripped to no scopes |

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
_absence_ of a row and `FOR UPDATE` has nothing to lock.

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
drops routes keyed on `:role` (#192). Writing directly also captures the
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

Machine tokens take their scopes from `oauth_client.scopes` at registration
(AU-06 #39). Tenant role overrides do not touch them.

## TenantGuard (AU-05)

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
2. Requires an active `tenant_user` row for the same Keycloak subject in the target tenant.
3. Requires the target tenant itself to be `active`; a suspended or deactivated target is refused with the same `TENANT_NOT_ACTIVE` error the tenant status guard returns.
4. Issues a new access token and refresh token whose `tenant_id`, `roles`, and `scope` come from the target membership.
5. Revokes the previous grant so both tokens cannot be used at once (the old JWT may still verify until `exp`, at most 5 minutes).

`GET /api/v1/auth/tenants` lists the caller's active memberships for the UI selector, including each tenant's lifecycle `status`; memberships in soft-deleted tenants are omitted. `GET /api/v1/tenants` is not membership-filtered.

### Controller auth inventory

| Surface                | Controller                           | Guards                                          | Scope / notes                                                                                                                      |
| ---------------------- | ------------------------------------ | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Platform admin         | `admin-operations`, `admin-sessions` | Jwt + Scope (+ `@RequireRoles(platform-admin)`) | Role, not scope                                                                                                                    |
| Tenant CRUD            | `tenant`                             | Jwt + Scope                                     | `tenants:admin` on mutating routes; list filtered by claim                                                                         |
| Tenant users           | `tenant-user`                        | Jwt + Scope + Tenant + membership               | `users:manage`                                                                                                                     |
| Role/scope catalog     | `role`, `scope`                      | Jwt                                             | Authenticated read                                                                                                                 |
| Tenant role overrides  | `tenant-role-scope`                  | Jwt + Scope + Tenant                            | `tenants:admin` on writes                                                                                                          |
| Audit logs             | `audit-log`                          | Jwt + Scope + Tenant                            | `audit:read`                                                                                                                       |
| Connections            | `connection`                         | Jwt + Scope + Tenant (`:tenantId` lists)        | `connections:manage`; body create → `assertTenantAccess` (403); load-by-id → `assertResourceTenantOrNotFound` (404) in the service |
| OAuth clients          | `oauth-client`                       | Jwt + Scope + Tenant                            | `clients:manage`; nested at `tenants/:tenantId/clients` so TenantGuard enforces the path                                           |
| Connector credentials  | `connector-credential`               | Jwt + Scope + Tenant                            | `tenants:admin`; same create/load pattern in the service                                                                           |
| Credential definitions | `credential-definition`              | Jwt + Scope + Tenant                            | `tenants:admin`; format/connector lists are tenant-scoped in SQL (platform-admin sees all)                                         |
| Health / hello / OIDC  | `health`, `app`, `oidc-interaction`  | none                                            | Intentionally public                                                                                                               |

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

| Shape                | Examples today                                              | TenantGuard behavior           | Status                                                                                   |
| -------------------- | ----------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| Path `:tenantId`     | `tenants/:tenantId/audit-logs`, `tenants/:tenantId/clients` | Enforced                       | Wired                                                                                    |
| Tenant UUID as `:id` | `GET/PUT/DELETE /tenants/:id`                               | **No-op** (param name is `id`) | `assertTenantAccess` in `TenantController`                                               |
| Body-only `tenantId` | create connection / credential-definition / etc.            | **No-op**                      | `assertTenantAccess` in the service on create (403); nesting still open                  |
| Resource `:id`       | `GET /connections/:id`                                      | **No-op**                      | `assertResourceTenantOrNotFound` in the service after load (404, no cross-tenant oracle) |
| Admin / no tenant    | `/admin/operations/stats`                                   | No-op (correct)                | Wired                                                                                    |

Do **not** treat every `:id` as a tenant id — most are resource primary keys.

## JWT audience (AU-164)

App-issued access tokens carry a stable API `aud`, not the OIDC issuer URL:

- Default `JWT_AUDIENCE` / RFC 8707 default resource: `https://digital-trust-common-service`
- `JwtGuard` accepts **only** that audience
- Clients omit `resource` at `/oidc/token` for API tokens
- Downstream gateways (OB-07 Loki) request `resource=<absolute URI>` and must be listed in `JWT_ADDITIONAL_AUDIENCES` (e.g. `https://loki-gateway`). Those JWTs are rejected by `JwtGuard` by design.
- A token carries exactly one audience. `JwtGuard` rejects a token whose `aud` holds more than one value, so a token cannot be made to satisfy both this API and a downstream gateway.
- `LOG_GATEWAY_AUDIENCE` names the audience the internal log-access endpoint accepts. It must also appear in `JWT_ADDITIONAL_AUDIENCES`; when unset or not listed, every request is denied. `LOG_ACCESS_INTERNAL_PORT`, `LOG_ACCESS_INTERNAL_TLS_CERT_PATH` and `LOG_ACCESS_INTERNAL_TLS_KEY_PATH` enable the separate TLS listener for that endpoint (off when the port is unset). Helm: `logAccess.*`, with certificate rotation requiring a pod restart.

`JWT_AUDIENCE` and extra resources must be absolute URIs without fragments (RFC 8707 / oidc-provider). Override via `.env` if needed; Helm `config.JWT_AUDIENCE` defaults to the same URI in every environment and `config.JWT_ADDITIONAL_AUDIENCES` defaults to empty.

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
shape. Formats without a schema validator may accept the object as-is.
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
`registration_state`, `registration_operation_id`, resolved `issuer`/`schema`,
and its pinned `connector_id`. The `credential-definition.register` queue
processes AnonCreds definitions only; it has no recurring reconciliation job.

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
`external_id`, `code`, `message`, and `registration` progress. Progress exposes
`stage`, the active `artifact`, and that artifact's `id`, `job_id`,
`transaction_id`, and `state`. An `id` returned with `wait` or `action` is
provisional; only `finished` establishes a published artifact ID. Preflight
and completed stages have no active artifact. Resolved identities are exposed
separately as the definition response's `schema.id` and `external_id`.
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
connections pin the connector used to create them. Before offering, the service
verifies the completed handshake in the definition's connector wallet and
resolves its external connection ID. An unbound legacy row is adopted only by
exact invitation correlation in that explicitly selected wallet; ambiguous,
missing, cross-wallet, or abandoned connections cannot issue. The original
top-level `format`, `attributes`, and `connection_id` fields are rejected.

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
false. The webhook registration contract currently supports only the six
declared credential and connection event types, so this
`credential-exchange.request-received` intent is acknowledged without delivery;
callers must poll the exchange for now. Without inbound backend webhooks,
reconcile to discover the request.

The additive retry migration removes the redundant issue unique index while
retaining the latest-action FK/index and the durable marker. Rolling it back
after multiple attempts for an exchange fails the old uniqueness constraint
rather than deleting operation history; plan a forward fix instead.

## Outbound webhook registration storage

`WebhookDispatchModule` owns registration persistence alongside the dispatch
worker. The `webhook_registration` table stores a tenant-owned endpoint URL,
event subscriptions, an active flag, an encrypted credential envelope with its
key version, and timestamps. Its `(tenant_id, active)` index supports tenant
dispatch lookups. PostgreSQL rejects unsupported or empty event subscriptions.

Repository reads and deletes are tenant-scoped, ordinary reads exclude the
encrypted envelope and key version, and registration deletion is a hard delete.
Tenant deletion cascades to its registrations. Persistence integration tests
exercise migration up/down in a temporary schema without changing the working
application schema.

`WebhookRegistrationService` generates a fresh 32-byte, base64url-encoded signing
secret per registration. It stores `{ signingSecret }` using the existing
versioned AES-256-GCM envelope and returns the plaintext only in the creation
result after persistence succeeds. The creation response DTO includes
`signing_secret`; ordinary response mapping omits it and all credential storage
fields. Creation audit records carry only resource identifiers, and the logger
redacts both signing-secret field names. There is no secret retrieval or
rotation endpoint.

Registration service operations require a matching tenant claim and
`webhooks:manage`. Owners inherit this permission through `tenants:admin`, and
platform administrators retain their existing bypass. The default admin mapping
includes the scope; explicit tenant role overrides are unchanged. Existing
tokens need to be refreshed or reissued to carry newly granted scopes, and
machine clients must be explicitly assigned the scope if needed. Listing and
hard deletion are tenant-scoped, with identifier-only audits after successful
deletion.

The API exposes `POST`, `GET`, and `DELETE` under
`/api/v1/tenants/:tenantId/webhooks`, guarded by JWT, `webhooks:manage`, tenant
match, active-tenant, and tenant rate-limit checks. Creation accepts only public
HTTPS destinations; DNS results are checked against private, loopback, and
reserved ranges. Dispatch resolves and validates the destination again, then
pins the validated address on the HTTPS connection to close the validation to
connect DNS-rebinding window.

For each active subscription matching a queued event, `webhook.dispatch` sends
the UTF-8 JSON event body with `Content-Type: application/json`,
`X-Webhook-Event`, `X-Webhook-Delivery` (the pg-boss job ID), and
`X-Webhook-Signature: sha256=<hex>`. The signature is HMAC-SHA256 over the exact
request body using that registration's signing secret. Any 2xx response counts
as delivered; network failures, timeouts, and other HTTP statuses fail the job
and use the queue's existing retry/backoff/dead-letter policy. Retries currently
redeliver the event to every matching endpoint, including endpoints that may
already have accepted it; receivers can deduplicate by `X-Webhook-Delivery`.
Per-endpoint delivery state and retry tracking remain future work.

## Adapter registry (CA-02)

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

| Condition                                               | Error                       | `code`                  |
| ------------------------------------------------------- | --------------------------- | ----------------------- |
| No adapter registered for the connector type            | `ConnectorUnavailableError` | `CONNECTOR_UNAVAILABLE` |
| Connector missing, inactive, or owned by another tenant | `ConnectorUnavailableError` | `CONNECTOR_UNAVAILABLE` |
| No active connector, or an ambiguous fallback           | `ConnectorUnavailableError` | `CONNECTOR_UNAVAILABLE` |
| Requested format not in `supportedFormats`              | `FormatNotSupportedError`   | `FORMAT_NOT_SUPPORTED`  |
| Override requested but not permitted                    | `ForbiddenException`        | HTTP 403                |

Registering two adapters for the same connector type throws a plain `Error` at startup — a
misconfiguration should be loud, not silently resolved to whichever registered last.

### `ADAPTER_OVERRIDE_ENABLED`

Defaults to `false`. When on, a **platform-admin** caller may pass `adapterOverride` to route an
operation through a different connector type than the tenant's configured one. Both conditions must
hold; either failing raises `ForbiddenException` rather than silently ignoring the override, so a
privilege failure is never hidden from the caller. The override still requires the tenant to have an
active connector of the overridden type — it selects an adapter, it does not conjure credentials.

CA-02 ships the service-level parameter only. The `?adapter=` query-param plumbing arrives with the
credential controllers (CA-03 / CA-04).

> **Note:** `ConnectorType` currently exists twice — `@app/credential-ports` (the port-layer enum)
> and `connection/connection.entity.ts` (the entity enum). The string values are identical;
> `toPortConnectorType()` bridges them. Collapsing the two is a tracked follow-up.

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

| Variable                           | Default     | Purpose                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RATE_LIMIT_ENABLED`               | `true`      | Master switch for both guards. Set `false` to disable (the integration/e2e test setup does this by default).                                                                                                                                                                                                                                             |
| `RATE_LIMIT_WINDOW_MS`             | `60000`     | Sliding window length, in milliseconds.                                                                                                                                                                                                                                                                                                                  |
| `RATE_LIMIT_GLOBAL_PER_MINUTE`     | `2000`      | Flat rate `RateLimitGuard` applies to every caller, regardless of tenant tier. Kept above `RATE_LIMIT_PREMIUM_PER_MINUTE` on purpose — see above.                                                                                                                                                                                                        |
| `RATE_LIMIT_STANDARD_PER_MINUTE`   | `100`       | Request limit for the `standard` tier, enforced by `TenantTierRateLimitGuard` only.                                                                                                                                                                                                                                                                      |
| `RATE_LIMIT_PREMIUM_PER_MINUTE`    | `1000`      | Request limit for the `premium` tier, enforced by `TenantTierRateLimitGuard` only.                                                                                                                                                                                                                                                                       |
| `RATE_LIMIT_PRUNE_CRON`            | `0 * * * *` | Cron schedule for the pg-boss pruning worker.                                                                                                                                                                                                                                                                                                            |
| `RATE_LIMIT_HIT_RETENTION_MINUTES` | `5`         | How long a hit row is kept before pruning. Must stay comfortably above `RATE_LIMIT_WINDOW_MS`, or the sliding window loses hits it still needs to count.                                                                                                                                                                                                 |
| `CORS_ALLOWED_ORIGINS`             | `*`         | Comma-separated list of exact allowed origins (scheme + host + port, no path), or `*` to allow any origin. Refused at startup when `NODE_ENV=production` — with `credentials: false` this is not the usual reflect-any-origin-with-credentials hole, but a wildcard reaching a deployed environment is far more likely a forgotten override than intent. |

A pg-boss worker (`rate-limit-prune.worker.ts`, queue `rate-limit.prune`) runs on the
`RATE_LIMIT_PRUNE_CRON` schedule and deletes hit rows older than `RATE_LIMIT_HIT_RETENTION_MINUTES`,
gated by `PG_BOSS_WORKERS_ENABLED` like the other maintenance workers.

**Admin endpoints** (platform-admin role required, subject only to the global `RateLimitGuard`, not
`TenantTierRateLimitGuard`):

| Endpoint                                          | Purpose                                                                                  |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /api/v1/admin/rate-limits/{tenantId}`        | Resolved tier, limit, and per-route hit counts for the tenant within the current window. |
| `POST /api/v1/admin/rate-limits/{tenantId}/reset` | Deletes every recorded hit for the tenant, clearing it back to zero across every route.  |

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
{
  "error": {
    "code": "RESOURCE_NOT_FOUND",
    "message": "Tenant not found",
    "request_id": "..."
  }
}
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

## Testing

### Run Unit Tests

```bash
# All tests
npm run test

# Watch mode
npm run test:watch

# With coverage
npm run test:cov
```

Unit tests are named `*.spec.ts` and co-located under `src/` in `apps/` or `libs/`.

### Run Integration Tests

```bash
npm run test:integration
```

Integration tests are named `*.integration-spec.ts` and co-located under
`apps/` or `libs/` (e.g.
`libs/credential-ports/src/testing/integration-smoke.integration-spec.ts`).
They're excluded from the unit `jest` run and given their own config
(`apps/digital-trust-common-service/test/jest-integration.json`).

By default `npm run test:integration` targets the local Docker Compose `test`
profile's isolated PostgreSQL database (`localhost:5433` /
`dc_common_service_test`), overridable via `DB_*` env vars. Start it first:

```bash
docker compose --profile test up -d db-test migrate-test seed-test
npm run test:integration
docker compose --profile test down -v
```

This starts `db-test` on port `5433`, runs migrations via `migrate-test`, and
applies the placeholder integration-test seed script (`libs/database/src/seeds/test-seed.sql`,
a marker table only — use `npm run seed` against a dev database for full demo data).

Note CI runs integration tests against a different PostgreSQL instance
(GitHub Actions `services: postgres` on `localhost:5432` /
`dc_common_service`) — check your `DB_*` variables if a test behaves
differently locally vs. in CI.

Email queue coverage can be run separately against the migrated database:

```bash
npm run test:integration -- email.integration-spec.ts email-send-quota.integration-spec.ts
```

These specs use real PostgreSQL transactions and pg-boss with a unique,
temporary queue schema. They remove their tenant fixtures and queue schema
afterward, without consuming application jobs. A recording email provider
replaces external delivery; Mailpit is not required. Coverage includes atomic
enqueue, worker delivery, tenant and invitation-state filtering, three retries
and dead-letter routing, rolling quota concurrency, and transactional deferral
that preserves the remaining retry budget. Retry tests advance only their own
jobs' scheduled times to avoid waiting through the production backoff.

### Audit log partitions

The `audit_log` table is range-partitioned by month. Migration
`000007_create-audit-log-schema` creates the current UTC month plus the next
three months.

Rolling maintenance is handled by the `audit.partition-maintain` pg-boss
worker: it runs once on startup and on a daily cron (`AUDIT_PARTITION_CRON`,
default `0 3 * * *`), ensuring the current month plus
`AUDIT_PARTITION_MONTHS_AHEAD` (default `3`) exist via
`CREATE TABLE IF NOT EXISTS … PARTITION OF audit_log`.

Manual fallback (ops):

```sql
CREATE TABLE IF NOT EXISTS audit_log_YYYY_MM
  PARTITION OF audit_log
  FOR VALUES FROM ('YYYY-MM-01T00:00:00.000Z') TO ('YYYY-MM+1-01T00:00:00.000Z');
```

Dropping/archiving old partitions is out of scope until a retention policy is
defined.

### Run E2E Tests

```bash
npm run test:e2e
```

Requires database to be running. Typically used in CI/CD pipelines.

### Test Helpers

`@app/credential-ports` exports shared test doubles and fixtures for use in
any of the tiers above:

- `MockAdapter` — a functional in-memory `AgentAdapter` test double.
  Unlike the fail-closed `StubAdapter` (always rejects with
  `NotImplementedException`), it can run in `success`, `delayed`, or
  `failure` mode, persists state in memory, and records every call via
  `getCalls()`/`reset()`:

  ```ts
  import {
    ConnectorUnavailableError,
    MockAdapter,
  } from '@app/credential-ports';

  const adapter = new MockAdapter();
  adapter.configure({
    mode: 'failure',
    failureError: new ConnectorUnavailableError('Traction offline'),
  });

  await expect(adapter.getExchange('missing-id')).rejects.toThrow(
    'Traction offline',
  );
  expect(adapter.getCalls('getExchange')).toHaveLength(1);
  ```

- Test data factories — `createTestTenant()`, `createTestUser()`,
  `createTestClient()`, `createTestCredDef()`, and `createFullTenantSetup()`
  (composes the above into a fully wired tenant fixture), each accepting
  optional overrides:

  ```ts
  import { createFullTenantSetup } from '@app/credential-ports';

  const setup = createFullTenantSetup({ tenant: { name: 'Docs Demo Tenant' } });
  expect(setup.owner.tenantId).toBe(setup.tenant.id);
  ```

## Code Quality

### Linting and Formatting

```bash
# Fix linting issues and format code
npm run lint

# Check linting without fixing (CI mode)
npm run lint:ci

# Format code with Prettier
npm run format
```

## Building

### Build for Production

```bash
npm run build
```

Output is generated in the `dist/` directory.

### Start Production Server

```bash
npm run start:prod
```

## Project Structure

```
├── apps/
│   └── digital-trust-common-service/          # Main application
│       ├── src/
│       │   ├── main.ts             # Application entry point
│       │   ├── app.module.ts       # Root module
│       │   ├── app.controller.ts   # Root controller
│       │   ├── health/             # Health check endpoints
│       │   ├── shutdown/           # Graceful shutdown
│       │   ├── jobs/               # Job processing
│       │   ├── tenants/            # Tenant management
│       │   └── tenant-users/       # Tenant user management
│       └── test/                   # E2E tests
├── libs/
│   ├── common/                     # Common utilities
│   ├── database/                   # Database configuration & migrations
│   ├── auth/                       # Authentication/Authorization
│   └── pg-boss/                    # Job queue service
├── docker-compose.yml              # Docker setup
├── package.json                    # Dependencies & scripts
└── .env.example                    # Example environment variables
```

## Frontend UI (apps/ui)

The React admin UI is a **standalone npm package** with its own lockfile and
toolchain — it is not part of the root install, the NestJS build, the root
ESLint config, or the root Jest run (all of which explicitly ignore it).

```bash
# Terminal 1: backend (either way) — oidc mode only
docker compose up
# or: npm run start:dev

# Terminal 2: frontend
cd apps/ui
npm ci
npm run dev          # http://localhost:5173
```

The Vite dev server proxies `/api`, `/oidc` and `/health` to the backend
(`VITE_PROXY_TARGET` in `apps/ui/.env`, default `http://localhost:3000`),
mirroring the production Caddy reverse proxy — the SPA uses relative URLs only.
Sign-in defaults to **mock mode** (`VITE_AUTH_MODE=mock` — fixtures only, no
backend); the real Authorization Code + PKCE flow needs `VITE_AUTH_MODE=oidc`
and the Caddy front door — see
[Signing in for real](#signing-in-for-real). That switch is
the only `VITE_*` value that matters: settings that differ between
deployments (the OIDC client id and scopes) are read at runtime from
`/config.json` — `apps/ui/public/config.json` locally, the chart's
`frontend.config.*` when deployed — so one built image serves every
environment.

Checks (mirrored by the `ui` job in CI): `npm run lint`, `npm run format:check`,
`npm test`, `npm run build`. API types are generated from the OpenAPI spec via
`npm run types:spec` (or `types:live` against a running backend). See
`apps/ui/README.md` for structure and conventions.

## Useful Development Endpoints

- Liveness check: `GET http://localhost:3000/health/live`
- Readiness check: `GET http://localhost:3000/health/ready`
- Dependency diagnostics: `GET http://localhost:3000/health/status`
- API Documentation: Check `docs/openapi.yaml`

`/health/ready` is the Kubernetes routing contract: it checks graceful shutdown state and database connectivity only. It does not check pg-boss, the in-process OIDC provider, Traction, or migration state. pg-boss and OIDC provider state are visible on `/health/status` so operators can alert on them without removing every pod from service for a shared or non-routing dependency. Migration state is not rechecked at runtime because the Helm chart runs migrations as a hook before application pods start.

## Troubleshooting

### Database Connection Issues

1. Ensure PostgreSQL is running and accessible at configured host/port
2. Verify credentials in `.env` file match database setup
3. Check database exists: `DB_NAME=dc_common_service`

### Port Already in Use

```bash
# Change port in .env
PORT=3001

# Or kill process using port 3000
lsof -ti:3000 | xargs kill -9
```

### Docker Issues

```bash
# Clean up containers and volumes
docker compose down -v

# Rebuild everything
docker compose up --build
```

### Migration Failures

```bash
# Check current migration status
docker compose logs migrate

# Rollback to previous migration
npm run migrate:down

# Rebuild and try again
npm run build && npm run migrate:up
```

## Additional Resources

- [NestJS Documentation](https://docs.nestjs.com/)
- [TypeORM Documentation](https://typeorm.io/)
- [Docker Documentation](https://docs.docker.com/)
- Project Architecture: See `docs/ARCHITECTURE.md`
