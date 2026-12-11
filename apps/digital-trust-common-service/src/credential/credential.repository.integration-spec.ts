import { randomUUID } from 'node:crypto';

import { AppDataSource } from '@app/database/data-source';
import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource, EntityManager, In } from 'typeorm';

import { AuditLogService } from '../audit-log/audit-log.service';
import {
  DomainAuditEmitInput,
  DomainAuditService,
} from '../audit-log/domain-audit.service';
import { BusinessMetricsService } from '../common/telemetry/business-metrics.service';
import { ConnectorType } from '../connection/connection.entity';
import { Connector } from '../connector/connector.entity';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { Operation, OperationState } from '../operation/operation.entity';
import { OperationRepository } from '../operation/operation.repository';
import { OperationService } from '../operation/operation.service';
import { SEED_ENTITIES } from '../seed/seed.constants';
import { Tenant } from '../tenant/tenant.entity';
import { TenantRepository } from '../tenant/tenant.repository';
import { TenantService } from '../tenant/tenant.service';

import { CredentialRevokeIdempotency } from './credential-revoke-idempotency.entity';
import { CredentialRevokeIdempotencyRepository } from './credential-revoke-idempotency.repository';
import { CredentialRevokeService } from './credential-revoke.service';
import { Credential, CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';

describe('Credential revocation batching (integration)', () => {
  let dataSource: DataSource;
  let repository: CredentialRepository;
  let tenantA: Tenant;
  let tenantB: Tenant;
  let credentialsA: Credential[];
  let credentialB: Credential;

  const createRevokeModule = async () => {
    const tenants = new TenantRepository(dataSource.getRepository(Tenant));
    const findTenant = jest.fn(async (id: string, manager: EntityManager) => {
      expect(manager.queryRunner?.isTransactionActive).toBe(true);
      const tenant = await tenants.findById(id, manager);
      if (!tenant) throw new NotFoundException('Tenant not found');
      return tenant;
    });
    const metrics = jest.fn();
    const emit = jest
      .fn<Promise<void>, [DomainAuditEmitInput, EntityManager]>()
      .mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        CredentialRevokeService,
        OperationService,
        { provide: CredentialRepository, useValue: repository },
        {
          provide: CredentialRevokeIdempotencyRepository,
          useValue: new CredentialRevokeIdempotencyRepository(
            dataSource.getRepository(CredentialRevokeIdempotency),
          ),
        },
        {
          provide: OperationRepository,
          useValue: new OperationRepository(
            dataSource.getRepository(Operation),
          ),
        },
        { provide: TenantService, useValue: { findById: findTenant } },
        {
          provide: BusinessMetricsService,
          useValue: { recordCredentialOperation: metrics },
        },
        { provide: AuditLogService, useValue: {} },
        { provide: DomainAuditService, useValue: { emit } },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();
    return { module, findTenant, metrics, emit };
  };

  beforeAll(async () => {
    dataSource = new DataSource({
      ...AppDataSource.options,
      entities: [...SEED_ENTITIES, Credential, CredentialRevokeIdempotency],
    });
    await dataSource.initialize();
    await dataSource.runMigrations();
    repository = new CredentialRepository(dataSource.getRepository(Credential));

    const tenants = dataSource.getRepository(Tenant);
    [tenantA, tenantB] = await tenants.save(
      ['a', 'b'].map((label) =>
        tenants.create({
          name: `Bulk lock ${label}`,
          slug: `bulk-lock-${label}-${randomUUID()}`,
        }),
      ),
    );

    const connectors = dataSource.getRepository(Connector);
    const [connectorA, connectorB] = await connectors.save(
      [tenantA, tenantB].map((tenant) =>
        connectors.create({
          tenantId: tenant.id,
          connectorType: ConnectorType.TRACTION,
          credentialsEncrypted: Buffer.from('fixture'),
          endpointUrl: 'https://connector.example.test',
          active: true,
          keyVersion: 1,
        }),
      ),
    );
    const operations = dataSource.getRepository(Operation);
    const [operationA, operationB] = await operations.save(
      [tenantA, tenantB].map((tenant) =>
        operations.create({
          tenantId: tenant.id,
          type: 'credential.offer',
          state: OperationState.PENDING,
          request: { method: 'POST', path: '/test', body: {} },
          expiresAt: new Date(Date.now() + 60_000),
        }),
      ),
    );
    const credentialRows = dataSource.getRepository(Credential);
    [credentialsA, credentialB] = [
      await credentialRows.save(
        [0, 1].map(() =>
          credentialRows.create({
            tenantId: tenantA.id,
            connectorId: connectorA.id,
            operationId: operationA.id,
            format: CredentialDefinitionFormat.ANONCREDS,
            state: CredentialState.OFFERED,
          }),
        ),
      ),
      await credentialRows.save(
        credentialRows.create({
          tenantId: tenantB.id,
          connectorId: connectorB.id,
          operationId: operationB.id,
          format: CredentialDefinitionFormat.ANONCREDS,
          state: CredentialState.OFFERED,
        }),
      ),
    ];
  }, 30_000);

  afterAll(async () => {
    if (!dataSource?.isInitialized) return;
    const tenantIds = [tenantA?.id, tenantB?.id].filter(
      (id): id is string => id !== undefined,
    );
    try {
      if (tenantIds.length > 0) {
        await dataSource
          .getRepository(CredentialRevokeIdempotency)
          .delete({ tenantId: In(tenantIds) });
        await dataSource
          .getRepository(Credential)
          .delete({ tenantId: In(tenantIds) });
        await dataSource
          .getRepository(Operation)
          .delete({ tenantId: In(tenantIds) });
        await dataSource
          .getRepository(Connector)
          .delete({ tenantId: In(tenantIds) });
        await dataSource.getRepository(Tenant).delete({ id: In(tenantIds) });
      }
    } finally {
      await dataSource.destroy();
    }
  });

  it('locks 500 IDs in one ordered query and excludes missing and other-tenant IDs', async () => {
    await dataSource.transaction(async (manager) => {
      const query = jest.spyOn(manager.queryRunner!, 'query');
      try {
        const ids = [
          credentialsA[1].id.toUpperCase(),
          credentialB.id,
          ...Array.from({ length: 497 }, () => randomUUID()),
          credentialsA[0].id,
        ];
        const rows = await repository.findByIdsForTenantForUpdate(
          ids,
          tenantA.id,
          manager,
        );

        expect(rows.map((row) => row.id)).toEqual(
          credentialsA.map((row) => row.id).sort(),
        );
        expect(query).toHaveBeenCalledTimes(1);
        expect(query.mock.calls[0][0]).toMatch(/ORDER BY .* FOR UPDATE$/i);
      } finally {
        query.mockRestore();
      }
    });
  });

  it('holds row locks until commit without locking other tenants', async () => {
    const first = dataSource.createQueryRunner();
    const second = dataSource.createQueryRunner();
    await first.connect();
    await second.connect();
    await first.startTransaction();
    await second.startTransaction();
    try {
      await repository.findByIdsForTenantForUpdate(
        [credentialsA[0].id],
        tenantA.id,
        first.manager,
      );
      await second.query("SET LOCAL lock_timeout = '250ms'");
      await expect(
        repository.findByIdsForTenantForUpdate(
          [credentialsA[1].id],
          tenantA.id,
          second.manager,
        ),
      ).resolves.toHaveLength(1);
      await expect(
        repository.findByIdsForTenantForUpdate(
          [credentialB.id],
          tenantB.id,
          second.manager,
        ),
      ).resolves.toHaveLength(1);
      await expect(
        repository.findByIdsForTenantForUpdate(
          [credentialsA[0].id],
          tenantA.id,
          second.manager,
        ),
      ).rejects.toMatchObject({ driverError: { code: '55P03' } });
    } finally {
      await second.rollbackTransaction();
      await first.rollbackTransaction();
      await second.release();
      await first.release();
    }
  });

  it('handles concurrent batches with reversed ID order', async () => {
    const runners = [
      dataSource.createQueryRunner(),
      dataSource.createQueryRunner(),
    ];
    try {
      for (const runner of runners) {
        await runner.connect();
        await runner.startTransaction();
        await runner.query("SET LOCAL lock_timeout = '2s'");
      }
      const ids = credentialsA.map((row) => row.id);
      const results = await Promise.all(
        runners.map(async (runner, index) => {
          const rows = await repository.findByIdsForTenantForUpdate(
            index === 0 ? ids : [...ids].reverse(),
            tenantA.id,
            runner.manager,
          );
          await runner.commitTransaction();
          return rows.map((row) => row.id);
        }),
      );
      expect(results).toEqual([[...ids].sort(), [...ids].sort()]);
    } finally {
      for (const runner of runners) {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
      }
    }
  });

  it('rejects bulk marks containing another tenant and rolls back matching rows', async () => {
    const rows = dataSource.getRepository(Credential);
    const own = {
      ...credentialsA[0],
      metadata: { revocation_request: { operation_id: randomUUID() } },
    } as Credential;
    const other = {
      ...credentialB,
      metadata: { revocation_request: { operation_id: randomUUID() } },
    } as Credential;
    await rows.update(
      { id: credentialsA[0].id, tenantId: tenantA.id },
      { state: CredentialState.ISSUED, issuedAt: new Date() },
    );
    try {
      await expect(
        dataSource.transaction((manager) =>
          repository.saveRevocationMarks(
            tenantA.id,
            [own, other],
            new Date(),
            manager,
          ),
        ),
      ).rejects.toThrow(
        'Failed to update all tenant credential revocation marks',
      );
      for (const [id, tenantId] of [
        [credentialsA[0].id, tenantA.id],
        [credentialB.id, tenantB.id],
      ]) {
        expect(await rows.findOneByOrFail({ id, tenantId })).toMatchObject({
          revocationRequestedAt: null,
          metadata: {},
        });
      }
    } finally {
      await rows.update(
        { id: credentialsA[0].id, tenantId: tenantA.id },
        { state: CredentialState.OFFERED, issuedAt: null },
      );
    }
  });

  it('never overwrites an existing operation during bulk insertion', async () => {
    const { module } = await createRevokeModule();
    const existing = await dataSource.getRepository(Operation).findOneByOrFail({
      id: credentialB.operationId,
      tenantId: tenantB.id,
    });
    try {
      const operations = module.get(OperationService);
      await expect(
        dataSource.transaction(async (manager) => {
          const context = await operations.getTenantContext(
            tenantA.id,
            manager,
          );
          await operations.createTerminalOperations(
            [
              {
                id: existing.id,
                tenantId: tenantA.id,
                type: 'credential.revoke',
                state: OperationState.FAILED,
                request: { method: 'POST', path: '/test', body: {} },
                result: { code: 'FAILED', message: 'Failed' },
              },
            ],
            existing.createdAt,
            context,
          );
        }),
      ).rejects.toMatchObject({ driverError: { code: '23505' } });
      expect(
        await dataSource.getRepository(Operation).findOneByOrFail({
          id: existing.id,
          tenantId: tenantB.id,
        }),
      ).toMatchObject({ state: existing.state, request: existing.request });
    } finally {
      await module.close();
    }
  });

  it('uses one tenant lookup for a 500-item batch and none on replay', async () => {
    await dataSource.getRepository(Tenant).update(tenantA.id, {
      config: {
        operation_ttl: {
          pending_stale: '2h',
          completed_unviewed: '10h',
          failed_unviewed: '3d',
        },
      },
    });
    await dataSource.getRepository(Credential).update(
      { id: credentialsA[0].id, tenantId: tenantA.id },
      {
        state: CredentialState.ISSUED,
        issuedAt: new Date(),
        externalId: 'external-credential',
      },
    );
    const { module, findTenant, metrics, emit } = await createRevokeModule();

    try {
      const service = module.get(CredentialRevokeService);
      const ids = [
        credentialsA[0].id,
        credentialsA[1].id,
        credentialB.id,
        ...Array.from({ length: 497 }, () => randomUUID()),
      ];
      const key = randomUUID();
      const tenantId = tenantA.id.toUpperCase();
      const runner = dataSource.createQueryRunner();
      const query = jest.spyOn(runner, 'query');
      const createRunner = jest
        .spyOn(dataSource, 'createQueryRunner')
        .mockReturnValueOnce(runner);
      const before = Date.now();
      const response = await service.revoke(tenantId, ids, key);
      const after = Date.now();
      createRunner.mockRestore();
      expect(query.mock.calls.length).toBeLessThan(20);
      const replay = await service.revoke(tenantId, ids, key);

      expect(replay).toEqual(response);
      expect(findTenant).toHaveBeenCalledTimes(1);
      expect(response.body.result).toMatchObject({
        total: 500,
        completed: 1,
        failed: 499,
      });
      const operations = await dataSource.getRepository(Operation).find({
        where: { tenantId: tenantA.id, batchId: response.body.id },
      });
      expect(operations).toHaveLength(500);
      expect(
        operations.filter(
          (operation) => operation.state === OperationState.COMPLETED,
        ),
      ).toHaveLength(1);
      expect(
        operations.filter(
          (operation) => operation.state === OperationState.FAILED,
        ),
      ).toHaveLength(499);
      for (const operation of operations) {
        const ttl =
          operation.state === OperationState.COMPLETED
            ? 10 * 60 * 60 * 1000
            : 3 * 24 * 60 * 60 * 1000;
        expect(operation.expiresAt.getTime()).toBeGreaterThanOrEqual(
          before + ttl,
        );
        expect(operation.expiresAt.getTime()).toBeLessThanOrEqual(after + ttl);
      }
      expect(metrics).toHaveBeenCalledTimes(501);
      expect(emit).toHaveBeenCalledTimes(1);
      expect(
        (
          await dataSource.getRepository(Credential).findOneByOrFail({
            id: credentialB.id,
            tenantId: tenantB.id,
          })
        ).metadata,
      ).toEqual(credentialB.metadata);
    } finally {
      await module.close();
    }
  }, 30_000);

  it('bulk marks 500 credentials while preserving metadata, operations, and audit events', async () => {
    const rows = dataSource.getRepository(Credential);
    const credentials = await rows.save(
      Array.from({ length: 500 }, (_, index) =>
        rows.create({
          tenantId: tenantA.id,
          connectorId: credentialsA[0].connectorId,
          operationId: credentialsA[0].operationId,
          format: CredentialDefinitionFormat.ANONCREDS,
          state: CredentialState.ISSUED,
          issuedAt: new Date(),
          externalId: `bulk-external-${index}`,
          metadata: { retained: { index } },
        }),
      ),
    );
    const { module, metrics, emit } = await createRevokeModule();
    const runner = dataSource.createQueryRunner();
    const query = jest.spyOn(runner, 'query');
    const createRunner = jest
      .spyOn(dataSource, 'createQueryRunner')
      .mockReturnValueOnce(runner);
    try {
      const ids = credentials.map((credential) => credential.id.toUpperCase());
      const response = await module
        .get(CredentialRevokeService)
        .revoke(tenantA.id, ids);
      createRunner.mockRestore();
      expect(query.mock.calls.length).toBeLessThan(20);
      expect(response.body.result).toMatchObject({
        total: 500,
        completed: 500,
        failed: 0,
      });
      const result = response.body.result;
      if (!result || !('results' in result) || !Array.isArray(result.results)) {
        throw new Error('Expected batch results');
      }
      const results: unknown[] = result.results;
      const updated = await rows.findBy({
        tenantId: tenantA.id,
        id: In(credentials.map((credential) => credential.id)),
      });
      const byId = new Map(
        updated.map((credential) => [credential.id, credential]),
      );
      const children = await dataSource.getRepository(Operation).findBy({
        tenantId: tenantA.id,
        batchId: response.body.id,
      });
      const operations = new Map(
        children.map((operation) => [operation.id, operation]),
      );
      expect(updated).toHaveLength(500);
      expect(children).toHaveLength(500);
      expect(emit).toHaveBeenCalledTimes(500);
      expect(metrics).toHaveBeenCalledTimes(501);
      for (const [index, item] of results.entries()) {
        if (
          typeof item !== 'object' ||
          item === null ||
          !('operation_id' in item) ||
          typeof item.operation_id !== 'string'
        ) {
          throw new Error('Expected a child operation ID');
        }
        const credential = byId.get(credentials[index].id);
        const operation = operations.get(item.operation_id);
        expect(item).toMatchObject({
          credential_id: ids[index],
          status: 'marked_for_revocation',
        });
        expect(credential).toMatchObject({
          state: CredentialState.ISSUED,
          metadata: {
            retained: { index },
            revocation_request: { operation_id: item.operation_id },
          },
        });
        expect(credential?.revocationRequestedAt).toBeInstanceOf(Date);
        expect(operation).toMatchObject({
          tenantId: tenantA.id,
          state: OperationState.COMPLETED,
          result: {
            credential_id: ids[index],
            status: 'marked_for_revocation',
          },
        });
        expect(emit.mock.calls[index][0]).toMatchObject({
          tenantId: tenantA.id,
          resourceId: ids[index],
        });
      }
    } finally {
      createRunner.mockRestore();
      await module.close();
    }
  }, 30_000);

  it('rolls back bulk operations and credential marks when a later write fails', async () => {
    const rows = dataSource.getRepository(Credential);
    await rows.update(
      { id: credentialsA[1].id, tenantId: tenantA.id },
      {
        state: CredentialState.ISSUED,
        issuedAt: new Date(),
        externalId: 'rollback-credential',
        metadata: { retained: true },
      },
    );
    const before = await dataSource.getRepository(Operation).countBy({
      tenantId: tenantA.id,
    });
    const { module, emit } = await createRevokeModule();
    const save = repository.saveRevocationMarks.bind(repository);
    const failAfterUpdate = jest
      .spyOn(repository, 'saveRevocationMarks')
      .mockImplementation(async (...args) => {
        await save(...args);
        throw new Error('Injected failure after bulk update');
      });
    const key = randomUUID();
    try {
      await expect(
        module
          .get(CredentialRevokeService)
          .revoke(tenantA.id, [credentialsA[1].id], key),
      ).rejects.toThrow('Injected failure after bulk update');
      expect(
        await dataSource
          .getRepository(Operation)
          .countBy({ tenantId: tenantA.id }),
      ).toBe(before);
      expect(
        await rows.findOneByOrFail({
          id: credentialsA[1].id,
          tenantId: tenantA.id,
        }),
      ).toMatchObject({
        metadata: { retained: true },
        revocationRequestedAt: null,
      });
      expect(
        await dataSource.getRepository(CredentialRevokeIdempotency).findOneBy({
          tenantId: tenantA.id,
          idempotencyKey: key,
        }),
      ).toBeNull();
      expect(emit).not.toHaveBeenCalled();
    } finally {
      failAfterUpdate.mockRestore();
      await module.close();
    }
  });

  it('handles concurrent reversed batches without duplicating audit events', async () => {
    const rows = dataSource.getRepository(Credential);
    const credentials = await rows.save(
      [0, 1].map((index) =>
        rows.create({
          tenantId: tenantA.id,
          connectorId: credentialsA[0].connectorId,
          operationId: credentialsA[0].operationId,
          format: CredentialDefinitionFormat.ANONCREDS,
          state: CredentialState.ISSUED,
          issuedAt: new Date(),
          externalId: `concurrent-external-${index}`,
        }),
      ),
    );
    const { module, emit, metrics } = await createRevokeModule();
    try {
      const service = module.get(CredentialRevokeService);
      const ids = credentials.map((credential) => credential.id);
      const responses = await Promise.all([
        service.revoke(tenantA.id, ids),
        service.revoke(tenantA.id, [...ids].reverse()),
      ]);
      for (const response of responses) {
        expect(response.body.result).toMatchObject({
          total: 2,
          completed: 2,
          failed: 0,
        });
      }
      expect(emit).toHaveBeenCalledTimes(2);
      expect(metrics).toHaveBeenCalledTimes(6);
      const updated = await rows.findBy({ tenantId: tenantA.id, id: In(ids) });
      expect(updated).toHaveLength(2);
      for (const credential of updated) {
        expect(credential.revocationRequestedAt).toBeInstanceOf(Date);
        expect(credential.metadata.revocation_request).toHaveProperty(
          'operation_id',
        );
      }
    } finally {
      await module.close();
    }
  });
});
