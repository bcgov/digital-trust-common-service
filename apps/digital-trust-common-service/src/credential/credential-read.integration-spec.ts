import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import { JwtGuard, ScopeAuthorizationService } from '@app/auth';
import type { AuthContext } from '@app/auth';
import { RequestContextService } from '@app/common/context/request-context.service';
import { AppDataSource } from '@app/database/data-source';
import { ExecutionContext, INestApplication } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource, QueryRunner } from 'typeorm';

import { configureApp } from '../app.config';
import { TenantTierRateLimitGuard } from '../rate-limit/tenant-tier-rate-limit.guard';
import { SEED_ENTITIES } from '../seed/seed.constants';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';

import { CredentialActionModule } from './credential-action.module';
import {
  CredentialReadController,
  CredentialReadScopeGuard,
} from './credential-read.controller';
import { CredentialReadService } from './credential-read.service';
import { Credential } from './credential.entity';
import { CredentialRepository } from './credential.repository';

describe('credential reads', () => {
  let dataSource: DataSource;
  let runner: QueryRunner;
  let app: INestApplication<Server>;
  let auth: Partial<AuthContext>;
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const connectorA = randomUUID();
  const connectorB = randomUUID();
  const operationA = randomUUID();
  const operationB = randomUUID();
  const definition = randomUUID();
  const profile = randomUUID();
  const connection = randomUUID();
  const matchingIds = [randomUUID(), randomUUID(), randomUUID()];
  const otherId = randomUUID();
  const foreignId = randomUUID();
  const base = `/api/v1/tenants/${tenantA}/credentials`;

  beforeAll(async () => {
    dataSource = new DataSource({
      ...AppDataSource.options,
      entities: [...SEED_ENTITIES, Credential],
      migrationsRun: false,
    });
    await dataSource.initialize();
    runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();

    await runner.query(
      `INSERT INTO tenant (id, name, slug, status)
       VALUES ($1, 'Credential read A', $2, 'active'),
              ($3, 'Credential read B', $4, 'active')`,
      [
        tenantA,
        `credential-read-${tenantA}`,
        tenantB,
        `credential-read-${tenantB}`,
      ],
    );
    await runner.query(
      `INSERT INTO connector_credential
         (id, tenant_id, connector_type, credentials_encrypted, endpoint_url)
       VALUES ($1, $2, 'traction', $3, 'https://example.test'),
              ($4, $5, 'traction', $3, 'https://example.test')`,
      [connectorA, tenantA, Buffer.from('fixture'), connectorB, tenantB],
    );
    await runner.query(
      `INSERT INTO operation (id, tenant_id, type, request, expires_at)
       VALUES ($1, $2, 'credential.offer', '{}', now() + interval '1 day'),
              ($3, $4, 'credential.offer', '{}', now() + interval '1 day')`,
      [operationA, tenantA, operationB, tenantB],
    );
    await runner.query(
      `INSERT INTO credential_definition
         (id, tenant_id, name, format, schema_definition, connector_type, options)
       VALUES ($1, $2, 'credential-read', 'anoncreds', '{}', 'traction',
               '{"format":"anoncreds"}')`,
      [definition, tenantA],
    );
    await runner.query(
      `INSERT INTO issuance_profile
         (id, tenant_id, name, version, credential_definition_id)
       VALUES ($1, $2, 'credential-read', '1.0', $3)`,
      [profile, tenantA, definition],
    );
    await runner.query(
      `INSERT INTO connection (id, tenant_id, state, connector_type, protocol)
       VALUES ($1, $2, 'active', 'traction', 'didcomm-v1')`,
      [connection, tenantA],
    );
    await runner.query(
      `INSERT INTO credential
         (id, tenant_id, connector_id, operation_id, issuance_profile_id,
          connection_id, format, state, created_at, issued_at)
       VALUES ($1, $4, $5, $6, $7, $8, 'anoncreds', 'issued', '2026-01-01T00:00:00.123456Z', '2026-01-01T00:00:00.123456Z'),
              ($2, $4, $5, $6, $7, $8, 'anoncreds', 'issued', '2026-01-01T00:00:00.123456Z', '2026-01-01T00:00:00.123456Z'),
              ($3, $4, $5, $6, $7, $8, 'anoncreds', 'issued', '2026-01-01T00:00:00.123123Z', '2026-01-01T00:00:00.123123Z'),
              ($9, $4, $5, $6, NULL, NULL, 'sd-jwt', 'failed', '2026-01-01T00:00:00.123999Z', NULL),
              ($10, $11, $12, $13, NULL, NULL, 'anoncreds', 'issued', '2026-01-01T00:00:00.123999Z', '2026-01-01T00:00:00.123999Z')`,
      [
        ...matchingIds,
        tenantA,
        connectorA,
        operationA,
        profile,
        connection,
        otherId,
        foreignId,
        tenantB,
        connectorB,
        operationB,
      ],
    );

    const module = await Test.createTestingModule({
      controllers: [CredentialReadController],
      providers: [
        ConfigService,
        RequestContextService,
        ScopeAuthorizationService,
        CredentialReadService,
        CredentialReadScopeGuard,
        {
          provide: CredentialRepository,
          useValue: new CredentialRepository(
            runner.manager.getRepository(Credential),
          ),
        },
      ],
    })
      .overrideGuard(JwtGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context
            .switchToHttp()
            .getRequest<{ auth: Partial<AuthContext> }>().auth = auth;
          return true;
        },
      })
      .overrideGuard(TenantStatusGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TenantTierRateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
  });

  beforeEach(() => {
    auth = {
      sub: 'reader',
      tenantId: tenantA,
      roles: [],
      scopes: ['credentials:offer'],
    };
  });

  afterAll(async () => {
    await app?.close();
    if (runner?.isTransactionActive) await runner.rollbackTransaction();
    if (runner && !runner.isReleased) await runner.release();
    if (dataSource?.isInitialized) await dataSource.destroy();
  });

  it('paginates filtered tenant records without losing microseconds or timestamp ties', async () => {
    const filters = {
      state: 'issued',
      issuance_profile_id: profile,
      connection_id: connection,
      format: 'anoncreds',
      limit: 2,
    };
    const first = await request(app.getHttpServer())
      .get(base)
      .query(filters)
      .expect(200);
    const firstPage = first.body as {
      data: Array<{ id: string }>;
      pagination: { next_cursor: string | null; has_more: boolean };
    };
    expect(firstPage.data.map((item) => item.id)).toEqual(
      matchingIds.slice(0, 2).sort().reverse(),
    );
    expect(firstPage.pagination.has_more).toBe(true);
    expect(typeof firstPage.pagination.next_cursor).toBe('string');
    if (!firstPage.pagination.next_cursor) throw new Error('Missing cursor');
    const second = await request(app.getHttpServer())
      .get(base)
      .query({ ...filters, cursor: firstPage.pagination.next_cursor })
      .expect(200);
    const secondPage = second.body as {
      data: Array<{ id: string }>;
      pagination: { next_cursor: string | null; has_more: boolean };
    };
    expect(secondPage.data.map((item) => item.id)).toEqual([matchingIds[2]]);
    expect(secondPage.pagination).toEqual({
      next_cursor: null,
      has_more: false,
    });
  });

  it('applies each filter and returns the contracted credential shape', async () => {
    const all = await request(app.getHttpServer()).get(base).expect(200);
    const allPage = all.body as {
      data: Array<{ id: string }>;
      pagination: { next_cursor: string | null; has_more: boolean };
    };
    expect(allPage.data.map((item) => item.id).sort()).toEqual(
      [...matchingIds, otherId].sort(),
    );
    expect(allPage.pagination).toEqual({ next_cursor: null, has_more: false });

    for (const [key, value] of [
      ['state', 'failed'],
      ['format', 'sd-jwt'],
    ]) {
      const response = await request(app.getHttpServer())
        .get(base)
        .query({ [key]: value })
        .expect(200);
      const body = response.body as { data: Array<{ id: string }> };
      expect(body.data.map((item) => item.id)).toEqual([otherId]);
    }
    for (const key of ['issuance_profile_id', 'connection_id']) {
      const response = await request(app.getHttpServer())
        .get(base)
        .query({ [key]: randomUUID() })
        .expect(200);
      expect((response.body as { data: unknown[] }).data).toEqual([]);
    }
    const response = await request(app.getHttpServer())
      .get(`${base}/${matchingIds[0]}`)
      .expect(200);
    const credential = response.body as {
      created_at: string;
      updated_at: string;
    };
    expect(typeof credential.updated_at).toBe('string');
    expect(credential).toEqual({
      id: matchingIds[0],
      tenant_id: tenantA,
      issuance_profile_id: profile,
      connection_id: connection,
      exchange_id: null,
      connector_id: connectorA,
      external_id: null,
      format: 'anoncreds',
      state: 'issued',
      operation_id: operationA,
      metadata: {},
      issued_at: '2026-01-01T00:00:00.123Z',
      revocation_requested_at: null,
      revoked_at: null,
      created_at: '2026-01-01T00:00:00.123Z',
      updated_at: credential.updated_at,
    });
  });

  it('enforces either scope, scope expansion, and tenant isolation', async () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, CredentialActionModule),
    ).toContain(CredentialReadScopeGuard);
    for (const scopes of [
      ['credentials:offer'],
      ['credentials:revoke'],
      ['tenants:admin'],
    ]) {
      auth.scopes = scopes;
      await request(app.getHttpServer()).get(base).expect(200);
    }
    auth.scopes = [];
    await request(app.getHttpServer()).get(base).expect(403);
    await request(app.getHttpServer())
      .get(`${base}/${matchingIds[0]}`)
      .expect(403);
    auth.roles = ['platform-admin'];
    await request(app.getHttpServer()).get(base).expect(200);
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${tenantB}/credentials/${foreignId}`)
      .expect(200);
    auth.roles = [];
    auth.scopes = ['credentials:offer'];
    await request(app.getHttpServer()).get(`${base}/${foreignId}`).expect(404);
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${tenantB}/credentials`)
      .expect(403);
  });

  it('rejects invalid filters, cursors, and path IDs', async () => {
    for (const query of [
      { state: 'unknown' },
      { format: 'unknown' },
      { issuance_profile_id: 'bad' },
      { connection_id: 'bad' },
      { limit: '0' },
      { limit: '101' },
      { limit: '1.5' },
      { cursor: '' },
      { cursor: 'bad' },
      { unexpected: 'value' },
    ]) {
      await request(app.getHttpServer()).get(base).query(query).expect(400);
    }
    await request(app.getHttpServer()).get(`${base}/bad`).expect(400);
  });

  it('filters internal issuance metadata from both detail and list responses', async () => {
    const revokeOperationId = randomUUID();
    const metadata = {
      retained: true,
      revocation_request: { operation_id: revokeOperationId },
      _issuance: { rev_reg_id: 'registry', cred_rev_id: '12' },
    };
    const requestedAt = new Date('2026-02-01T00:00:00.000Z');
    await runner.manager.update(
      Credential,
      { tenantId: tenantA, id: matchingIds[0] },
      {
        metadata,
        revocationRequestedAt: requestedAt,
      },
    );
    try {
      const detail = await request(app.getHttpServer())
        .get(`${base}/${matchingIds[0]}`)
        .expect(200);
      expect((detail.body as { metadata: unknown }).metadata).toEqual({
        retained: true,
        revocation_request: { operation_id: revokeOperationId },
      });
      expect(detail.body).toMatchObject({
        revocation_requested_at: requestedAt.toISOString(),
      });
      const list = await request(app.getHttpServer()).get(base).expect(200);
      const items = (
        list.body as {
          data: {
            id: string;
            metadata: unknown;
            revocation_requested_at: string | null;
          }[];
        }
      ).data;
      expect(
        items.find((item) => item.id === matchingIds[0])?.metadata,
      ).toEqual({
        retained: true,
        revocation_request: { operation_id: revokeOperationId },
      });
      expect(items.find((item) => item.id === matchingIds[0])).toMatchObject({
        revocation_requested_at: requestedAt.toISOString(),
      });
      expect(items.find((item) => item.id === matchingIds[1])).toMatchObject({
        revocation_requested_at: null,
      });
      const stored = await runner.manager.findOneByOrFail(Credential, {
        tenantId: tenantA,
        id: matchingIds[0],
      });
      expect(stored.metadata).toEqual(metadata);
    } finally {
      await runner.manager.update(
        Credential,
        { tenantId: tenantA, id: matchingIds[0] },
        {
          metadata: {},
          revocationRequestedAt: null,
        },
      );
    }
  });
});
