# Database

Create and run migrations, load seed data, and maintain audit log partitions.

Back to the [developer guide](../DEVELOPER.md).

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

| Resource | Details |
|----------|---------|
| Tenants | `acme-corp`, `test-org` (active), `suspended-co` (suspended) |
| Users | owner / admin / member per tenant. In `acme-corp` these are unclaimed invitations at the emails of the realm's accounts (see [Signing in for real](local-https-and-sign-in.md#signing-in-for-real)); elsewhere they are placeholders that cannot sign in. Plus `multi-tenant`, active in all three tenants, for the tenant switcher. When `SEED_PLATFORM_OPERATOR_EMAILS` is set, also an owner invitation per listed email in `acme-corp` carrying the platform-operator flag (see [Signing in for real](local-https-and-sign-in.md#signing-in-for-real)) |
| Connectors | Mock Traction endpoint per tenant |
| Credential defs | Person credential, Employee badge (active tenants) |
| Issuance profiles | Published `person-credential/1.0`, draft `employee-badge/1.0` |
| Verification profile | Published `identity-check/1.0` with age predicate |
| OAuth clients | One confidential client per tenant (secret from `SEED_CLIENT_SECRET`; where unset — hosted previews — a random one nothing can replay), plus the public UI client `dtsc-ui` with redirect URIs on `APP_PUBLIC_URL`'s origin |
| Connections | Five states per active tenant |
| Operations | pending, completed, failed per active tenant |

Re-running the seed updates existing rows keyed by slug, email (users), external IDs, and profile name/version — it does not create duplicates. A user row that a real sign-in has claimed keeps its identity and status; the seed only refreshes its role and display name. A listed platform operator is made owner and flagged on every run, claimed or not; nothing else on the row changes.

## Audit log partitions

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

## Migration Failures

```bash
# Check current migration status
docker compose logs migrate

# Rollback to previous migration
npm run migrate:down

# Rebuild and try again
npm run build && npm run migrate:up
```
