import { randomUUID } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import { DataSource, QueryRunner } from 'typeorm';

import {
  CredentialExchange,
  ExchangeCleanupState,
} from './credential-exchange.entity';
import { CredentialExchangeRepository } from './credential-exchange.repository';

describe('credential exchange cleanup state (integration)', () => {
  const schema = `exchange_repo_${randomUUID().replaceAll('-', '')}`;
  const source = new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    entities: [CredentialExchange],
    synchronize: false,
  });
  let runner: QueryRunner;
  let repository: CredentialExchangeRepository;

  beforeAll(async () => {
    await source.initialize();
    runner = source.createQueryRunner();
    await runner.connect();
    await runner.query(`CREATE SCHEMA "${schema}"`);
    await runner.query(`SET search_path TO "${schema}"`);
    await runner.query(`
      CREATE TABLE credential_exchange (
        id uuid PRIMARY KEY,
        tenant_id uuid NOT NULL,
        connector_id uuid NOT NULL,
        connection_id uuid,
        role varchar(16) NOT NULL,
        protocol varchar(32) NOT NULL,
        format varchar(32) NOT NULL,
        state varchar(32) NOT NULL,
        external_id varchar(255),
        cleanup_state varchar(32),
        issue_submission varchar(32) NOT NULL,
        issue_operation_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    repository = new CredentialExchangeRepository(
      source.getRepository(CredentialExchange),
    );
  });

  beforeEach(async () => {
    await runner.startTransaction();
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

  it('scopes updates, preserves completion, and rolls back with the caller', async () => {
    const tenantId = randomUUID();
    const connectorId = randomUUID();
    const issuerId = randomUUID();
    const holderId = randomUUID();
    const externalId = randomUUID();
    await runner.query(
      `INSERT INTO credential_exchange
        (id, tenant_id, connector_id, role, protocol, format, state,
         external_id, issue_submission)
       VALUES ($1, $3, $4, 'issuer', 'didcomm-v1', 'anoncreds', 'done', $5, 'not-submitted'),
              ($2, $3, $4, 'holder', 'didcomm-v1', 'anoncreds', 'done', $5, 'not-submitted')`,
      [issuerId, holderId, tenantId, connectorId, externalId],
    );

    for (const [tenant, connector, id, external] of [
      [randomUUID(), connectorId, issuerId, externalId],
      [tenantId, randomUUID(), issuerId, externalId],
      [tenantId, connectorId, issuerId, randomUUID()],
      [tenantId, connectorId, holderId, externalId],
    ]) {
      await expect(
        repository.setCleanupState(
          tenant,
          connector,
          id,
          external,
          ExchangeCleanupState.PENDING,
          runner.manager,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    }

    await runner.query('SAVEPOINT before_cleanup');
    for (const state of [
      ExchangeCleanupState.PENDING,
      ExchangeCleanupState.ATTENTION_REQUIRED,
      ExchangeCleanupState.COMPLETED,
      ExchangeCleanupState.PENDING,
    ]) {
      await repository.setCleanupState(
        tenantId,
        connectorId,
        issuerId,
        externalId,
        state,
        runner.manager,
      );
    }
    expect(
      await runner.query(
        'SELECT cleanup_state FROM credential_exchange WHERE id = $1',
        [issuerId],
      ),
    ).toEqual([{ cleanup_state: ExchangeCleanupState.COMPLETED }]);

    await runner.query('ROLLBACK TO SAVEPOINT before_cleanup');
    expect(
      await runner.query(
        'SELECT cleanup_state FROM credential_exchange WHERE id = $1',
        [issuerId],
      ),
    ).toEqual([{ cleanup_state: null }]);
  });
});
