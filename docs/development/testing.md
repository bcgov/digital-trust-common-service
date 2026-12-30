# Testing

Run unit, integration and end-to-end tests and use the shared test helpers.

Back to the [developer guide](../DEVELOPER.md).

Use the npm scripts below rather than invoking Jest directly. They start Node
with `--experimental-vm-modules` so Jest can load ESM dependencies that use
`import.meta` without transpiling them to CommonJS.

## Run Unit Tests

```bash
# All tests
npm run test

# Watch mode
npm run test:watch

# With coverage
npm run test:cov
```

Unit tests are named `*.spec.ts` and co-located under `src/` in `apps/` or `libs/`.

## Run Integration Tests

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

## Run E2E Tests

```bash
npm run test:e2e
```

Requires database to be running. Typically used in CI/CD pipelines.

## Test Helpers

`@app/credential-ports` exports shared test doubles and fixtures for use in
any of the tiers above:

- `MockAdapter` — a functional in-memory `AgentAdapter` test double.
  Unlike the fail-closed `StubAdapter` (always rejects with
  `NotImplementedException`), it can run in `success`, `delayed`, or
  `failure` mode, persists state in memory, and records every call via
  `getCalls()`/`reset()`:

  ```ts
  import { ConnectorUnavailableError, MockAdapter } from '@app/credential-ports';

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
