# Developer Guide - Digital Credential Common Service

Use this guide to get the API and UI running locally. Detailed configuration
and feature-specific setup lives in the linked guides below.

## Prerequisites

- Node.js 24.15 or later in the 24.x line (or install the pinned toolchain with mise)
- Docker Compose v2

## Quick start

From the repository root, install the API dependencies and create the local
configuration files. Copy the example files only if you do not already have
local versions:

```bash
# Optional, if you use mise:
mise install
npm ci
cp .env.example .env
cp apps/ui/.env.example apps/ui/.env
```

If `config/oidc-keys.json` does not exist, generate it once:

```bash
node scripts/generate-oidc-keys.mjs config/oidc-keys.json
```

Start the backend and its local dependencies:

```bash
docker compose up -d
```

Compose starts PostgreSQL, Keycloak and Caddy, applies migrations, loads
development seed data, and runs the API. The example environment uses
`MAIL_DRIVER=log`; email is not sent unless you opt into
[local SMTP with Mailpit](development/configuration.md#local-smtp-with-mailpit).

Run the UI's Vite dev server in a second terminal:

```bash
cd apps/ui
npm ci
npm run dev
```

Open <http://localhost:5173>. The UI defaults to mock authentication and
fixtures. To exercise the API with real OIDC sign-in, set `VITE_AUTH_MODE=oidc`
in `apps/ui/.env`, trust the local Caddy certificate, and use
<https://app.localhost>; see [Local HTTPS and sign-in](development/local-https-and-sign-in.md).

Stop the stack with `docker compose down`. To inspect API logs, run
`docker compose logs -f app`.

## Everyday commands

Run these from the repository root:

| Task | Command |
| --- | --- |
| Unit tests | `npm test` |
| Lint | `npm run lint:ci` |
| Build | `npm run build` |
| Apply migrations | `npm run build && npm run migrate:up` |
| Load development seed | `npm run seed` |

The UI has its own dependencies and checks; see [UI development](development/ui-development.md).

## Further guides

- [Configuration](development/configuration.md) — environment variables, encryption and OIDC keys, database SSL and SMTP.
- [Local HTTPS and sign-in](development/local-https-and-sign-in.md) — Caddy, Keycloak, certificate trust and real OIDC login.
- [UI development](development/ui-development.md) — standalone UI setup, auth modes and checks.
- [Database](development/database.md) — migrations, seed data and audit log partitions.
- [Testing](development/testing.md) — unit, integration and end-to-end testing.
- [Local observability](development/observability.md) — run Grafana, Loki, Tempo and Mimir locally.
- [API](development/api.md) — API clients, rate limits, errors, CORS and health endpoints.
- [Authorization](development/authorization.md) — scopes, role overrides, tenant guards and JWT audience.
- [Credential workflows](development/credential-workflows.md) — credential definitions, issuance profiles and presentations.
- [Hosted environments](development/hosted-environments.md) — bootstrap and API client tokens.

## Credential registration failed

This stable problem-type URI is used in credential-registration error responses:
`https://github.com/bcgov/digital-trust-common-service/blob/main/docs/DEVELOPER.md#credential-registration-failed`.
See [Credential registration failed](development/credential-workflows.md#credential-registration-failed)
for the full response contract and remediation guidance.

## Additional Resources

- [NestJS Documentation](https://docs.nestjs.com/)
- [TypeORM Documentation](https://typeorm.io/)
- [Docker Documentation](https://docs.docker.com/)
- Project Architecture: See `docs/ARCHITECTURE.md`
