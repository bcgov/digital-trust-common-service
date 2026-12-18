import type { Server } from 'node:http';

import { JwtGuard, ScopeGuard, TenantGuard, type AuthContext } from '@app/auth';
import { RequestContextService } from '@app/common/context/request-context.service';
import {
  CredentialFormat,
  MockAdapter,
  ConnectorType as PortConnectorType,
} from '@app/credential-ports';
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';

import { AdapterRegistry } from '../adapter-registry/adapter-registry.service';
import { configureApp } from '../app.config';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { GlobalExceptionFilter } from '../common/filters/global-exception.filter';
import { BusinessMetricsService } from '../common/telemetry/business-metrics.service';
import { Connector } from '../connector/connector.entity';
import { ConnectorService } from '../connector/connector.service';
import { JobsService } from '../jobs/jobs.service';
import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';
import { TenantTierRateLimitGuard } from '../rate-limit/tenant-tier-rate-limit.guard';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';
import { TenantService } from '../tenant/tenant.service';

import { ConnectionController } from './connection.controller';
import {
  Connection,
  ConnectorType,
  ConnectionState,
  ConnectionProtocol,
} from './connection.entity';
import { ConnectionRepository } from './connection.repository';
import { ConnectionService } from './connection.service';
import { ConnectionResponseDto } from './dto/connection-response.dto';
import { CreateConnectionDto } from './dto/create-connection.dto';
import { ShortInvitationService } from './invitation/short-invitation.service';

class AllowGuard implements CanActivate {
  public canActivate(): boolean {
    return true;
  }
}

