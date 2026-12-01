# Configuration

Configure local environment variables, secrets, encryption keys, OIDC signing keys and SMTP.

Back to the [developer guide](../DEVELOPER.md).

## 1. Clone and Install Dependencies

```bash
# Install project dependencies
npm ci
```

## 2. Configure Environment Variables

Copy `.env.example` to `.env` and update values as needed:

```bash
cp .env.example .env
```

No edits are needed for either workflow: the values that differ between them
(`DB_HOST`, `SMTP_HOST`, `NODE_EXTRA_CA_CERTS`) are set inline in
`docker-compose.yml`.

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

The example `.env` defaults to `MAIL_DRIVER=log` and `NODE_ENV=development`.
The email worker logs the tenant name and public sign-in link, without logging
the recipient or sending mail. Use this only with a development queue: log mode
acknowledges pending email jobs. Set `MAIL_DRIVER` blank to keep email jobs
queued. This is a local example default, not a production default; log mode is
rejected outside development.

For real delivery, set `MAIL_DRIVER=smtp`, `SMTP_HOST`, and `SMTP_FROM` (a
sender authorized by the relay). For a Compose-run API also set
`SMTP_COMPOSE_HOST` to the relay hostname, or remove it to use `SMTP_HOST`.
`SMTP_PORT` defaults to `587` when unset in the application, and the transport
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

### Local SMTP with Mailpit

Mailpit captures email without forwarding it. It is not part of the default
Compose stack; enable it with the `mail` profile.

The example `.env` already supplies the Mailpit settings (`SMTP_HOST=localhost`
for a host-run API and `SMTP_COMPOSE_HOST=mailpit` for Compose,
`SMTP_PORT=1025`, `SMTP_SECURE=false`, and `SMTP_FROM=sender@example.test`).
Leave `SMTP_USER` and `SMTP_PASSWORD` blank. To capture invitations, change
only the driver:

```env
MAIL_DRIVER=smtp
```

Then start the stack with the `mail` profile:

```bash
docker compose --profile mail up -d
```

`mailpit-certs` automatically generates a certificate for `mailpit` and
`localhost`. Its private key stays in the `mailpit-tls` volume, mounted only
by the certificate helper and Mailpit. The helper reuses a valid certificate
and renews it during startup when it expires within a day. `caddy-ca` adds
the public Mailpit certificate to Caddy's root CA for the containerized API;
no manual OpenSSL command or private-key export is needed. If the API was
already running, run `docker compose up -d --no-deps --force-recreate app` so
it reads the new settings and trust bundle.

For a host-run app, start only the local mail and certificate services, then
export the public trust bundle before starting Node:

```bash
docker compose --profile mail up -d mailpit caddy-ca
docker compose wait caddy-ca
```

```bash
mkdir -p .mailpit
docker compose cp caddy-ca:/out/root.crt .mailpit/ca-bundle.crt
export NODE_EXTRA_CA_CERTS="$PWD/.mailpit/ca-bundle.crt"
```

Repeat the bundle export and restart the API after certificate renewal or
volume recreation. If Mailpit's certificate has renewed, recreate Mailpit and
the API so both processes load the updated certificates.

Invite a test address, then inspect the captured invitation at
<http://127.0.0.1:8025>. Both published Mailpit ports are loopback-only, and
SMTP requires STARTTLS with certificate verification enabled. Leave
`MAIL_DRIVER=log` when not testing delivery, or set it blank to keep jobs
queued: starting Mailpit does not automatically enable email sending.

## 3. Encryption Keys Configuration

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

## 4. OIDC Signing Keys Configuration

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

Never commit this file. See [OIDC-KEY-ROTATION.md](../OIDC-KEY-ROTATION.md) for
production provisioning and rotation.
