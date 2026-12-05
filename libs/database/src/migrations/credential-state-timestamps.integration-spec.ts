import { randomUUID } from 'node:crypto';

import { DataSource, QueryRunner } from 'typeorm';

import { AddCredentialStateTimestampsCheck1796416335422 } from './000049_add-credential-state-timestamps-check';

describe('credential state timestamps migration', () => {
  const schema = `credential_ts_${randomUUID().replaceAll('-', '')}`;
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
  const migration = new AddCredentialStateTimestampsCheck1796416335422();
  const updatedAt = '2026-01-02T03:04:05.000Z';
  const issuedAt = '2025-06-01T00:00:00.000Z';

  beforeAll(async () => {
    await source.initialize();
    runner = source.createQueryRunner();
    await runner.connect();
    await runner.query(`CREATE SCHEMA "${schema}"`);
    await runner.query(`SET search_path TO "${schema}"`);
    await runner.query(`CREATE TABLE credential (
      id INTEGER PRIMARY KEY,
      state TEXT NOT NULL,
      issued_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL
    )`);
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

  it('backfills legacy rows from updated_at before enforcing the constraint', async () => {
    await runner.query(
      `INSERT INTO credential VALUES
        (1, 'offered', NULL, NULL, $1),
        (2, 'issued', NULL, NULL, $1),
        (3, 'revoked', NULL, NULL, $1),
        (4, 'revoked', $2, NULL, $1)`,
      [updatedAt, issuedAt],
    );

    await migration.up(runner);

    const rows = (await runner.query(
      'SELECT id, issued_at, revoked_at FROM credential ORDER BY id',
    )) as { id: number; issued_at: Date | null; revoked_at: Date | null }[];
    expect(
      rows.map((row) => ({
        id: row.id,
        issued_at: row.issued_at?.toISOString() ?? null,
        revoked_at: row.revoked_at?.toISOString() ?? null,
      })),
    ).toEqual([
      { id: 1, issued_at: null, revoked_at: null },
      { id: 2, issued_at: updatedAt, revoked_at: null },
      { id: 3, issued_at: updatedAt, revoked_at: updatedAt },
      { id: 4, issued_at: issuedAt, revoked_at: updatedAt },
    ]);

    await expect(
      runner.query(
        `INSERT INTO credential VALUES (5, 'issued', NULL, NULL, $1)`,
        [updatedAt],
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'chk_credential_state_timestamps',
    });
  });
});
