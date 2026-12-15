import { DataSource, QueryRunner } from 'typeorm';

import { AddCredentialDefinitionIdentityColumns1797287408482 } from './000053_add-credential-definition-identity-columns';

describe('credential definition identity columns migration', () => {
  const source = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    synchronize: false,
  });
  const migration = new AddCredentialDefinitionIdentityColumns1797287408482();
  let runner: QueryRunner;

  beforeAll(async () => {
    await source.initialize();
    runner = source.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    await runner.query(`
      CREATE TEMP TABLE credential_definition (
        id integer PRIMARY KEY,
        format text NOT NULL,
        external_id text,
        registration jsonb
      )
    `);
  });

  afterAll(async () => {
    if (runner?.isTransactionActive) await runner.rollbackTransaction();
    if (runner && !runner.isReleased) await runner.release();
    if (source.isInitialized) await source.destroy();
  });

  it('backfills confirmed identities without changing existing registration data', async () => {
    const confirmed = {
      issuerId: 'did:example:issuer',
      schema: { id: 'schema-id', state: 'finished' },
      definition: { id: 'cred-def-id', state: 'finished' },
    };
    const pending = {
      issuerId: 'did:example:issuer',
      schema: { id: 'provisional-schema', state: 'wait', jobId: 'job' },
      definition: { id: 'provisional-definition', state: 'wait' },
    };
    const invalid = {
      issuerId: true,
      schema: { id: { invalid: true }, state: 'finished' },
      definition: { id: '  ', state: 'finished' },
    };
    await runner.query(
      `INSERT INTO credential_definition (id, format, external_id, registration)
       VALUES
         (1, 'anoncreds', 'cred-def-id', $1),
         (2, 'anoncreds', NULL, $2),
         (3, 'anoncreds', 'seed-fake-id', NULL),
         (4, 'mdl', 'legacy-id', $1),
         (5, 'anoncreds', 'different-id', $1),
         (6, 'anoncreds', '  ', $3)`,
      [
        JSON.stringify(confirmed),
        JSON.stringify(pending),
        JSON.stringify(invalid),
      ],
    );

    await migration.up(runner);
    const rows: unknown = await runner.query(`
      SELECT id, issuer_id, schema_id, cred_def_id, external_id, registration
      FROM credential_definition ORDER BY id
    `);
    expect(rows).toEqual([
      {
        id: 1,
        issuer_id: 'did:example:issuer',
        schema_id: 'schema-id',
        cred_def_id: 'cred-def-id',
        external_id: 'cred-def-id',
        registration: confirmed,
      },
      {
        id: 2,
        issuer_id: 'did:example:issuer',
        schema_id: null,
        cred_def_id: null,
        external_id: null,
        registration: pending,
      },
      {
        id: 3,
        issuer_id: null,
        schema_id: null,
        cred_def_id: null,
        external_id: 'seed-fake-id',
        registration: null,
      },
      {
        id: 4,
        issuer_id: null,
        schema_id: null,
        cred_def_id: null,
        external_id: 'legacy-id',
        registration: confirmed,
      },
      {
        id: 5,
        issuer_id: 'did:example:issuer',
        schema_id: 'schema-id',
        cred_def_id: null,
        external_id: 'different-id',
        registration: confirmed,
      },
      {
        id: 6,
        issuer_id: null,
        schema_id: null,
        cred_def_id: null,
        external_id: '  ',
        registration: invalid,
      },
    ]);

    await runner.query(
      `INSERT INTO credential_definition (id, format, external_id)
       VALUES (7, 'anoncreds', 'legacy-writer')`,
    );
    const legacyRow: unknown = await runner.query(
      `SELECT issuer_id, schema_id, cred_def_id
       FROM credential_definition WHERE id = 7`,
    );
    expect(legacyRow).toEqual([
      { issuer_id: null, schema_id: null, cred_def_id: null },
    ]);

    await migration.down(runner);
    const remainingColumns: unknown = await runner.query(`
      SELECT attname FROM pg_attribute
      WHERE attrelid = 'pg_temp.credential_definition'::regclass
        AND attname IN ('issuer_id', 'schema_id', 'cred_def_id')
        AND NOT attisdropped
    `);
    expect(remainingColumns).toEqual([]);
    const restored: unknown = await runner.query(
      `SELECT external_id, registration FROM credential_definition WHERE id = 1`,
    );
    expect(restored).toEqual([
      { external_id: 'cred-def-id', registration: confirmed },
    ]);
  });
});
