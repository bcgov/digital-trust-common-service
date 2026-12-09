import { randomBytes } from 'crypto';

import { JwtGuard } from '@app/auth';
import { PgBossService } from '@app/pg-boss';
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { App } from 'supertest/types';
import { Repository } from 'typeorm';

import { AdapterRegistry } from '../src/adapter-registry/adapter-registry.service';
import { TractionAdapter } from '../src/adapter-registry/adapters/traction.adapter';
import { configureApp } from '../src/app.config';
import { AppModule } from '../src/app.module';
import { API_BASE_PATH } from '../src/common/constants/api-version.constants';
import { EncryptionService } from '../src/common/crypto/encryption.service';
import { ConnectorType } from '../src/connection/connection.entity';
import { Connector } from '../src/connector/connector.entity';
import { TractionHttpClient } from '../src/connector/connectors/traction/traction-http-client.service';
import { TractionTokenManager } from '../src/connector/connectors/traction/traction-token-manager.service';
import {
  CredentialDefinition,
  CredentialDefinitionConnectorType,
  CredentialDefinitionFormat,
  CredentialDefinitionStatus,
} from '../src/credential-definition/credential-definition.entity';
import {
  IssuanceProfile,
  IssuanceProfileStatus,
} from '../src/issuance-profile/issuance-profile.entity';
import { OPERATION_TYPE } from '../src/operation/operation-type.constants';
import { Operation, OperationState } from '../src/operation/operation.entity';
import { Tenant } from '../src/tenant/tenant.entity';

const mockBoss = {
  start: jest.fn().mockResolvedValue(undefined),
  stop: jest.fn().mockResolvedValue(undefined),
  send: jest
    .fn<Promise<void>, [string, { event?: string }]>()
    .mockResolvedValue(undefined),
  createQueue: jest.fn().mockResolvedValue(undefined),
  schedule: jest.fn().mockResolvedValue(undefined),
  work: jest.fn().mockResolvedValue(undefined),
};

interface MutableAuthContext {
  scopes: string[];
}

const activeAuth: MutableAuthContext = {
  scopes: ['credentials:revoke'],
};

class RevokeAuthStubGuard implements CanActivate {
  public canActivate(context: ExecutionContext): boolean {
    const httpRequest = context
      .switchToHttp()
      .getRequest<{ auth?: unknown; params?: Record<string, string> }>();

    httpRequest.auth = {
      sub: 'credential-revocation-publish-e2e-sub',
      tokenType: 'user',
      roles: [],
      scopes: [...activeAuth.scopes],
      tenantId: httpRequest.params?.tenantId ?? null,
    };

    return true;
  }
}

interface TenantFixture {
  tenant: Tenant;
  connector: Connector;
  credentialDefinition: CredentialDefinition;
  profile: IssuanceProfile;
}