describe('Connection connector selection over HTTP', () => {
  let app: INestApplication<Server>;
  let registry: AdapterRegistry;
  const tenantId = '123e4567-e89b-42d3-a456-426614174001';
  const otherTenantId = '123e4567-e89b-42d3-a456-426614174002';
  const activeId = '123e4567-e89b-42d3-a456-426614174003';
  const inactiveId = '123e4567-e89b-42d3-a456-426614174004';
  const foreignId = '123e4567-e89b-42d3-a456-426614174005';
  const missingId = '123e4567-e89b-42d3-a456-426614174006';
  const findByTenant = jest.fn();
  const findTenant = jest.fn();
  const decrypt = jest.fn();
  const createConnection = jest.fn();
  const createOperation = jest.fn();
  const emitAudit = jest.fn();

  beforeEach(async () => {
    jest.clearAllMocks();
    const active: Connector = {
      id: activeId,
      tenantId,
      connectorType: ConnectorType.TRACTION,
      endpointUrl: 'https://connector.example.test',
      credentialsEncrypted: Buffer.from('unused'),
      keyVersion: 1,
      active: true,
      agentLogIdHash: null,
      tenant: undefined as any,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const connectors = [
      active,
      { ...active, id: inactiveId, active: false },
      { ...active, id: foreignId, tenantId: otherTenantId },
    ];
    findByTenant.mockImplementation((id: string) =>
      Promise.resolve(
        connectors.filter((connector) => connector.tenantId === id),
      ),
    );
    findTenant.mockResolvedValue({
      id: tenantId,
      config: { default_connector: activeId },
    });
    decrypt.mockReturnValue({});

    const module = await Test.createTestingModule({
      controllers: [ConnectionController],
      providers: [
        ConnectionService,
        {
          provide: ShortInvitationService,
          useValue: { create: jest.fn() },
        },
        AdapterRegistry,
        RequestContextService,
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            NODE_ENV: 'production',
            CORS_ALLOWED_ORIGINS: 'https://example.test',
          }),
        },
        { provide: ConnectorService, useValue: { findByTenant } },
        { provide: TenantService, useValue: { findById: findTenant } },
        { provide: EncryptionService, useValue: { decrypt } },
        {
          provide: BusinessMetricsService,
          useValue: { recordAdapterCall: jest.fn() },
        },
        {
          provide: ConnectionRepository,
          useValue: { create: createConnection },
        },
        {
          provide: OperationService,
          useValue: { createOperation },
        },
        { provide: DomainAuditService, useValue: { emit: emitAudit } },
        { provide: JobsService, useValue: {} },
        { provide: EventEmitter2, useValue: {} },
      ],
    })
      .overrideGuard(JwtGuard)
      .useValue({
        canActivate: (context: ExecutionContext): boolean => {
          context.switchToHttp().getRequest<{ auth: AuthContext }>().auth = {
            sub: 'user-1',
            tokenType: 'user',
            clientId: 'spa',
            tenantId,
            roles: [],
            scope: 'connections:manage',
            scopes: ['connections:manage'],
            iss: 'https://example.test/oidc',
            aud: 'https://example.test/api',
            exp: 9_999_999_999,
            iat: 1,
          };
          return true;
        },
      })
      .overrideGuard(ScopeGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantStatusGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantTierRateLimitGuard)
      .useClass(AllowGuard)
      .compile();

    registry = module.get(AdapterRegistry);
    registry.register(
      new MockAdapter({
        connectorType: PortConnectorType.Traction,
        supportedFormats: [CredentialFormat.AnonCreds],
      }),
    );
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    expect(createConnection).not.toHaveBeenCalled();
    expect(createOperation).not.toHaveBeenCalled();
    expect(emitAudit).not.toHaveBeenCalled();
    await app.close();
  });

  describe.each([undefined, 'https://example.test/invitation'])(
    'with invitation_url %s',
    (invitationUrl) => {
      it.each([
        ['missing', missingId],
        ['foreign-tenant', foreignId],
        ['inactive', inactiveId],
      ])(
        'rejects a %s connector without fallback or disclosure',
        async (_label, connectorId) => {
          const response = await request(app.getHttpServer())
            .post(`/api/v1/tenants/${tenantId}/connections`)
            .send({
              connector_id: connectorId,
              invitation_url: invitationUrl,
            })
            .expect(400);

          expect(response.body).toEqual({
            error: {
              code: 'CONNECTOR_SELECTION_INVALID',
              message:
                'connector_id must identify an active connector in this tenant',
              request_id: expect.any(String),
            },
          });
          expect(findByTenant).toHaveBeenCalledTimes(1);
          expect(findByTenant).toHaveBeenCalledWith(tenantId);
          expect(findTenant).not.toHaveBeenCalled();
          expect(decrypt).not.toHaveBeenCalled();
        },
      );
    },
  );

  it.each([undefined, 'default'])(
    'keeps a broken configured default as a server error for selector %s',
    async (connectorId) => {
      findTenant.mockResolvedValue({
        id: tenantId,
        config: { default_connector: inactiveId },
      });

      await request(app.getHttpServer())
        .post(`/api/v1/tenants/${tenantId}/connections`)
        .send({
          connector_id: connectorId,
        })
        .expect(500);
      expect(decrypt).not.toHaveBeenCalled();
    },
  );

  it.each(['unregistered adapter', 'credential decryption'])(
    'keeps %s failures as server errors for a valid explicit connector',
    async (failure) => {
      if (failure === 'unregistered adapter') {
        registry.reset();
      } else {
        decrypt.mockImplementation(() => {
          throw new Error('Credential decryption failed');
        });
      }

      const response = await request(app.getHttpServer())
        .post(`/api/v1/tenants/${tenantId}/connections`)
        .send({
          connector_id: activeId,
        })
        .expect(500);

      expect(response.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    },
  );

  it('does not create a connection when the connector lacks AnonCreds support', async () => {
    registry.reset();
    registry.register(
      new MockAdapter({
        connectorType: PortConnectorType.Traction,
        supportedFormats: [CredentialFormat.SdJwtVc],
      }),
    );

    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${tenantId}/connections`)
      .send({ connector_id: activeId })
      .expect(500);
  });
});

describe('ConnectionController', () => {
  let controller: ConnectionController;
  let app: INestApplication<Server>;

  let mockCreate: jest.Mock;
  let mockFindById: jest.Mock;
  let mockFindByTenantId: jest.Mock;
  let mockFindByTenantIdAndFilters: jest.Mock;
  let mockDelete: jest.Mock;
  let mockQrCode: jest.Mock;

  const mockConnection: Connection = {
    id: '123e4567-e89b-12d3-a456-426614174000',
    tenantId: '123e4567-e89b-12d3-a456-426614174001',
    externalConnectionId: 'ext-conn-123',
    theirLabel: 'Alice',
    theirDid: 'did:example:123',
    state: ConnectionState.ACTIVE,
    connectorType: ConnectorType.TRACTION,
    protocol: ConnectionProtocol.DIDCOMM_V1,
    metadata: {},
    tenant: undefined as any,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const auth: AuthContext = {
    sub: 'user-1',
    tokenType: 'user',
    clientId: 'spa',
    tenantId: mockConnection.tenantId,
    roles: [],
    scope: 'connections:manage',
    scopes: ['connections:manage'],
    iss: 'http://localhost/oidc',
    aud: 'http://localhost/oidc',
    exp: 9_999_999_999,
    iat: 1,
  };

  const mockOperation: Operation = {
    id: '123e4567-e89b-12d3-a456-426614174003',
    tenantId: mockConnection.tenantId,
    type: OPERATION_TYPE.CONNECTION_CREATE,
    state: OperationState.COMPLETED,
    request: { method: 'POST', path: '/api/v1/connections', body: {} },
    result: {
      connection_id: mockConnection.id,
      invitation_url: 'https://traction.example.test/invite',
    },
    expiresAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    tenant: undefined as any,
  };

  beforeEach(async () => {
    mockCreate = jest.fn();
    mockFindById = jest.fn();
    mockFindByTenantId = jest.fn();
    mockFindByTenantIdAndFilters = jest.fn();
    mockDelete = jest.fn();
    mockQrCode = jest.fn();

    const mockService = {
      create: mockCreate,
      findById: mockFindById,
      findByTenantId: mockFindByTenantId,
      findByTenantIdAndFilters: mockFindByTenantIdAndFilters,
      delete: mockDelete,
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ConnectionController],
      providers: [
        ConfigService,
        RequestContextService,
        {
          provide: ConnectionService,
          useValue: mockService,
        },
        {
          provide: ShortInvitationService,
          useValue: { qrCode: mockQrCode },
        },
      ],
    })
      .overrideGuard(JwtGuard)
      .useValue({
        canActivate: (context: ExecutionContext): boolean => {
          context.switchToHttp().getRequest<{ auth: AuthContext }>().auth =
            auth;
          return true;
        },
      })
      .overrideGuard(ScopeGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantStatusGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantTierRateLimitGuard)
      .useClass(AllowGuard)
      .compile();

    controller = module.get<ConnectionController>(ConnectionController);
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('POST /connections', () => {
    it('documents the Connections namespace and optional connector_id selector', () => {
      const document = SwaggerModule.createDocument(
        app,
        new DocumentBuilder().build(),
      );
      const path = '/api/v1/tenants/{tenantId}/connections';
      expect(document.paths[path]?.post?.tags).toEqual(['Connections']);
      expect(document.paths[path]?.get?.tags).toEqual(['Connections']);
      expect(document.paths[path]?.get?.parameters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'connector_id',
            in: 'query',
            schema: { type: 'string', format: 'uuid' },
          }),
        ]),
      );
      expect(document.paths[path]?.get?.parameters).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'protocol', in: 'query' }),
        ]),
      );
      expect(document.paths[`${path}/{id}`]?.get?.tags).toEqual([
        'Connections',
      ]);
      expect(document.paths[`${path}/{id}`]?.delete?.tags).toEqual([
        'Connections',
      ]);
      expect(document.components?.schemas?.CreateConnectionDto).toMatchObject({
        properties: {
          connector_id: {
            oneOf: [
              { type: 'string', format: 'uuid' },
              { type: 'string', enum: ['default'] },
            ],
          },
        },
      });
      expect(
        document.components?.schemas?.CreateConnectionDto,
      ).not.toHaveProperty('properties.protocol');
      expect(document.paths[path]?.post?.requestBody).toMatchObject({
        content: {
          'application/json': {
            examples: {
              create: { value: { connector_id: 'default' } },
              accept: { value: { connector_id: 'default' } },
              selectedConnector: {
                value: {
                  connector_id: '123e4567-e89b-12d3-a456-426614174002',
                },
              },
            },
          },
        },
      });
    });

    it.each([undefined, 'default', '123e4567-e89b-12d3-a456-426614174002'])(
      'accepts and transforms connector_id %s through the HTTP validation pipe',
      async (connectorId) => {
        mockCreate.mockResolvedValue(mockOperation);

        await request(app.getHttpServer())
          .post(`/api/v1/tenants/${mockConnection.tenantId}/connections`)
          .send({
            ...(connectorId === undefined ? {} : { connector_id: connectorId }),
          })
          .expect(201);

        expect(mockCreate).toHaveBeenCalledWith(
          mockConnection.tenantId,
          expect.objectContaining({
            connectorId,
          }),
          auth,
        );
      },
    );

    it.each(['', 'not-a-uuid', null, 42])(
      'rejects invalid connector_id %s before creating a connection',
      async (connectorId) => {
        await request(app.getHttpServer())
          .post(`/api/v1/tenants/${mockConnection.tenantId}/connections`)
          .send({
            connector_id: connectorId,
          })
          .expect(400);

        expect(mockCreate).not.toHaveBeenCalled();
      },
    );

    it('rejects a protocol in the create payload', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/tenants/${mockConnection.tenantId}/connections`)
        .send({ protocol: 'didcomm-v1' })
        .expect(400);

      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('should create a connection and return the completed operation', async () => {
      const dto: CreateConnectionDto = {
        metadata: { ...mockConnection.metadata, alias: 'acme-partner' },
      };

      mockCreate.mockResolvedValue(mockOperation);

      const result = await controller.create(
        mockConnection.tenantId,
        dto,
        auth,
      );

      expect(mockCreate).toHaveBeenCalledWith(
        mockConnection.tenantId,
        dto,
        auth,
      );
      expect(result).toEqual(OperationResponseDto.fromEntity(mockOperation));
    });
  });

  describe('GET /connections/:id', () => {
    it('should find a connection by id', async () => {
      mockFindById.mockResolvedValue(mockConnection);

      const result = await controller.findById(
        mockConnection.tenantId,
        mockConnection.id,
        auth,
      );

      expect(mockFindById).toHaveBeenCalledWith(
        mockConnection.tenantId,
        mockConnection.id,
        auth,
      );
      expect(result).toEqual(ConnectionResponseDto.fromEntity(mockConnection));
    });
  });

  describe('GET /connections/:id/qr', () => {
    it('serves the PNG over HTTP with image/png and no-store headers', async () => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
      mockQrCode.mockResolvedValue(png);

      const response = await request(app.getHttpServer())
        .get(
          `/api/v1/tenants/${mockConnection.tenantId}/connections/${mockConnection.id}/qr`,
        )
        .buffer(true)
        .parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => callback(null, Buffer.concat(chunks)));
        })
        .expect(200);

      expect(response.headers['content-type']).toBe('image/png');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(Buffer.isBuffer(response.body)).toBe(true);
      expect((response.body as Buffer).equals(png)).toBe(true);
      expect(mockQrCode).toHaveBeenCalledWith(
        mockConnection.tenantId,
        mockConnection.id,
      );
    });
  });

  describe('GET /connections/tenant/:tenantId', () => {
    const connectorId = '123e4567-e89b-12d3-a456-426614174002';

    it('should find connections by tenant id', async () => {
      mockFindByTenantId.mockResolvedValue({
        data: [mockConnection],
        pagination: { next_cursor: null, has_more: false },
      });

      const result = await controller.findByTenantId(
        mockConnection.tenantId,
        {},
      );

      expect(mockFindByTenantId).toHaveBeenCalledWith(mockConnection.tenantId, {
        limit: undefined,
        cursor: undefined,
        connectorId: undefined,
      });
      expect(result).toEqual({
        data: [ConnectionResponseDto.fromEntity(mockConnection)],
        pagination: { nextCursor: null, hasMore: false },
      });
    });

    it('should find connections by tenant id and state when state is provided', async () => {
      mockFindByTenantIdAndFilters.mockResolvedValue({
        data: [mockConnection],
        pagination: { next_cursor: null, has_more: false },
      });

      const result = await controller.findByTenantId(mockConnection.tenantId, {
        state: ConnectionState.ACTIVE,
      });

      expect(mockFindByTenantIdAndFilters).toHaveBeenCalledWith(
        mockConnection.tenantId,
        ConnectionState.ACTIVE,
        { limit: undefined, cursor: undefined, connectorId: undefined },
      );
      expect(result).toEqual({
        data: [ConnectionResponseDto.fromEntity(mockConnection)],
        pagination: { nextCursor: null, hasMore: false },
      });
    });

    it('passes cursor and limit through to the service', async () => {
      mockFindByTenantId.mockResolvedValue({
        data: [],
        pagination: { next_cursor: 'opaque-cursor', has_more: true },
      });

      const result = await controller.findByTenantId(mockConnection.tenantId, {
        cursor: 'previous-cursor',
        limit: 5,
      });

      expect(mockFindByTenantId).toHaveBeenCalledWith(mockConnection.tenantId, {
        limit: 5,
        cursor: 'previous-cursor',
        connectorId: undefined,
      });
      expect(result.pagination).toEqual({
        nextCursor: 'opaque-cursor',
        hasMore: true,
      });
    });

    it('rejects the removed protocol query parameter before querying connections', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/tenants/${mockConnection.tenantId}/connections`)
        .query({ protocol: ConnectionProtocol.DIDCOMM_V1 })
        .expect(400);

      expect(mockFindByTenantId).not.toHaveBeenCalled();
      expect(mockFindByTenantIdAndFilters).not.toHaveBeenCalled();
    });

    it('passes connector_id to the tenant-scoped service filter', async () => {
      mockFindByTenantId.mockResolvedValue({
        data: [],
        pagination: { next_cursor: null, has_more: false },
      });

      await request(app.getHttpServer())
        .get(`/api/v1/tenants/${mockConnection.tenantId}/connections`)
        .query({ connector_id: connectorId })
        .expect(200);

      expect(mockFindByTenantId).toHaveBeenCalledWith(mockConnection.tenantId, {
        limit: undefined,
        cursor: undefined,
        connectorId,
      });
    });

    it('rejects an invalid connector_id before querying connections', async () => {
      await request(app.getHttpServer())
        .get(`/api/v1/tenants/${mockConnection.tenantId}/connections`)
        .query({ connector_id: 'not-a-uuid' })
        .expect(400);

      expect(mockFindByTenantId).not.toHaveBeenCalled();
      expect(mockFindByTenantIdAndFilters).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /connections/:id', () => {
    it('should delete a connection', async () => {
      mockDelete.mockResolvedValue(undefined);

      await controller.delete(mockConnection.tenantId, mockConnection.id, auth);

      expect(mockDelete).toHaveBeenCalledWith(
        mockConnection.tenantId,
        mockConnection.id,
        auth,
      );
    });
  });
});
