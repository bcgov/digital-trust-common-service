import { randomUUID } from 'node:crypto';

import { DataSource, QueryRunner } from 'typeorm';

import { AddCredentialExchangeCleanupState1798062588657 } from './000056_add-credential-exchange-cleanup-state';

describe('credential exchange cleanup state migration', () => {
  const schema = `exchange_cleanup_${randomUUID().replaceAll('-', '')}`;
  const source = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    synchronize: false,
  });
  const migration = new AddCredentialExchangeCleanupState1798062588657();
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
    await runner.query(
      'CREATE TABLE credential_exchange (id integer PRIMARY KEY)',
    );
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

  it('preserves existing rows and restricts cleanup states', async () => {
    await runner.query('INSERT INTO credential_exchange (id) VALUES (1), (2)');
    await migration.up(runner);
    expect(
      await runner.query(
        'SELECT cleanup_state FROM credential_exchange ORDER BY id',
      ),
    ).toEqual([{ cleanup_state: null }, { cleanup_state: null }]);

    for (const state of ['pending', 'attention-required', 'completed']) {
      await runner.query(
        'UPDATE credential_exchange SET cleanup_state = $1 WHERE id = 1',
        [state],
      );
    }
    await runner.query('SAVEPOINT invalid_state');
    await expect(
      runner.query(
        "UPDATE credential_exchange SET cleanup_state = 'unknown' WHERE id = 1",
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'chk_credential_exchange_cleanup_state',
    });
    await runner.query('ROLLBACK TO SAVEPOINT invalid_state');
    await runner.query('UPDATE credential_exchange SET cleanup_state = NULL');
    await migration.down(runner);
    expect(
      await runner.query('SELECT id FROM credential_exchange ORDER BY id'),
    ).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it('refuses to discard recorded cleanup state on rollback', async () => {
    await migration.up(runner);
    await runner.query(
      "INSERT INTO credential_exchange (id, cleanup_state) VALUES (1, 'pending')",
    );
    await expect(migration.down(runner)).rejects.toThrow(
      'Cannot remove credential exchange cleanup state without losing data',
    );
  });
});