describe('Credential revocation publish (e2e)', () => {
  let app: INestApplication<App>;
  let tenantRepo: Repository<Tenant>;
  let connectorRepo: Repository<Connector>;
  let credentialDefinitionRepo: Repository<CredentialDefinition>;
  let profileRepo: Repository<IssuanceProfile>;
  let operationRepo: Repository<Operation>;
  let registry: AdapterRegistry;
  let traction: TractionAdapter;
  let encryption: EncryptionService;
  let primaryFixture: TenantFixture;
  const createdTenantIds: string[] = [];

  const backendRequest = jest.fn<
    Promise<{ data: unknown }>,
    [
      {
        url: string;
        method: string;
        params?: Record<string, unknown>;
        data?: unknown;
      },
      boolean?,
    ]
  >();

  const createTenantFixture = async (
    slugPrefix: string,
    externalCredDefId: string,
  ): Promise<TenantFixture> => {
    const uniqueSuffix = `${Date.now()}-${randomBytes(4).toString('hex')}`;
    const tenant = await tenantRepo.save(
      tenantRepo.create({
        name: `Revocation Publish E2E ${slugPrefix}`,
        slug: `${slugPrefix}-${uniqueSuffix}`,
        config: {},
      }),
    );
    createdTenantIds.push(tenant.id);

    const encrypted = encryption.encrypt({});
    const connector = await connectorRepo.save({
      tenantId: tenant.id,
      connectorType: ConnectorType.TRACTION,
      endpointUrl: `https://${slugPrefix}.agent.example.test`,
      credentialsEncrypted: encrypted.ciphertext,
      keyVersion: encrypted.keyVersion,
      active: true,
    });

    const credentialDefinition = await credentialDefinitionRepo.save(
      credentialDefinitionRepo.create({
        tenantId: tenant.id,
        name: `Diploma-${slugPrefix}`,
        format: CredentialDefinitionFormat.ANONCREDS,
        version: '1.0',
        status: CredentialDefinitionStatus.PUBLISHED,
        options: {
          format: CredentialDefinitionFormat.ANONCREDS,
          tag: 'default',
          status: { revocation: { enabled: true } },
        },
        schemaDefinition: {
          schema_name: 'Diploma',
          schema_version: '1.0',
          attributes: { given_name: 'string' },
        },
        externalId: externalCredDefId,
        connectorType: CredentialDefinitionConnectorType.TRACTION,
        connectorId: connector.id,
        registrationState: 'ready',
        isActive: true,
      }),
    );

    const profile = await profileRepo.save({
      tenantId: tenant.id,
      name: `diploma-${slugPrefix}`,
      version: '1.0',
      credentialDefinitionId: credentialDefinition.id,
      claims: {
        required: ['given_name'],
        properties: { given_name: { type: 'string' } },
      },
      delivery: { protocol: 'didcomm-v1' },
      status: IssuanceProfileStatus.PUBLISHED,
    });

    return { tenant, connector, credentialDefinition, profile };
  };

  const cleanupTenant = async (tenantId: string): Promise<void> => {
    await operationRepo.query('DELETE FROM operation WHERE tenant_id = $1', [
      tenantId,
    ]);
    await profileRepo.delete({ tenantId });
    await credentialDefinitionRepo.delete({ tenantId });
    await connectorRepo.delete({ tenantId });
    await tenantRepo.delete(tenantId);
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PgBossService)
      .useValue({
        boss: mockBoss,
        initializeBoss: jest.fn().mockResolvedValue(mockBoss),
        stop: jest.fn().mockResolvedValue(undefined),
        isRunning: jest.fn().mockReturnValue(true),
      })
      .overrideGuard(JwtGuard)
      .useClass(RevokeAuthStubGuard)
      .overrideProvider(TractionHttpClient)
      .useValue({ request: backendRequest })
      .overrideProvider(TractionTokenManager)
      .useValue({
        getToken: jest.fn().mockResolvedValue(randomBytes(16).toString('hex')),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    tenantRepo = moduleFixture.get(getRepositoryToken(Tenant));
    connectorRepo = moduleFixture.get(getRepositoryToken(Connector));
    credentialDefinitionRepo = moduleFixture.get(
      getRepositoryToken(CredentialDefinition),
    );
    profileRepo = moduleFixture.get(getRepositoryToken(IssuanceProfile));
    operationRepo = moduleFixture.get(getRepositoryToken(Operation));
    registry = moduleFixture.get(AdapterRegistry);
    traction = moduleFixture.get(TractionAdapter);
    encryption = moduleFixture.get(EncryptionService);
  });

  beforeEach(async () => {
    registry.reset();
    traction.onModuleInit();
    backendRequest.mockReset();
    mockBoss.send.mockClear();
    activeAuth.scopes = ['credentials:revoke'];
    createdTenantIds.length = 0;

    primaryFixture = await createTenantFixture(
      'rev-pub-primary',
      'cred-def-external-primary',
    );
  });

  afterEach(async () => {
    for (const tenantId of [...createdTenantIds].reverse()) {
      await cleanupTenant(tenantId);
    }
    createdTenantIds.length = 0;
  });

  afterAll(async () => {
    await app.close();
  });

  const publishPath = (tenantId: string): string =>
    `${API_BASE_PATH}/tenants/${tenantId}/credentials/publish-revocations`;

  const operationPath = (tenantId: string, operationId: string): string =>
    `${API_BASE_PATH}/tenants/${tenantId}/operations/${operationId}`;

  it('publishes tenant-wide revocations and persists a COMPLETED operation in Postgres', async () => {
    backendRequest.mockResolvedValue({
      data: {
        rrid2crid: {
          'rev-reg-1': [1, 2],
        },
      },
    });

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({})
      .expect(200);

    expect(response.body).toMatchObject({
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      state: OperationState.COMPLETED,
      result: {
        published: { 'rev-reg-1': ['1', '2'] },
        publishedCount: 2,
      },
    });

    expect(backendRequest).toHaveBeenCalledTimes(1);
    expect(backendRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        url: `${primaryFixture.connector.endpointUrl}/anoncreds/revocation/publish-revocations`,
        data: { rrid2crid: {} },
      }),
      false,
    );

    const operationId = (response.body as { id: string }).id;
    const storedOperation = await operationRepo.findOneByOrFail({
      id: operationId,
      tenantId: primaryFixture.tenant.id,
    });
    expect(storedOperation.state).toBe(OperationState.COMPLETED);
    expect(storedOperation.result).toEqual({
      published: { 'rev-reg-1': ['1', '2'] },
      publishedCount: 2,
    });

    const polled = await request(app.getHttpServer())
      .get(operationPath(primaryFixture.tenant.id, operationId))
      .expect(200);
    expect(polled.body).toMatchObject({
      id: operationId,
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      state: OperationState.COMPLETED,
      result: {
        published: { 'rev-reg-1': ['1', '2'] },
        publishedCount: 2,
      },
    });
  });

  it('publishes revocations scoped to an issuance profile using its credential definition registries', async () => {
    backendRequest.mockImplementation((config) => {
      if (config.url.endsWith('/anoncreds/revocation/registries')) {
        return Promise.resolve({
          data: { rev_reg_ids: ['rev-reg-scoped-1'] },
        });
      }

      return Promise.resolve({
        data: {
          rrid2crid: {
            'rev-reg-scoped-1': ['7'],
          },
        },
      });
    });

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({ issuance_profile_id: primaryFixture.profile.id })
      .expect(200);

    expect(response.body).toMatchObject({
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      state: OperationState.COMPLETED,
      result: {
        issuanceProfileId: primaryFixture.profile.id,
        published: { 'rev-reg-scoped-1': ['7'] },
        publishedCount: 1,
      },
    });

    expect(backendRequest).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        method: 'GET',
        url: `${primaryFixture.connector.endpointUrl}/anoncreds/revocation/registries`,
        params: { cred_def_id: 'cred-def-external-primary' },
      }),
    );
    expect(backendRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'POST',
        url: `${primaryFixture.connector.endpointUrl}/anoncreds/revocation/publish-revocations`,
        data: { rrid2crid: { 'rev-reg-scoped-1': [] } },
      }),
      false,
    );

    const operationId = (response.body as { id: string }).id;
    const storedOperation = await operationRepo.findOneByOrFail({
      id: operationId,
      tenantId: primaryFixture.tenant.id,
    });
    expect(storedOperation.state).toBe(OperationState.COMPLETED);
    expect(storedOperation.result).toEqual({
      issuanceProfileId: primaryFixture.profile.id,
      published: { 'rev-reg-scoped-1': ['7'] },
      publishedCount: 1,
    });
  });

  it('returns 404 when requesting an issuance profile owned by another tenant without calling Traction or creating an operation', async () => {
    const otherFixture = await createTenantFixture(
      'rev-pub-other',
      'cred-def-external-other',
    );

    await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({ issuance_profile_id: otherFixture.profile.id })
      .expect(404);

    expect(backendRequest).not.toHaveBeenCalled();

    const primaryOps = await operationRepo.countBy({
      tenantId: primaryFixture.tenant.id,
    });
    const otherOps = await operationRepo.countBy({
      tenantId: otherFixture.tenant.id,
    });
    expect(primaryOps).toBe(0);
    expect(otherOps).toBe(0);
  });

  it('enforces credentials:revoke scope and strict DTO validation', async () => {
    await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({ unexpected_field: true })
      .expect(400);

    await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({ issuance_profile_id: 'not-a-uuid' })
      .expect(400);

    activeAuth.scopes = ['credentials:offer'];
    await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({})
      .expect(403);

    expect(backendRequest).not.toHaveBeenCalled();
    const opsCount = await operationRepo.countBy({
      tenantId: primaryFixture.tenant.id,
    });
    expect(opsCount).toBe(0);
  });

  it('persists FAILED operation state when Traction publish fails instead of leaving the operation PENDING', async () => {
    backendRequest.mockRejectedValue(
      new Error('Traction upstream unavailable'),
    );

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({})
      .expect(200);

    expect(response.body).toMatchObject({
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      state: OperationState.FAILED,
      result: {
        published: {},
        publishedCount: 0,
        failures: [
          expect.objectContaining({
            connectorId: primaryFixture.connector.id,
            format: 'anoncreds',
          }),
        ],
      },
    });

    const operationId = (response.body as { id: string }).id;
    const storedOperation = await operationRepo.findOneByOrFail({
      id: operationId,
      tenantId: primaryFixture.tenant.id,
    });
    expect(storedOperation.state).toBe(OperationState.FAILED);
    expect(storedOperation.result).toMatchObject({
      published: {},
      publishedCount: 0,
      failures: [
        expect.objectContaining({
          connectorId: primaryFixture.connector.id,
          format: 'anoncreds',
        }),
      ],
    });

    const polled = await request(app.getHttpServer())
      .get(operationPath(primaryFixture.tenant.id, operationId))
      .expect(200);
    expect(polled.body).toMatchObject({
      id: operationId,
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      state: OperationState.FAILED,
      result: {
        published: {},
        publishedCount: 0,
        failures: [
          expect.objectContaining({
            connectorId: primaryFixture.connector.id,
            format: 'anoncreds',
          }),
        ],
      },
    });
  });
});
