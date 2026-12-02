# UI development

Develop the standalone React UI, its checks and project layout.

Back to the [developer guide](../DEVELOPER.md).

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

## Frontend UI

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
[Signing in for real](local-https-and-sign-in.md#signing-in-for-real). That switch is
the only `VITE_*` value that matters: settings that differ between
deployments (the OIDC client id and scopes) are read at runtime from
`/config.json` — `apps/ui/public/config.json` locally, the chart's
`frontend.config.*` when deployed — so one built image serves every
environment.

Checks (mirrored by the `ui` job in CI): `npm run lint`, `npm run format:check`,
`npm test`, `npm run build`. API types are generated from the OpenAPI spec via
`npm run types:spec` (or `types:live` against a running backend). See
`apps/ui/README.md` for structure and conventions.
