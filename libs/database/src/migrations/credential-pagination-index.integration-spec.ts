import { randomUUID } from 'node:crypto';

import { DataSource, QueryRunner } from 'typeorm';

import { AddCredentialTenantCreatedIndex1796152524112 } from './000048_add-credential-tenant-created-index';

describe('credential pagination index migration', () => {
  const source = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    synchronize: false,
  });
  let runner: QueryRunner;

  beforeAll(async () => {
    await source.initialize();
    runner = source.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    await runner.query(`
      CREATE TEMP TABLE credential (
        tenant_id uuid NOT NULL,
        created_at timestamptz NOT NULL,
        id uuid NOT NULL
      )
    `);
  });

  afterAll(async () => {
    if (runner?.isTransactionActive) await runner.rollbackTransaction();
    if (runner && !runner.isReleased) await runner.release();
    if (source.isInitialized) await source.destroy();
  });

  it('supports ordered tenant keyset scans and removes the index on rollback', async () => {
    const migration = new AddCredentialTenantCreatedIndex1796152524112();
    await migration.up(runner);
    await runner.query('SET LOCAL enable_seqscan = off');
    await runner.query('SET LOCAL enable_bitmapscan = off');

    const plan = (await runner.query(
      `EXPLAIN SELECT id FROM credential
       WHERE tenant_id = $1 AND (created_at, id) < ($2::timestamptz, $3::uuid)
       ORDER BY created_at DESC, id DESC LIMIT 20`,
      [randomUUID(), '2026-01-01T00:00:00.123456Z', randomUUID()],
    )) as Array<{ 'QUERY PLAN': string }>;
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');
    expect(text).toContain('idx_credential_tenant_created_id');
    expect(text).toContain('Index Cond:');
    expect(text).toContain('tenant_id');
    expect(text).toContain('ROW(created_at, id)');
    expect(text).not.toContain('Sort');

    await migration.down(runner);
    const result = (await runner.query(
      `SELECT to_regclass('pg_temp.idx_credential_tenant_created_id') AS index_name`,
    )) as Array<{ index_name: string | null }>;
    expect(result[0].index_name).toBeNull();
  });
});
