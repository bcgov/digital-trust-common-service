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
import {
  Connection,
  ConnectionProtocol,
  ConnectionState,
  ConnectorType,
} from '../src/connection/connection.entity';
import { Connector } from '../src/connector/connector.entity';
import { TractionHttpClient } from '../src/connector/connectors/traction/traction-http-client.service';
import { TractionTokenManager } from '../src/connector/connectors/traction/traction-token-manager.service';
import {
  Credential,
  CredentialState,
} from '../src/credential/credential.entity';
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
  secondProfile: IssuanceProfile;
  connection: Connection;
  seedOperation: Operation;
}

interface RevokeRequestBody {
  rev_reg_id: string;
  cred_rev_id: string;
  publish: boolean;
  notify: boolean;
  connection_id?: string;
  notify_version?: string;
}

describe('Credential revocation publish (e2e)', () => {
  let app: INestApplication<App>;
  let tenantRepo: Repository<Tenant>;
  let connectorRepo: Repository<Connector>;
  let credentialDefinitionRepo: Repository<CredentialDefinition>;
  let profileRepo: Repository<IssuanceProfile>;
  let operationRepo: Repository<Operation>;
  let connectionRepo: Repository<Connection>;
  let credentialRepo: Repository<Credential>;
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
        issuerId: 'issuer',
        schemaId: 'schema',
        credDefId: externalCredDefId,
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

    // Shares the credential definition (and so its revocation registries)
    // with `profile`, so a profile-scoped publish must not touch it.
    const secondProfile = await profileRepo.save({
      tenantId: tenant.id,
      name: `diploma-alt-${slugPrefix}`,
      version: '1.0',
      credentialDefinitionId: credentialDefinition.id,
      claims: {
        required: ['given_name'],
        properties: { given_name: { type: 'string' } },
      },
      delivery: { protocol: 'didcomm-v1' },
      status: IssuanceProfileStatus.PUBLISHED,
    });

    const connection = await connectionRepo.save(
      connectionRepo.create({
        tenantId: tenant.id,
        externalConnectionId: `acapy-conn-${slugPrefix}-${uniqueSuffix}`,
        state: ConnectionState.ACTIVE,
        connectorType: ConnectorType.TRACTION,
        connectorId: connector.id,
        protocol: ConnectionProtocol.DIDCOMM_V1,
        metadata: {},
      }),
    );

    const seedOperation = await operationRepo.save(
      operationRepo.create({
        tenantId: tenant.id,
        type: OPERATION_TYPE.CREDENTIAL_OFFER,
        state: OperationState.COMPLETED,
        request: { method: 'POST', path: '', body: {} },
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );

    return {
      tenant,
      connector,
      credentialDefinition,
      profile,
      secondProfile,
      connection,
      seedOperation,
    };
  };

  const seedIssuedCredential = async (
    fixture: TenantFixture,
    options: {
      profile?: IssuanceProfile;
      revRegId: string | null;
      credRevId: string | null;
      withConnection?: boolean;
    },
  ): Promise<Credential> => {
    const externalId = `cred-ex-${randomBytes(6).toString('hex')}`;
    return await credentialRepo.save(
      credentialRepo.create({
        tenantId: fixture.tenant.id,
        issuanceProfileId: (options.profile ?? fixture.profile).id,
        connectionId:
          options.withConnection === false ? null : fixture.connection.id,
        connectorId: fixture.connector.id,
        externalId,
        format: CredentialDefinitionFormat.ANONCREDS,
        state: CredentialState.ISSUED,
        operationId: fixture.seedOperation.id,
        issuedAt: new Date(),
        metadata: {
          _issuance: {
            connector_id: fixture.connector.id,
            external_id: externalId,
            rev_reg_id: options.revRegId,
            cred_rev_id: options.credRevId,
            exchange_deleted: true,
          },
        },
      }),
    );
  };

  const markForRevocation = async (
    tenantId: string,
    credentials: readonly Credential[],
  ): Promise<void> => {
    await request(app.getHttpServer())
      .post(`${API_BASE_PATH}/tenants/${tenantId}/credentials/revoke`)
      .send({ ids: credentials.map((credential) => credential.id) })
      .expect(200);
  };

  const revokeCalls = (): RevokeRequestBody[] =>
    backendRequest.mock.calls
      .filter(([config]) => config.url.endsWith('/anoncreds/revocation/revoke'))
      .map(([config]) => config.data as RevokeRequestBody);

  const publishCalls = (): unknown[] =>
    backendRequest.mock.calls
      .filter(([config]) =>
        config.url.endsWith('/anoncreds/revocation/publish-revocations'),
      )
      .map(([config]) => config.data);

  const extractRegistryFromIndyRecsUrl = (url: string): string | null => {
    const marker = '/anoncreds/revocation/registry/';
    const markerIndex = url.indexOf(marker);
    if (markerIndex < 0) return null;
    const suffix = '/issued/indy_recs';
    const suffixIndex = url.indexOf(suffix, markerIndex + marker.length);
    if (suffixIndex < 0) return null;
    const encoded = url.slice(markerIndex + marker.length, suffixIndex);
    return decodeURIComponent(encoded);
  };

  /**
   * Echoes requested `rrid2crid` and reflects those indices in ledger deltas so
   * both record state and ledger finality checks pass.
   */
  const acapyPublishesRequested = (): void => {
    let lastPublishedByRegistry: Record<string, readonly unknown[]> = {};
    backendRequest.mockImplementation((config) => {
      if (config.url.endsWith('/publish-revocations')) {
        const published =
          typeof config.data === 'object' &&
          config.data !== null &&
          'rrid2crid' in config.data
            ? (config.data as { rrid2crid: Record<string, readonly unknown[]> })
                .rrid2crid
            : {};
        lastPublishedByRegistry = published;
        return Promise.resolve({ data: config.data });
      }
      if (config.url.endsWith('/credential-record')) {
        return Promise.resolve({ data: { result: { state: 'revoked' } } });
      }
      const revRegId = extractRegistryFromIndyRecsUrl(config.url);
      if (revRegId !== null) {
        const revoked =
          (lastPublishedByRegistry[revRegId] ?? []).map(String) ?? [];
        return Promise.resolve({
          data: { rev_reg_delta: { value: { revoked } } },
        });
      }
      return Promise.resolve({ data: {} });
    });
  };

  const reload = async (credential: Credential): Promise<Credential> =>
    await credentialRepo.findOneByOrFail({
      id: credential.id,
      tenantId: credential.tenantId,
    });

  const cleanupTenant = async (tenantId: string): Promise<void> => {
    await credentialRepo.delete({ tenantId });
    await connectionRepo.delete({ tenantId });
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
    connectionRepo = moduleFixture.get(getRepositoryToken(Connection));
    credentialRepo = moduleFixture.get(getRepositoryToken(Credential));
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

  it('revokes and publishes only credentials marked under the requested profile, notifying the holder', async () => {
    const notified = await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-1',
      credRevId: '1',
    });
    const silent = await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-1',
      credRevId: '2',
      withConnection: false,
    });
    const otherProfile = await seedIssuedCredential(primaryFixture, {
      profile: primaryFixture.secondProfile,
      revRegId: 'rev-reg-1',
      credRevId: '3',
    });
    const notMarked = await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-1',
      credRevId: '4',
    });
    await markForRevocation(primaryFixture.tenant.id, [
      notified,
      silent,
      otherProfile,
    ]);
    acapyPublishesRequested();

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({ issuance_profile_id: primaryFixture.profile.id })
      .expect(200);

    const expectedResult = {
      issuanceProfileId: primaryFixture.profile.id,
      published: {
        'rev-reg-1': expect.arrayContaining(['1', '2']) as string[],
      },
      publishedCount: 2,
      revokedCredentialIds: expect.arrayContaining([
        notified.id,
        silent.id,
      ]) as string[],
    };
    expect(response.body).toMatchObject({
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      state: OperationState.COMPLETED,
      result: expectedResult,
    });

    expect(revokeCalls()).toEqual(
      expect.arrayContaining([
        {
          rev_reg_id: 'rev-reg-1',
          cred_rev_id: '1',
          publish: false,
          notify: true,
          connection_id: primaryFixture.connection.externalConnectionId,
          notify_version: 'v1_0',
        },
        {
          rev_reg_id: 'rev-reg-1',
          cred_rev_id: '2',
          publish: false,
          notify: false,
        },
      ]),
    );
    expect(revokeCalls()).toHaveLength(2);
    expect(publishCalls()).toEqual([
      {
        rrid2crid: {
          'rev-reg-1': expect.arrayContaining(['1', '2']) as string[],
        },
      },
    ]);
    expect(backendRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        url: `${primaryFixture.connector.endpointUrl}/anoncreds/revocation/publish-revocations`,
      }),
      false,
    );

    for (const credential of [notified, silent]) {
      const stored = await reload(credential);
      expect(stored.state).toBe(CredentialState.REVOKED);
      expect(stored.revokedAt).toBeInstanceOf(Date);
    }
    const untouched = await reload(otherProfile);
    expect(untouched.state).toBe(CredentialState.ISSUED);
    expect(untouched.revocationRequestedAt).toBeInstanceOf(Date);
    expect(untouched.revokedAt).toBeNull();
    expect((await reload(notMarked)).state).toBe(CredentialState.ISSUED);

    const operationId = (response.body as { id: string }).id;
    const polled = await request(app.getHttpServer())
      .get(operationPath(primaryFixture.tenant.id, operationId))
      .expect(200);
    expect(polled.body).toMatchObject({
      id: operationId,
      state: OperationState.COMPLETED,
      result: expectedResult,
    });
  });

  it('publishes every pending credential for the tenant without touching other tenants', async () => {
    const otherFixture = await createTenantFixture(
      'rev-pub-other',
      'cred-def-external-other',
    );
    const first = await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-1',
      credRevId: '1',
    });
    const second = await seedIssuedCredential(primaryFixture, {
      profile: primaryFixture.secondProfile,
      revRegId: 'rev-reg-2',
      credRevId: '7',
    });
    const foreign = await seedIssuedCredential(otherFixture, {
      revRegId: 'rev-reg-other',
      credRevId: '1',
    });
    await markForRevocation(primaryFixture.tenant.id, [first, second]);
    await markForRevocation(otherFixture.tenant.id, [foreign]);
    acapyPublishesRequested();

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({})
      .expect(200);

    expect(response.body).toMatchObject({
      state: OperationState.COMPLETED,
      result: {
        published: { 'rev-reg-1': ['1'], 'rev-reg-2': ['7'] },
        publishedCount: 2,
      },
    });
    expect(publishCalls()).toEqual([
      { rrid2crid: { 'rev-reg-1': ['1'], 'rev-reg-2': ['7'] } },
    ]);
    expect(
      backendRequest.mock.calls.every(([config]) =>
        config.url.startsWith(primaryFixture.connector.endpointUrl),
      ),
    ).toBe(true);
    expect((await reload(first)).state).toBe(CredentialState.REVOKED);
    expect((await reload(second)).state).toBe(CredentialState.REVOKED);
    expect((await reload(foreign)).state).toBe(CredentialState.ISSUED);
  });

  it('completes as a noop without calling Traction when nothing is pending', async () => {
    await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-1',
      credRevId: '1',
    });

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({})
      .expect(200);

    expect(response.body).toMatchObject({
      state: OperationState.COMPLETED,
      result: { published: {}, publishedCount: 0, revokedCredentialIds: [] },
    });
    expect(backendRequest).not.toHaveBeenCalled();
  });

  it('marks credentials an earlier attempt already published as revoked on retry', async () => {
    const credential = await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-1',
      credRevId: '5',
    });
    await markForRevocation(primaryFixture.tenant.id, [credential]);
    backendRequest.mockImplementation((config) => {
      if (config.url.endsWith('/publish-revocations')) {
        return Promise.resolve({ data: { rrid2crid: {} } });
      }
      if (config.url.endsWith('/credential-record')) {
        return Promise.resolve({ data: { result: { state: 'revoked' } } });
      }
      const revRegId = extractRegistryFromIndyRecsUrl(config.url);
      if (revRegId === 'rev-reg-1') {
        return Promise.resolve({
          data: { rev_reg_delta: { value: { revoked: ['5'] } } },
        });
      }
      return Promise.resolve({ data: {} });
    });

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({})
      .expect(200);

    expect(response.body).toMatchObject({
      state: OperationState.COMPLETED,
      result: { published: { 'rev-reg-1': ['5'] }, publishedCount: 1 },
    });
    expect((await reload(credential)).state).toBe(CredentialState.REVOKED);
  });

  it('reports the specific reason for an entry Traction rejects while publishing the rest', async () => {
    const good = await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-1',
      credRevId: '8',
    });
    const bad = await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-missing',
      credRevId: '9',
    });
    await markForRevocation(primaryFixture.tenant.id, [good, bad]);
    backendRequest.mockImplementation((config) => {
      const data = config.data as Partial<RevokeRequestBody> | undefined;
      if (
        config.url.endsWith('/anoncreds/revocation/revoke') &&
        data?.rev_reg_id === 'rev-reg-missing'
      ) {
        return Promise.reject(
          Object.assign(new Error('Bad Request'), {
            isAxiosError: true,
            response: {
              status: 400,
              statusText: 'Bad Request',
              data: '400: No revocation registry record found for id rev-reg-missing',
            },
          }),
        );
      }
      if (config.url.endsWith('/publish-revocations')) {
        return Promise.resolve({
          data: { rrid2crid: { 'rev-reg-1': ['8'] } },
        });
      }
      if (config.url.endsWith('/credential-record')) {
        const { rev_reg_id } = config.params as { rev_reg_id: string };
        return Promise.resolve({
          data: {
            result: { state: rev_reg_id === 'rev-reg-1' ? 'revoked' : 'x' },
          },
        });
      }
      if (extractRegistryFromIndyRecsUrl(config.url) === 'rev-reg-1') {
        return Promise.resolve({
          data: { rev_reg_delta: { value: { revoked: ['8'] } } },
        });
      }
      return Promise.resolve({ data: {} });
    });

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({})
      .expect(200);

    expect(response.body).toMatchObject({
      result: {
        published: { 'rev-reg-1': ['8'] },
        publishedCount: 1,
        failures: [
          expect.objectContaining({
            code: 'REVOCATION_REGISTRY_NOT_FOUND',
            credentialIds: [bad.id],
          }),
        ],
      },
    });
    expect((await reload(good)).state).toBe(CredentialState.REVOKED);
    expect((await reload(bad)).state).toBe(CredentialState.ISSUED);
  });

  it('keeps credentials pending when record state is revoked but ledger finality is missing', async () => {
    const credential = await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-1',
      credRevId: '6',
    });
    await markForRevocation(primaryFixture.tenant.id, [credential]);
    backendRequest.mockImplementation((config) => {
      if (config.url.endsWith('/publish-revocations')) {
        return Promise.resolve({
          data: { rrid2crid: { 'rev-reg-1': ['6'] } },
        });
      }
      if (config.url.endsWith('/credential-record')) {
        return Promise.resolve({ data: { result: { state: 'revoked' } } });
      }
      const revRegId = extractRegistryFromIndyRecsUrl(config.url);
      if (revRegId === 'rev-reg-1') {
        return Promise.resolve({
          data: { rev_reg_delta: { value: { revoked: [] } } },
        });
      }
      return Promise.resolve({ data: {} });
    });

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({})
      .expect(200);

    expect(response.body).toMatchObject({
      state: OperationState.FAILED,
      result: {
        code: 'ASYNC_PUBLISH_UNSUPPORTED',
        published: {},
        publishedCount: 0,
        failures: [
          expect.objectContaining({
            code: 'ASYNC_PUBLISH_UNSUPPORTED',
            connectorId: primaryFixture.connector.id,
            credentialIds: [credential.id],
          }),
        ],
      },
    });
    const stored = await reload(credential);
    expect(stored.state).toBe(CredentialState.ISSUED);
    expect(stored.revokedAt).toBeNull();
    expect(stored.revocationRequestedAt).toBeInstanceOf(Date);
  });

  it('reports pending credentials without revocation identifiers instead of publishing them', async () => {
    const nonRevocable = await seedIssuedCredential(primaryFixture, {
      revRegId: null,
      credRevId: null,
    });
    await credentialRepo.update(
      { id: nonRevocable.id },
      { revocationRequestedAt: new Date() },
    );

    const response = await request(app.getHttpServer())
      .post(publishPath(primaryFixture.tenant.id))
      .send({})
      .expect(200);

    expect(response.body).toMatchObject({
      state: OperationState.FAILED,
      result: {
        code: 'REVOCATION_NOT_SUPPORTED',
        failures: [
          expect.objectContaining({ credentialIds: [nonRevocable.id] }),
        ],
      },
    });
    expect(backendRequest).not.toHaveBeenCalled();
    expect((await reload(nonRevocable)).state).toBe(CredentialState.ISSUED);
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
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
    });
    const otherOps = await operationRepo.countBy({
      tenantId: otherFixture.tenant.id,
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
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
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
    });
    expect(opsCount).toBe(0);
  });

  it('persists FAILED operation state when Traction publish fails instead of leaving the operation PENDING', async () => {
    const credential = await seedIssuedCredential(primaryFixture, {
      revRegId: 'rev-reg-1',
      credRevId: '1',
    });
    await markForRevocation(primaryFixture.tenant.id, [credential]);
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
            credentialIds: [credential.id],
          }),
        ],
      },
    });
    const stored = await reload(credential);
    expect(stored.state).toBe(CredentialState.ISSUED);
    expect(stored.revokedAt).toBeNull();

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
