import { DataSource, QueryRunner } from 'typeorm';

import { CutOverCredentialDefinitionIdentities1797456127811 } from './000055_cut-over-credential-definition-identities';

describe('credential definition identity cutover migration', () => {
  const source = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    synchronize: false,
  });
  const migration = new CutOverCredentialDefinitionIdentities1797456127811();
  let runner: QueryRunner;

  beforeAll(async () => {
    await source.initialize();
    runner = source.createQueryRunner();
    await runner.connect();
  });

  beforeEach(async () => {
    await runner.startTransaction();
    await runner.query(`
      CREATE TEMP TABLE credential_definition (
        id integer PRIMARY KEY,
        tenant_id text NOT NULL,
        format text NOT NULL,
        registration_state text NOT NULL,
        is_active boolean NOT NULL DEFAULT true,
        external_id text,
        issuer_id text,
        schema_id text,
        cred_def_id text,
        registration jsonb
      ) ON COMMIT DROP
    `);
    await runner.query(`
      CREATE INDEX idx_credential_definition_external_id
      ON credential_definition (external_id)
    `);
  });

  afterEach(async () => {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
  });

  afterAll(async () => {
    if (runner && !runner.isReleased) await runner.release();
    if (source.isInitialized) await source.destroy();
  });

  it('reconciles confirmed IDs, retains provisional progress, and restores legacy fields on rollback', async () => {
    const confirmed = {
      issuerId: 'issuer',
      schema: { id: 'schema', state: 'finished', jobId: 'schema-job' },
      definition: { id: 'definition', state: 'finished' },
    };
    const pending = {
      issuerId: 'issuer',
      schema: { id: 'provisional', state: 'wait', jobId: 'job' },
      definition: {},
    };
    await runner.query(
      `INSERT INTO credential_definition
       (id, tenant_id, format, registration_state, external_id, registration)
       VALUES (1, 'one', 'anoncreds', 'ready', 'definition', $1),
              (2, 'one', 'anoncreds', 'pending', NULL, $2)`,
      [JSON.stringify(confirmed), JSON.stringify(pending)],
    );
    await migration.up(runner);
    const rows: unknown = await runner.query(`
      SELECT issuer_id, schema_id, cred_def_id, registration
      FROM credential_definition ORDER BY id
    `);
    expect(rows).toEqual([
      {
        issuer_id: 'issuer',
        schema_id: 'schema',
        cred_def_id: 'definition',
        registration: {
          schema: { state: 'finished', jobId: 'schema-job' },
          definition: { state: 'finished' },
        },
      },
      {
        issuer_id: 'issuer',
        schema_id: null,
        cred_def_id: null,
        registration: {
          schema: { id: 'provisional', state: 'wait', jobId: 'job' },
          definition: {},
        },
      },
    ]);
    await migration.down(runner);
    const restored: unknown = await runner.query(
      'SELECT external_id, registration FROM credential_definition WHERE id = 1',
    );
    expect(restored).toEqual([
      { external_id: 'definition', registration: confirmed },
    ]);
  });

  it('stops on an incomplete ready identity', async () => {
    await runner.query(`
      INSERT INTO credential_definition
        (id, tenant_id, format, registration_state, issuer_id, schema_id, cred_def_id)
      VALUES (1, 'one', 'anoncreds', 'ready', E'\\t', 'schema', 'definition')
    `);
    await expect(migration.up(runner)).rejects.toThrow(
      'operator reconciliation',
    );
  });

  it('stops on duplicate active identities in the same tenant', async () => {
    await runner.query(`
      INSERT INTO credential_definition
        (id, tenant_id, format, registration_state, issuer_id, schema_id, cred_def_id)
      VALUES (1, 'one', 'anoncreds', 'ready', 'issuer', 'schema', 'definition'),
             (2, 'one', 'anoncreds', 'ready', 'issuer', 'schema', 'definition')
    `);
    await expect(migration.up(runner)).rejects.toThrow('Duplicate active');
  });

  it('allows the same ID in different tenants but rejects same-tenant duplicates after cutover', async () => {
    await runner.query(`
      INSERT INTO credential_definition
        (id, tenant_id, format, registration_state, issuer_id, schema_id, cred_def_id)
      VALUES (1, 'one', 'anoncreds', 'ready', 'issuer', 'schema', 'definition'),
             (2, 'two', 'anoncreds', 'ready', 'issuer', 'schema', 'definition')
    `);
    await migration.up(runner);
    await expect(
      runner.query(`
        INSERT INTO credential_definition
          (id, tenant_id, format, registration_state, issuer_id, schema_id, cred_def_id)
        VALUES (3, 'one', 'anoncreds', 'ready', 'issuer', 'schema', 'definition')
      `),
    ).rejects.toThrow();
  });
});
