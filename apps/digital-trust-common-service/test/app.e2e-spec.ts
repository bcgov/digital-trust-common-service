import { PgBossService } from '@app/pg-boss';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OpenAPIObject } from '@nestjs/swagger';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';

import { configureApp } from '../src/app.config';
import { SwaggerService } from '../src/swagger/swagger.service';

import { AppModule } from './../src/app.module';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  const mockBoss = {
    start: jest.fn().mockResolvedValue(undefined),
    stop: jest.fn().mockResolvedValue(undefined),
    send: jest.fn().mockResolvedValue(undefined),
    // OperationPurgeService.onModuleInit() registers its cron queue/worker on
    // every app bootstrap, so the mock boss must support these too or the
    // whole AppModule fails to initialize (see OperationPurgeService).
    createQueue: jest.fn().mockResolvedValue(undefined),
    schedule: jest.fn().mockResolvedValue(undefined),
    work: jest.fn().mockResolvedValue('worker-1'),
  };

  // Named so the teardown can assert pg-boss was actually stopped.
  const pgBossService = {
    boss: mockBoss,
    initializeBoss: jest.fn().mockResolvedValue(mockBoss),
    stop: jest.fn().mockResolvedValue(undefined),
    isRunning: jest.fn().mockReturnValue(true),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PgBossService)
      .useValue(pgBossService)
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    SwaggerService.setupSwagger(app, moduleFixture.get(ConfigService));
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('x-request-id', /.+/)
      .expect('Hello World!');
  });

  it('reflects any origin and exposes the configured headers (CORS_ALLOWED_ORIGINS=*)', () => {
    return request(app.getHttpServer())
      .get('/')
      .set('Origin', 'https://example.com')
      .expect(200)
      .expect('access-control-allow-origin', 'https://example.com')
      .expect('access-control-expose-headers', /X-Request-Id/);
  });

  it('answers a CORS preflight with the configured allowed headers', () => {
    return request(app.getHttpServer())
      .options('/')
      .set('Origin', 'https://example.com')
      .set('Access-Control-Request-Method', 'GET')
      .expect(204)
      .expect('access-control-allow-headers', /Authorization/);
  });

  it('/health/live (GET) stays on a stable, unversioned path', () => {
    return request(app.getHttpServer())
      .get('/health/live')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('api/docs (GET) Swagger UI stays reachable on a stable, unversioned path', () => {
    // swagger-ui-express serves the UI HTML directly at the setup path, so
    // this is a deterministic 200 (not a redirect) — pinned to catch a
    // regression if the global prefix ever starts swallowing the docs mount.
    return request(app.getHttpServer()).get('/api/docs').expect(200);
  });

  describe('audience Swagger docs', () => {
    const HTTP_METHODS = [
      'get',
      'put',
      'post',
      'delete',
      'options',
      'head',
      'patch',
      'trace',
    ] as const;
    // Root, health, and sign-in routes are documented in the full doc only.
    const FULL_DOC_ONLY_TAGS = ['App', 'Health', 'OIDC'];

    const fetchDocs = async (): Promise<
      Record<'full' | 'admin' | 'tenant' | 'dc', OpenAPIObject>
    > => {
      const fetchDoc = async (path: string): Promise<OpenAPIObject> =>
        (await request(app.getHttpServer()).get(path).expect(200))
          .body as OpenAPIObject;
      const [full, admin, tenant, dc] = await Promise.all([
        fetchDoc('/api/docs/json'),
        fetchDoc('/api/docs/admin/json'),
        fetchDoc('/api/docs/tenant/json'),
        fetchDoc('/api/docs/dc/json'),
      ]);
      return { full, admin, tenant, dc };
    };

    // Keyed by `METHOD /path`, valued by the operation's tags.
    const operationTags = (document: OpenAPIObject): Map<string, string[]> =>
      new Map(
        Object.entries(document.paths).flatMap(([path, item]) =>
          HTTP_METHODS.flatMap((method) => {
            const operation = item[method];
            return operation
              ? [
                  [
                    `${method.toUpperCase()} ${path}`,
                    operation.tags ?? [],
                  ] as const,
                ]
              : [];
          }),
        ),
      );

    it('lists every documented route in at least one audience doc', async () => {
      const { full, admin, tenant, dc } = await fetchDocs();
      const inAudienceDoc = new Set(
        [admin, tenant, dc].flatMap((doc) => [...operationTags(doc).keys()]),
      );

      const missing = [...operationTags(full)]
        .filter(
          ([, tags]) => !tags.some((tag) => FULL_DOC_ONLY_TAGS.includes(tag)),
        )
        .map(([operation]) => operation)
        .filter((operation) => !inAudienceDoc.has(operation));

      expect(missing).toEqual([]);
    });

    it('places platform-admin, shared, and connector routes in the right docs', async () => {
      const { full, admin, tenant, dc } = await fetchDocs();
      const adminOperations = operationTags(admin);
      const tenantOperations = operationTags(tenant);
      const platformAdminOnly = [
        'POST /api/v1/tenants',
        'PATCH /api/v1/tenants/{id}/status',
        'DELETE /api/v1/tenants/{id}',
        'POST /api/v1/tenants/{id}/restore',
      ];
      const shared = [
        'GET /api/v1/tenants/{id}',
        'PATCH /api/v1/tenants/{id}',
        'GET /api/v1/scopes',
        'POST /api/v1/connectors/{connectorId}/webhooks/traction/topic/{topic}',
      ];
      const tenantRoleOperations = [
        'GET /api/v1/tenants/{tenantId}/roles',
        'PATCH /api/v1/tenants/{tenantId}/roles/{role}/scopes',
        'DELETE /api/v1/tenants/{tenantId}/roles/{role}/scopes',
      ];

      expect(
        platformAdminOnly.filter(
          (operation) => !adminOperations.has(operation),
        ),
      ).toEqual([]);
      expect(
        platformAdminOnly.filter((operation) =>
          tenantOperations.has(operation),
        ),
      ).toEqual([]);
      expect(
        shared.filter(
          (operation) =>
            !adminOperations.has(operation) || !tenantOperations.has(operation),
        ),
      ).toEqual([]);
      expect(
        tenantRoleOperations.filter(
          (operation) => !tenantOperations.has(operation),
        ),
      ).toEqual([]);
      expect(
        tenantRoleOperations.filter((operation) =>
          adminOperations.has(operation),
        ),
      ).toEqual([]);
      expect(adminOperations.has('GET /api/v1/roles')).toBe(true);
      expect(tenantOperations.has('GET /api/v1/roles')).toBe(false);
      expect(
        [...operationTags(dc).keys()].filter(
          (operation) =>
            operation.includes('/connectors') ||
            operation.includes('/webhooks'),
        ),
      ).toEqual([]);
      // Tags come from @ApiTags alone, so no class-name tag joins these.
      expect(operationTags(full).get('GET /api/v1/tenants/{id}')).toEqual([
        'Tenants',
        'Tenant Settings',
      ]);
    });

    it('keeps every schema an audience doc references', async () => {
      const { admin, tenant, dc } = await fetchDocs();

      for (const document of [admin, tenant, dc]) {
        const schemas = document.components?.schemas ?? {};
        const dangling = (
          JSON.stringify(document).match(/#\/components\/schemas\/[^"]+/g) ?? []
        )
          .map((ref) => ref.slice('#/components/schemas/'.length))
          .filter((name) => !(name in schemas));

        expect(dangling).toEqual([]);
      }
    });
  });

  it('/admin/operations/stats (GET) 404s without the mandatory /api/v1 version segment', () => {
    // Intent: versioning is explicit (no defaultVersion), so a business route
    // requested without the /api/v1 segment must resolve to NO route -> 404.
    // If this ever returns something else, suspect a newly-added catch-all,
    // legacy redirect, or an accidental `defaultVersion` — do NOT dismiss it
    // as a stale assertion.
    return request(app.getHttpServer())
      .get('/admin/operations/stats')
      .expect(404);
  });

  it('/admin/operations/stats (GET) 404 body uses the standard error envelope', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/operations/stats')
      .expect(404)
      .expect('x-request-id', /.+/);

    expect(response.body).toMatchObject({
      error: {
        code: 'RESOURCE_NOT_FOUND',
        request_id: response.headers['x-request-id'],
      },
    });
  });

  it('/api/v1/tenants (GET) without a token returns the standard 401 envelope', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/tenants')
      .expect(401)
      .expect('x-request-id', /.+/)
      .expect('www-authenticate', /^Bearer /);

    expect(response.body).toMatchObject({
      error: {
        code: 'AUTHENTICATION_REQUIRED',
        request_id: response.headers['x-request-id'],
      },
    });
  });

  it('/health/ready (GET) reports the database up against a real connection', async () => {
    // The only tier where the readiness contract meets real collaborators. A
    // unit test can assert the mapping from a mocked indicator, but not that
    // terminus resolves the DataSource or that the route is reachable at all.
    const response = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'ok',
      details: { database: { status: 'up' } },
    });
  });

  it('/health/status (GET) reports dependency state', async () => {
    const response = await request(app.getHttpServer())
      .get('/health/status')
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'ok',
      details: { database: { status: 'up' } },
    });
  });

  it('/api/v1/health/ready (GET) 404s — health sits outside the global prefix', () => {
    // configureApp() excludes `health/(.*)` from the global prefix so probe
    // paths stay stable. Nothing else pins that exclusion.
    return request(app.getHttpServer()).get('/api/v1/health/ready').expect(404);
  });

  afterEach(async () => {
    await app.close();

    // Closing the app must actually reach pg-boss. GracefulShutdownService
    // catches and logs whatever a participant throws, so a teardown that fails
    // leaves the suite green — which is how a double missing `stop` went
    // unnoticed here in the first place.
    expect(pgBossService.stop).toHaveBeenCalledTimes(1);
  });
});
