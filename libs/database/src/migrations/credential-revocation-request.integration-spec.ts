import { randomUUID } from 'node:crypto';

import { DataSource, QueryRunner } from 'typeorm';

import { AddCredentialRevocationRequest1796840527471 } from './000052_add-credential-revocation-request';

describe('credential revocation request migration', () => {
  const schema = `credential_revoke_${randomUUID().replaceAll('-', '')}`;
  const source = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    synchronize: false,
  });
  const migration = new AddCredentialRevocationRequest1796840527471();
  const requestedAt = '2026-01-02T03:04:05.000Z';
  let runner: QueryRunner;

  beforeAll(async () => {
    await source.initialize();
    runner = source.createQueryRunner();
    await runner.connect();
    await runner.query(`CREATE SCHEMA "${schema}"`);
    await runner.query(`SET search_path TO "${schema}"`);
  });

  beforeEach(async () => {
    await runner.startTransaction();
    await runner.query(`
      CREATE TABLE credential (
        id integer PRIMARY KEY,
        tenant_id uuid NOT NULL,
        state text NOT NULL,
        revoked_at timestamptz,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb
      )
    `);
  });

  afterEach(async () => {
    await runner.rollbackTransaction();
  });

  afterAll(async () => {
    if (runner) {
      try {
        await runner.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await runner.release();
      }
    }
    if (source.isInitialized) await source.destroy();
  });

  it('adds an indexed timestamp and state constraint without altering existing metadata', async () => {
    const tenantId = randomUUID();
    const metadata = { revocation_request: { operation_id: randomUUID() } };
    await runner.query(
      `INSERT INTO credential (id, tenant_id, state, metadata)
       VALUES (1, $1, 'issued', $2), (2, $1, 'offered', '{}'),
              (3, $1, 'revoked', '{}')`,
      [tenantId, JSON.stringify(metadata)],
    );
    await migration.up(runner);
    const rows = (await runner.query(`
      SELECT id, revocation_requested_at, metadata FROM credential ORDER BY id
    `)) as {
      id: number;
      revocation_requested_at: Date | null;
      metadata: Record<string, unknown>;
    }[];
    expect(rows[0]).toEqual({
      id: 1,
      revocation_requested_at: null,
      metadata,
    });

    await runner.query(
      `UPDATE credential SET revocation_requested_at = $1 WHERE id IN (1, 3)`,
      [requestedAt],
    );
    await runner.query('SAVEPOINT constraint_check');
    await expect(
      runner.query(
        'UPDATE credential SET revocation_requested_at = $1 WHERE id = 2',
        [requestedAt],
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'chk_credential_revocation_requested',
    });
    await runner.query('ROLLBACK TO SAVEPOINT constraint_check');
    await expect(
      runner.query(`UPDATE credential SET state = 'expired' WHERE id = 1`),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'chk_credential_revocation_requested',
    });
    await runner.query('ROLLBACK TO SAVEPOINT constraint_check');

    const indexes = (await runner.query(
      'SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = $2',
      [schema, 'idx_credential_tenant_revocation_pending'],
    )) as { indexdef: string }[];
    expect(indexes).toHaveLength(1);
    expect(indexes[0].indexdef).toContain('(tenant_id)');
    expect(indexes[0].indexdef).toContain(
      'revocation_requested_at IS NOT NULL',
    );
    expect(indexes[0].indexdef).toContain('revoked_at IS NULL');
    await runner.query('SET LOCAL enable_seqscan = off');
    const plan = (await runner.query(
      `EXPLAIN SELECT id FROM credential
       WHERE tenant_id = $1 AND revocation_requested_at IS NOT NULL
         AND revoked_at IS NULL`,
      [tenantId],
    )) as { 'QUERY PLAN': string }[];
    expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain(
      'idx_credential_tenant_revocation_pending',
    );

    await runner.query('UPDATE credential SET revocation_requested_at = NULL');
    await migration.down(runner);
    const restored = (await runner.query(
      'SELECT metadata FROM credential WHERE id = 1',
    )) as { metadata: Record<string, unknown> }[];
    expect(restored[0].metadata).toEqual(metadata);
  });

  it('refuses rollback while revocation timestamps exist', async () => {
    await migration.up(runner);
    await runner.query(
      `INSERT INTO credential (id, tenant_id, state, revocation_requested_at)
       VALUES (1, $1, 'issued', $2)`,
      [randomUUID(), requestedAt],
    );
    await expect(migration.down(runner)).rejects.toThrow(
      'Cannot remove credential revocation requests without losing data',
    );
  });
});
