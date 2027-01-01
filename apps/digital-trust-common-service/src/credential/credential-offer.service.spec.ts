import {
  ConnectorUnavailableError,
  CredentialExchangeState,
  CredentialFormat as PortCredentialFormat,
  TimeoutError,
} from '@app/credential-ports';
import { JOB_QUEUES } from '@app/pg-boss';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource, EntityManager } from 'typeorm';

import { AdapterRegistry } from '../adapter-registry/adapter-registry.service';
import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { ConnectionService } from '../connection/connection.service';
import { CredentialDefinition } from '../credential-definition/credential-definition.entity';
import {
  CredentialDefinitionStatus,
  CredentialDefinitionFormat,
  CredentialDefinitionConnectorType,
} from '../credential-definition/credential-definition.entity';
import { CredentialDefinitionRepository } from '../credential-definition/credential-definition.repository';
import { CredentialDefinitionService } from '../credential-definition/credential-definition.service';
import { CredentialExchangeCleanupScheduler } from '../credential-exchange/credential-exchange-cleanup.scheduler';
import { ExchangeCleanupState } from '../credential-exchange/credential-exchange.entity';
import { CredentialExchangeRepository } from '../credential-exchange/credential-exchange.repository';
import { CredentialExchangeService } from '../credential-exchange/credential-exchange.service';
import {
  IssuanceProfile,
  IssuanceProfileStatus,
} from '../issuance-profile/issuance-profile.entity';
import { IssuanceProfileRepository } from '../issuance-profile/issuance-profile.repository';
import { JobsService } from '../jobs/jobs.service';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import { OperationRepository } from '../operation/operation.repository';
import { OperationService } from '../operation/operation.service';
import {
  credentialStatesBelow,
  operationStatesBelow,
} from '../protocol-state-change/state-mapping';

import { CredentialOfferService } from './credential-offer.service';
import { Credential, CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';
import { OfferCredentialRequestDto } from './dto/offer-credential-request.dto';
import { CREDENTIAL_ISSUANCE_HANDLERS } from './issuance-handler/credential-issuance.worker';

describe('CredentialOfferService', () => {
  let service: CredentialOfferService;
  let mockCredentialCreate: jest.Mock;
  let mockUpdateStateIfForward: jest.Mock;
  let mockSetExternalId: jest.Mock;
  let mockCredentialDefinitionFindById: jest.Mock;
  let mockGetClaimsValidationSchema: jest.Mock;
  let mockProfileFindById: jest.Mock;
  let mockProfileFindByNameAndVersion: jest.Mock;
  let mockCreateOperation: jest.Mock;
  let mockTransitionStateIfForward: jest.Mock;
  let mockOperationFindById: jest.Mock;
  let mockResolveAdapter: jest.Mock;
  let mockOfferCredential: jest.Mock;
  let mockEmit: jest.Mock;
  let mockSendInTransaction: jest.Mock;
  let mockEventEmit: jest.Mock;
  let mockTransaction: jest.Mock;
  let mockResolveConnection: jest.Mock;
  let mockResolveIdentity: jest.Mock;
  let mockGetExchange: jest.Mock;
  let mockExchangeReconcile: jest.Mock;
  let mockCredentialFindByExternalId: jest.Mock;
  let mockExchangeObserve: jest.Mock;
  let mockExchangeCreate: jest.Mock;
  let mockFindForCleanup: jest.Mock;
  let mockExchangeSave: jest.Mock;
  const mockMarkFailed = jest.fn();
  const mockLockedProfile = jest.fn();
  const mockManager = {
    findOne: mockLockedProfile,
  } as unknown as EntityManager;

  const tenantId = '123e4567-e89b-12d3-a456-426614174001';
  const profileId = '123e4567-e89b-12d3-a456-426614174010';
  const credentialDefinitionId = '123e4567-e89b-12d3-a456-426614174011';
  const externalCredentialDefinitionId = 'cred-def-external-123';
  const connectionId = '123e4567-e89b-12d3-a456-426614174012';
  const connectorId = '123e4567-e89b-12d3-a456-426614174013';
  const operationId = 'offer-op-1';
  const credentialId = 'cred-1';
  const externalId = 'agent-exchange-1';
  const createdAt = new Date('2024-01-01T00:00:00.000Z');

  const buildDto = (
    overrides: Partial<OfferCredentialRequestDto> = {},
  ): OfferCredentialRequestDto =>
    Object.assign(new OfferCredentialRequestDto(), {
      profileId,
      delivery: { connectionId },
      claims: { given_name: 'Alice' },
      ...overrides,
    });

  const buildCredentialDefinition = (
    overrides: Partial<CredentialDefinition> = {},
  ): CredentialDefinition =>
    ({
      id: credentialDefinitionId,
      tenantId,
      name: 'Diploma',
      format: CredentialDefinitionFormat.ANONCREDS,
      schemaDefinition: {
        schema_name: 'Diploma',
        schema_version: '1.0',
        properties: {
          given_name: { type: 'string' },
          family_name: { type: 'string' },
          age: { type: 'integer' },
        },
      },
      issuerId: 'issuer',
      schemaId: 'schema',
      credDefId: externalCredentialDefinitionId,
      connectorId,
      registrationState: 'ready',
      connectorType: CredentialDefinitionConnectorType.TRACTION,
      version: '1.0',
      status: CredentialDefinitionStatus.PUBLISHED,
      isActive: true,
      createdAt,
      updatedAt: createdAt,
      ...overrides,
    }) as CredentialDefinition;

  const buildProfile = (
    overrides: Partial<IssuanceProfile> = {},
  ): IssuanceProfile =>
    ({
      id: profileId,
      tenantId,
      name: 'diploma',
      version: '1.0',
      credentialDefinitionId,
      claims: {},
      metadata: {},
      delivery: { protocol: 'didcomm-v1' },
      status: IssuanceProfileStatus.PUBLISHED,
      createdAt,
      updatedAt: createdAt,
      ...overrides,
    }) as IssuanceProfile;

  const buildOperation = (overrides: Partial<Operation> = {}): Operation =>
    ({
      id: operationId,
      tenantId,
      batchId: null,
      type: OPERATION_TYPE.CREDENTIAL_OFFER,
      state: OperationState.PENDING,
      request: { method: 'POST', path: '/offer', body: {} },
      result: null,
      externalId: null,
      viewedAt: null,
      expiresAt: new Date('2024-01-04T00:00:00.000Z'),
      createdAt,
      updatedAt: createdAt,
      ...overrides,
    }) as Operation;

  const buildCredential = (overrides: Partial<Credential> = {}): Credential =>
    ({
      id: credentialId,
      tenantId,
      issuanceProfileId: profileId,
      connectionId,
      connectorId,
      externalId: null,
      format: CredentialDefinitionFormat.ANONCREDS,
      state: CredentialState.OFFERED,
      operationId,
      metadata: {},
      issuedAt: null,
      revokedAt: null,
      createdAt,
      updatedAt: createdAt,
      ...overrides,
    }) as Credential;

  it('rejects a profile archived or deleted after preflight before persisting issuance', async () => {
    mockLockedProfile.mockResolvedValue(null);
    mockResolveAdapter.mockResolvedValue({
      adapter: { offerCredential: mockOfferCredential },
      connector: { id: connectorId },
    });
    await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(mockLockedProfile).toHaveBeenCalledWith(IssuanceProfile, {
      where: {
        id: profileId,
        tenantId,
        status: IssuanceProfileStatus.PUBLISHED,
      },
      lock: { mode: 'pessimistic_read' },
    });
    expect(mockCreateOperation).not.toHaveBeenCalled();
    expect(mockCredentialCreate).not.toHaveBeenCalled();
    expect(mockOfferCredential).not.toHaveBeenCalled();
  });

  beforeEach(async () => {
    mockLockedProfile.mockReset().mockResolvedValue(buildProfile());
    mockCredentialCreate = jest.fn();
    mockResolveConnection = jest.fn().mockResolvedValue({
      id: connectionId,
      externalConnectionId: 'backend-connection',
    });
    mockResolveIdentity = jest.fn().mockResolvedValue({
      id: connectionId,
      externalConnectionId: 'backend-connection',
      state: 'abandoned',
    });
    mockGetExchange = jest.fn();
    mockExchangeReconcile = jest.fn().mockResolvedValue(undefined);
    mockMarkFailed.mockReset().mockResolvedValue(undefined);
    mockCredentialFindByExternalId = jest.fn();
    mockExchangeObserve = jest.fn().mockResolvedValue(undefined);
    mockExchangeCreate = jest.fn().mockResolvedValue({ id: 'local-exchange' });
    mockFindForCleanup = jest.fn().mockResolvedValue(null);
    mockExchangeSave = jest.fn().mockResolvedValue(undefined);
    mockUpdateStateIfForward = jest.fn().mockResolvedValue(true);
    mockSetExternalId = jest.fn().mockResolvedValue(undefined);
    mockCredentialDefinitionFindById = jest.fn();
    mockGetClaimsValidationSchema = jest.fn(() => ({
      schema: {
        type: 'object',
        properties: {
          given_name: { type: 'string' },
          family_name: { type: 'string' },
          age: { type: 'integer' },
        },
      },
      mandatoryClaims: [],
      prepareClaimsForValidation: (
        claims: Readonly<Record<string, unknown>>,
      ) => {
        const omittedClaims = ['family_name', 'age'].filter(
          (name) => !Object.hasOwn(claims, name),
        );
        return {
          claims: {
            ...Object.fromEntries(omittedClaims.map((name) => [name, ''])),
            ...claims,
          },
          omittedClaims,
        };
      },
    }));
    mockProfileFindById = jest.fn();
    mockProfileFindByNameAndVersion = jest.fn();
    mockCreateOperation = jest.fn();
    mockTransitionStateIfForward = jest.fn();
    mockOperationFindById = jest.fn();
    mockOfferCredential = jest.fn().mockResolvedValue({
      id: 'exchange-id-default',
      state: CredentialExchangeState.OfferSent,
    });
    mockResolveAdapter = jest.fn();
    mockEmit = jest.fn().mockResolvedValue(undefined);
    mockSendInTransaction = jest.fn().mockResolvedValue('job-1');
    mockEventEmit = jest.fn();
    mockTransaction = jest.fn(
      async (callback: (manager: EntityManager) => Promise<unknown>) =>
        callback(mockManager),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CredentialOfferService,
        {
          provide: CredentialExchangeRepository,
          useValue: {
            create: mockExchangeCreate,
            observe: mockExchangeObserve,
            markFailed: mockMarkFailed,
            findForCleanup: mockFindForCleanup,
            save: mockExchangeSave,
          },
        },
        CredentialExchangeCleanupScheduler,
        {
          provide: CREDENTIAL_ISSUANCE_HANDLERS,
          useValue: [{ format: 'anoncreds', protocol: 'didcomm' }],
        },
        {
          provide: ConnectionService,
          useValue: {
            resolveForIssuance: mockResolveConnection,
            resolveIdentity: mockResolveIdentity,
          },
        },
        {
          provide: CredentialExchangeService,
          useValue: { reconcile: mockExchangeReconcile },
        },
        {
          provide: CredentialRepository,
          useValue: {
            create: mockCredentialCreate,
            updateStateIfForward: mockUpdateStateIfForward,
            setExternalId: mockSetExternalId,
            findByExternalId: mockCredentialFindByExternalId,
          },
        },
        {
          provide: CredentialDefinitionRepository,
          useValue: { findById: mockCredentialDefinitionFindById },
        },
        {
          provide: CredentialDefinitionService,
          useValue: {
            getClaimsValidationSchema: mockGetClaimsValidationSchema,
          },
        },
        {
          provide: IssuanceProfileRepository,
          useValue: {
            findById: mockProfileFindById,
            findByNameAndVersion: mockProfileFindByNameAndVersion,
          },
        },
        {
          provide: OperationRepository,
          useValue: {
            findById: mockOperationFindById,
            findByIdForTenant: mockOperationFindById,
          },
        },
        {
          provide: OperationService,
          useValue: {
            createOperation: mockCreateOperation,
            transitionStateIfForward: mockTransitionStateIfForward,
          },
        },
        {
          provide: AdapterRegistry,
          useValue: { resolve: mockResolveAdapter },
        },
        {
          provide: DomainAuditService,
          useValue: { emit: mockEmit },
        },
        {
          provide: JobsService,
          useValue: { sendInTransaction: mockSendInTransaction },
        },
        {
          provide: EventEmitter2,
          useValue: { emit: mockEventEmit },
        },
        {
          provide: DataSource,
          useValue: { transaction: mockTransaction },
        },
      ],
    }).compile();

    service = module.get(CredentialOfferService);

    mockProfileFindById.mockResolvedValue(buildProfile());
    mockCredentialDefinitionFindById.mockResolvedValue(
      buildCredentialDefinition(),
    );
    mockCreateOperation.mockResolvedValue(buildOperation());
    mockTransitionStateIfForward.mockResolvedValue(
      buildOperation({ state: OperationState.PROCESSING }),
    );
    mockCredentialCreate.mockResolvedValue(buildCredential());
    mockResolveAdapter.mockResolvedValue({
      adapter: {
        offerCredential: mockOfferCredential,
        getExchange: mockGetExchange,
      },
      connector: { id: connectorId },
      context: { connectorId, tenantId },
      format: PortCredentialFormat.AnonCreds,
    });
  });

  describe('MVP DIDComm-only guard', () => {
    it('throws 400 when connection_id is missing', async () => {
      await expect(
        service.offer(tenantId, buildDto({ delivery: undefined })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });
  });

  describe('normalized subject and connection validation', () => {
    it.each([
      { options: undefined, expected: true },
      { options: {}, expected: true },
      { options: { autoIssue: true }, expected: true },
      { options: { autoIssue: false }, expected: false },
    ])('forwards auto issuance options %p', async ({ options, expected }) => {
      await service.offer(tenantId, buildDto({ options }));
      expect(mockOfferCredential).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ autoIssue: expected }),
      );
      expect(mockCreateOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({
            body: expect.objectContaining(
              options === undefined
                ? {}
                : { options: { auto_issue: expected } },
            ),
          }),
        }),
        expect.anything(),
      );
    });

    it.each([null, {}, [], ['value'], NaN, Infinity, -Infinity])(
      'rejects non-scalar AnonCreds claim %p',
      async (value) => {
        await expect(
          service.offer(
            tenantId,
            buildDto({
              claims: { given_name: value },
            }),
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(mockCreateOperation).not.toHaveBeenCalled();
        expect(mockOfferCredential).not.toHaveBeenCalled();
      },
    );

    it.each([{ nickname: 'Alice' }, { given_name: { first: 'Alice' } }])(
      'rejects claims outside the definition schema %p before writes',
      async (claims) => {
        await expect(
          service.offer(tenantId, buildDto({ claims })),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockResolveAdapter).not.toHaveBeenCalled();
        expect(mockOfferCredential).not.toHaveBeenCalled();
      },
    );

    it('passes the claims object unflattened to the adapter', async () => {
      await service.offer(
        tenantId,
        buildDto({
          claims: {
            given_name: 'Alice',
            age: 0,
          },
        }),
      );
      expect(mockOfferCredential).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          claims: { given_name: 'Alice', age: 0 },
        }),
      );
    });

    it('does not create records or submit an offer when connection resolution fails', async () => {
      mockResolveConnection.mockRejectedValue(new NotFoundException());
      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(mockCreateOperation).not.toHaveBeenCalled();
      expect(mockOfferCredential).not.toHaveBeenCalled();
    });
  });

  describe('reconcile', () => {
    beforeEach(() => {
      mockOperationFindById.mockResolvedValue(
        buildOperation({ externalId, exchangeId: 'local-exchange' }),
      );
    });

    it('delegates correlated observation and returns the refreshed tenant operation', async () => {
      const updated = buildOperation({
        externalId,
        exchangeId: 'local-exchange',
        state: OperationState.COMPLETED,
      });
      mockOperationFindById
        .mockResolvedValueOnce(
          buildOperation({ externalId, exchangeId: 'local-exchange' }),
        )
        .mockResolvedValueOnce(updated);
      expect(await service.reconcile(tenantId, operationId)).toBe(updated);
      expect(mockOperationFindById).toHaveBeenNthCalledWith(
        1,
        operationId,
        tenantId,
      );
      expect(mockOperationFindById).toHaveBeenNthCalledWith(
        2,
        operationId,
        tenantId,
      );
      expect(mockExchangeReconcile).toHaveBeenCalledWith(
        tenantId,
        'local-exchange',
      );
      expect(mockGetExchange).not.toHaveBeenCalled();
      expect(mockOfferCredential).not.toHaveBeenCalled();
    });

    it('hides another tenant operation', async () => {
      mockOperationFindById.mockResolvedValue(null);
      await expect(
        service.reconcile(tenantId, operationId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(mockExchangeReconcile).not.toHaveBeenCalled();
    });

    it('refuses unknown submission outcomes instead of resending', async () => {
      mockOperationFindById.mockResolvedValue(
        buildOperation({ exchangeId: null }),
      );
      await expect(
        service.reconcile(tenantId, operationId),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mockExchangeReconcile).not.toHaveBeenCalled();
      expect(mockOfferCredential).not.toHaveBeenCalled();
    });

    it('does not reconcile an operation of another type', async () => {
      mockOperationFindById.mockResolvedValue(
        buildOperation({ type: OPERATION_TYPE.CREDENTIAL_ACCEPT, externalId }),
      );
      await expect(
        service.reconcile(tenantId, operationId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(mockExchangeReconcile).not.toHaveBeenCalled();
    });

    it('reports a concurrently purged operation after observation', async () => {
      mockOperationFindById
        .mockResolvedValueOnce(
          buildOperation({ externalId, exchangeId: 'local-exchange' }),
        )
        .mockResolvedValueOnce(null);
      await expect(
        service.reconcile(tenantId, operationId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(mockExchangeReconcile).toHaveBeenCalledTimes(1);
      expect(mockOfferCredential).not.toHaveBeenCalled();
    });

    it.each([
      new TimeoutError('Read timed out'),
      new ConflictException('Backend credential exchange was not found'),
      new ConflictException('Exchange holder correlation is inconsistent'),
    ])(
      'propagates observation errors without resubmitting: %p',
      async (error) => {
        mockExchangeReconcile.mockRejectedValue(error);
        await expect(service.reconcile(tenantId, operationId)).rejects.toBe(
          error,
        );
        expect(mockOfferCredential).not.toHaveBeenCalled();
      },
    );
  });

  describe('profile_id resolution', () => {
    it('throws 400 when profile_id is missing', async () => {
      await expect(
        service.offer(tenantId, buildDto({ profileId: undefined })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });

    it('throws 400 when profile_id has no slash and is not a valid UUID', async () => {
      await expect(
        service.offer(tenantId, buildDto({ profileId: 'not-a-uuid' })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockProfileFindById).not.toHaveBeenCalled();
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });

    it('resolves profile_id by name/version when it contains a slash', async () => {
      mockProfileFindByNameAndVersion.mockResolvedValue(buildProfile());

      await service.offer(tenantId, buildDto({ profileId: 'diploma/1.0' }));

      expect(mockProfileFindByNameAndVersion).toHaveBeenCalledWith(
        tenantId,
        'diploma',
        '1.0',
      );
      expect(mockProfileFindById).not.toHaveBeenCalled();
    });
  });

  describe.each([
    CredentialDefinitionStatus.DRAFT,
    CredentialDefinitionStatus.DEPRECATED,
  ])('definition status %s', (status) => {
    it('rejects offers before connector resolution or writes', async () => {
      mockCredentialDefinitionFindById.mockResolvedValue(
        buildCredentialDefinition({ status, isActive: true }),
      );
      const dto = buildDto();

      await expect(service.offer(tenantId, dto)).rejects.toThrow(
        'Credential definition must be published before issuing credentials',
      );
      expect(mockResolveAdapter).not.toHaveBeenCalled();
      expect(mockOfferCredential).not.toHaveBeenCalled();
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockCreateOperation).not.toHaveBeenCalled();
      expect(mockCredentialCreate).not.toHaveBeenCalled();
      expect(mockSendInTransaction).not.toHaveBeenCalled();
    });
  });

  describe('profile mode', () => {
    it('rejects unsupported persisted delivery before writes or backend submission', async () => {
      mockProfileFindById.mockResolvedValue(
        Object.assign(buildProfile(), {
          delivery: { protocol: 'oid4vci' },
        }),
      );
      await expect(service.offer(tenantId, buildDto())).rejects.toThrow(
        'Profile delivery protocol is not supported',
      );
      expect(mockCreateOperation).not.toHaveBeenCalled();
      expect(mockCredentialCreate).not.toHaveBeenCalled();
      expect(mockOfferCredential).not.toHaveBeenCalled();
    });
    it('inherits delivery protocol from the profile', async () => {
      await service.offer(tenantId, buildDto());
      expect(mockExchangeCreate).toHaveBeenCalledWith(
        expect.objectContaining({ protocol: 'didcomm-v1' }),
        mockManager,
      );
      expect(mockCreateOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({
            body: expect.objectContaining({
              profile_id: profileId,
              delivery: { connection_id: connectionId },
            }),
          }),
        }),
        mockManager,
      );
    });

    it('rejects profile enum violations before connector resolution or writes', async () => {
      mockProfileFindById.mockResolvedValue(
        buildProfile({
          claims: { properties: { given_name: { enum: ['Bob'] } } },
        }),
      );
      await expect(service.offer(tenantId, buildDto())).rejects.toThrow(
        BadRequestException,
      );
      expect(mockResolveAdapter).not.toHaveBeenCalled();
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockOfferCredential).not.toHaveBeenCalled();
    });

    it('rejects offers that omit a required profile claim', async () => {
      mockProfileFindById.mockResolvedValue(
        buildProfile({
          claims: { required: ['family_name'] },
        }),
      );
      await expect(service.offer(tenantId, buildDto())).rejects.toThrow(
        BadRequestException,
      );
      expect(mockOfferCredential).not.toHaveBeenCalled();
    });

    it('validates empty-string AnonCreds omissions against enum and const rules', async () => {
      mockProfileFindById.mockResolvedValue(
        buildProfile({
          claims: { properties: { family_name: { const: 'Doe' } } },
        }),
      );
      await expect(service.offer(tenantId, buildDto())).rejects.toThrow(
        BadRequestException,
      );
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockOfferCredential).not.toHaveBeenCalled();
    });

    it('preserves caller-supplied claims in the operation request', async () => {
      await service.offer(
        tenantId,
        buildDto({
          claims: { given_name: 'Alice', family_name: 'Smith' },
        }),
      );
      expect(mockOfferCredential).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          claims: { given_name: 'Alice', family_name: 'Smith' },
        }),
      );
      expect(mockCreateOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          request: expect.objectContaining({
            body: expect.objectContaining({
              claims: { given_name: 'Alice', family_name: 'Smith' },
            }),
          }),
        }),
        expect.anything(),
      );
    });

    it('uses the definition binding for a profile without copied connector fields', async () => {
      await service.offer(tenantId, buildDto());

      expect(mockResolveAdapter).toHaveBeenCalledWith(
        tenantId,
        PortCredentialFormat.AnonCreds,
        { connectorId },
      );
    });

    it('resolves a profile through its credential definition connector binding', async () => {
      const boundConnectorId = '123e4567-e89b-12d3-a456-426614174014';
      mockCredentialDefinitionFindById.mockResolvedValue(
        buildCredentialDefinition({ connectorId: boundConnectorId }),
      );

      await service.offer(tenantId, buildDto());

      expect(mockResolveAdapter).toHaveBeenCalledWith(
        tenantId,
        PortCredentialFormat.AnonCreds,
        { connectorId: boundConnectorId },
      );
    });

    it('rejects an unbound definition for a profile offer', async () => {
      mockCredentialDefinitionFindById.mockResolvedValue(
        buildCredentialDefinition({ connectorId: null }),
      );

      await expect(service.offer(tenantId, buildDto())).rejects.toThrow(
        'Credential definition is not ready for issuance',
      );
      expect(mockResolveAdapter).not.toHaveBeenCalled();
      expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('rejects an offer when neither definition nor profile is bound', async () => {
      mockCredentialDefinitionFindById.mockResolvedValue(
        buildCredentialDefinition({ connectorId: null }),
      );

      await expect(service.offer(tenantId, buildDto())).rejects.toThrow(
        'Credential definition is not ready for issuance',
      );
      expect(mockResolveAdapter).not.toHaveBeenCalled();
      expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('throws 400 when the profile is not found', async () => {
      mockProfileFindById.mockResolvedValue(null);

      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });

    it('throws 400 when the profile belongs to another tenant', async () => {
      mockProfileFindById.mockResolvedValue(
        buildProfile({ tenantId: 'other-tenant' }),
      );

      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('throws 400 when the profile is still draft', async () => {
      mockProfileFindById.mockResolvedValue(
        buildProfile({ status: IssuanceProfileStatus.DRAFT }),
      );

      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });

    it('throws 400 when the profile has been deprecated', async () => {
      mockProfileFindById.mockResolvedValue(
        buildProfile({ status: IssuanceProfileStatus.DEPRECATED }),
      );

      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });

    it('throws 400 when the profile references a credential definition that is no longer active', async () => {
      mockCredentialDefinitionFindById.mockResolvedValue(null);

      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });
  });

  describe('profile definition binding', () => {
    it('does not fall back when the bound connector is unavailable', async () => {
      mockResolveAdapter.mockRejectedValue(
        new ConnectorUnavailableError('Bound connector is unavailable'),
      );

      await expect(service.offer(tenantId, buildDto())).rejects.toThrow(
        BadRequestException,
      );
      expect(mockResolveAdapter).toHaveBeenCalledTimes(1);
      expect(mockResolveAdapter).toHaveBeenCalledWith(
        tenantId,
        PortCredentialFormat.AnonCreds,
        { connectorId },
      );
      expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('throws 400 when the credential definition is not found', async () => {
      mockCredentialDefinitionFindById.mockResolvedValue(null);

      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('throws 400 when the credential definition belongs to another tenant', async () => {
      mockCredentialDefinitionFindById.mockResolvedValue(
        buildCredentialDefinition({ tenantId: 'other-tenant' }),
      );

      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('links the credential to its profile', async () => {
      await service.offer(tenantId, buildDto());

      expect(mockProfileFindById).toHaveBeenCalled();
      expect(mockResolveAdapter).toHaveBeenCalledWith(
        tenantId,
        PortCredentialFormat.AnonCreds,
        { connectorId },
      );
      expect(mockCredentialCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          issuanceProfileId: profileId,
          metadata: {},
        }),
        mockManager,
      );
    });
  });

  describe('registration readiness', () => {
    it.each(['unverified', 'pending', 'failed'] as const)(
      'rejects a %s definition before creating an offer',
      async (registrationState) => {
        mockCredentialDefinitionFindById.mockResolvedValue(
          buildCredentialDefinition({ registrationState }),
        );
        await expect(service.offer(tenantId, buildDto())).rejects.toThrow(
          'Credential definition is not ready for issuance',
        );
        expect(mockCreateOperation).not.toHaveBeenCalled();
        expect(mockOfferCredential).not.toHaveBeenCalled();
      },
    );

    it('rejects a definition without an external identifier', async () => {
      mockCredentialDefinitionFindById.mockResolvedValue(
        buildCredentialDefinition({ credDefId: null }),
      );
      await expect(service.offer(tenantId, buildDto())).rejects.toThrow(
        'Credential definition is not ready for issuance',
      );
      expect(mockOfferCredential).not.toHaveBeenCalled();
    });
  });

  describe('format validation', () => {
    it('throws 400 when the resolved format has no port mapping', async () => {
      mockCredentialDefinitionFindById.mockResolvedValue(
        buildCredentialDefinition({
          format: CredentialDefinitionFormat.SD_JWT,
        }),
      );

      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });
  });

  describe('adapter pre-flight resolution', () => {
    it('throws 400 when the adapter registry cannot resolve a connector', async () => {
      mockResolveAdapter.mockRejectedValue(
        new TimeoutError('no connector configured'),
      );

      await expect(service.offer(tenantId, buildDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });

    it('propagates an unexpected error from the adapter registry as-is', async () => {
      const unexpected = new Error('boom');
      mockResolveAdapter.mockRejectedValue(unexpected);

      await expect(service.offer(tenantId, buildDto())).rejects.toBe(
        unexpected,
      );
      expect(mockCreateOperation).not.toHaveBeenCalled();
    });
  });

  describe('successful submission', () => {
    it.each([true, false])(
      'notifies a synchronous holder request only when its exchange advances (%s)',
      async (advanced) => {
        mockCreateOperation.mockResolvedValue(
          buildOperation({ exchangeId: 'local-exchange' }),
        );
        mockOfferCredential.mockResolvedValue({
          id: externalId,
          externalId,
          state: CredentialExchangeState.RequestReceived,
          format: PortCredentialFormat.AnonCreds,
          attributes: [],
          createdAt: createdAt.toISOString(),
          updatedAt: createdAt.toISOString(),
        });
        mockExchangeObserve.mockResolvedValue(
          advanced
            ? {
                exchangeId: 'local-exchange',
                from: 'pending',
                to: CredentialExchangeState.RequestReceived,
              }
            : null,
        );

        const result = await service.offer(tenantId, buildDto());

        if (advanced) {
          expect(mockSendInTransaction).toHaveBeenCalledWith(
            mockManager,
            JOB_QUEUES.WEBHOOK_DISPATCH,
            expect.objectContaining({
              tenantId,
              event: 'credential-exchange.request-received',
              resourceId: 'local-exchange',
            }),
          );
          expect(mockSendInTransaction).toHaveBeenCalledTimes(1);
        } else {
          expect(mockSendInTransaction).not.toHaveBeenCalled();
        }
        expect(result.state).toBe(OperationState.PROCESSING);
        expect(mockEventEmit).not.toHaveBeenCalled();
      },
    );

    it('creates the Operation and Credential and sends the external (not local) credential definition id to the adapter', async () => {
      mockOfferCredential.mockResolvedValue({
        id: 'exchange-1',
        externalId,
        state: CredentialExchangeState.OfferSent,
        format: PortCredentialFormat.AnonCreds,
        attributes: [],
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
      });
      mockTransitionStateIfForward.mockResolvedValue(
        buildOperation({ state: OperationState.PROCESSING, externalId }),
      );

      const result = await service.offer(tenantId, buildDto());

      expect(mockCreateOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          type: OPERATION_TYPE.CREDENTIAL_OFFER,
        }),
        mockManager,
      );
      expect(mockCredentialCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          issuanceProfileId: profileId,
          connectionId,
          connectorId,
          format: CredentialDefinitionFormat.ANONCREDS,
          state: CredentialState.OFFERED,
          operationId,
        }),
        mockManager,
      );
      expect(mockOfferCredential).toHaveBeenCalledWith(
        expect.objectContaining({ connectorId, tenantId }),
        expect.objectContaining({
          credentialDefinitionId: externalCredentialDefinitionId,
        }),
      );
      // The still-in-flight (offer-sent) outcome has no guarded credential
      // transition to piggy-back externalId onto, so it must go through
      // setExternalId instead, and no webhook/event fires prematurely.
      expect(mockSetExternalId).toHaveBeenCalledWith(
        credentialId,
        tenantId,
        externalId,
        mockManager,
      );
      expect(mockUpdateStateIfForward).not.toHaveBeenCalled();
      expect(mockSendInTransaction).not.toHaveBeenCalled();
      expect(mockEventEmit).not.toHaveBeenCalled();
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          action: AuditAction.ISSUE,
          resourceType: 'credential',
          resourceId: credentialId,
        }),
      );
      expect(result.state).toBe(OperationState.PROCESSING);
    });

    it('completes synchronously, transitions the credential to ISSUED, dispatches the webhook and emits the domain event when won', async () => {
      mockOfferCredential.mockResolvedValue({
        id: 'exchange-1',
        externalId,
        state: CredentialExchangeState.CredentialIssued,
        format: PortCredentialFormat.AnonCreds,
        attributes: [],
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
      });
      const completedOperation = buildOperation({
        state: OperationState.COMPLETED,
        externalId,
      });
      mockTransitionStateIfForward.mockResolvedValue(completedOperation);

      const result = await service.offer(tenantId, buildDto());

      expect(mockUpdateStateIfForward).toHaveBeenCalledWith(
        credentialId,
        tenantId,
        CredentialState.ISSUED,
        credentialStatesBelow(CredentialState.ISSUED),
        expect.objectContaining({ externalId }),
        mockManager,
      );
      expect(mockSendInTransaction).toHaveBeenCalledWith(
        mockManager,
        JOB_QUEUES.WEBHOOK_DISPATCH,
        expect.objectContaining({ tenantId, event: 'credential.issued' }),
      );
      expect(mockEventEmit).toHaveBeenCalledWith('credential.issued', {
        tenantId,
        externalId,
      });
      expect(mockSendInTransaction).toHaveBeenCalledWith(
        mockManager,
        JOB_QUEUES.CREDENTIAL_ISSUANCE,
        { tenantId, credentialId },
        { singletonKey: credentialId },
      );
      expect(result).toBe(completedOperation);
    });

    it('does not fire the webhook or domain event when a concurrent delivery already won the transition', async () => {
      mockOfferCredential.mockResolvedValue({
        id: 'exchange-1',
        externalId,
        state: CredentialExchangeState.CredentialIssued,
        format: PortCredentialFormat.AnonCreds,
        attributes: [],
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
      });
      mockTransitionStateIfForward.mockResolvedValue(null);
      const alreadySettled = buildOperation({
        state: OperationState.COMPLETED,
        externalId,
      });
      mockOperationFindById.mockResolvedValue(alreadySettled);

      const result = await service.offer(tenantId, buildDto());

      expect(mockSendInTransaction).not.toHaveBeenCalled();
      expect(mockEventEmit).not.toHaveBeenCalled();
      expect(result).toBe(alreadySettled);
    });

    it.each([CredentialExchangeState.Abandoned, CredentialExchangeState.Done])(
      'schedules cleanup for a terminal offer response without a webhook (%s)',
      async (state) => {
        mockCreateOperation.mockResolvedValue(
          buildOperation({ exchangeId: 'local-exchange' }),
        );
        mockOfferCredential.mockResolvedValue({
          id: externalId,
          externalId,
          state,
          format: PortCredentialFormat.AnonCreds,
          attributes: [],
          createdAt: createdAt.toISOString(),
          updatedAt: createdAt.toISOString(),
        });
        mockTransitionStateIfForward.mockResolvedValue(buildOperation());
        const exchange = {
          id: 'local-exchange',
          format: 'anoncreds',
          protocol: 'didcomm',
          cleanupState: null,
        };
        mockFindForCleanup.mockResolvedValue(exchange);

        await service.offer(tenantId, buildDto());

        expect(mockFindForCleanup).toHaveBeenCalledWith(
          tenantId,
          connectorId,
          externalId,
          mockManager,
          'local-exchange',
        );
        expect(mockExchangeSave).toHaveBeenCalledWith(
          expect.objectContaining({
            cleanupState: ExchangeCleanupState.PENDING,
          }),
          mockManager,
        );
        expect(mockSendInTransaction).toHaveBeenCalledWith(
          mockManager,
          JOB_QUEUES.CREDENTIAL_EXCHANGE_CLEANUP,
          {
            tenantId,
            connectorId,
            exchangeId: 'local-exchange',
            externalId,
            state,
          },
          { singletonKey: 'local-exchange' },
        );
      },
    );

    it('records the sent offer on its linked durable exchange', async () => {
      mockCreateOperation.mockResolvedValue(
        buildOperation({ exchangeId: 'local-exchange' }),
      );
      mockOfferCredential.mockResolvedValue({
        id: 'exchange-1',
        externalId,
        state: CredentialExchangeState.OfferSent,
        format: PortCredentialFormat.AnonCreds,
        attributes: [],
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
      });

      await service.offer(tenantId, buildDto());

      expect(mockExchangeObserve).toHaveBeenCalledWith(
        tenantId,
        connectorId,
        externalId,
        CredentialExchangeState.OfferSent,
        mockManager,
        'local-exchange',
      );
    });
  });

  describe('adapter error handling', () => {
    it('guards the transition to FAILED, dispatches a failure webhook and emits audit, without rethrowing', async () => {
      const adapterError = new TimeoutError('agent unreachable');
      mockOfferCredential.mockRejectedValue(adapterError);
      const failedOperation = buildOperation({ state: OperationState.FAILED });
      mockTransitionStateIfForward.mockResolvedValue(failedOperation);

      const result = await service.offer(tenantId, buildDto());

      expect(mockTransitionStateIfForward).toHaveBeenCalledWith(
        operationId,
        OperationState.FAILED,
        operationStatesBelow(OperationState.FAILED),
        expect.objectContaining({ code: adapterError.code }),
        mockManager,
        undefined,
        [
          { type: 'offer', state: 'failed' },
          { type: 'request', state: 'pending' },
          { type: 'issue', state: 'pending' },
        ],
      );
      expect(mockUpdateStateIfForward).toHaveBeenCalledWith(
        credentialId,
        tenantId,
        CredentialState.FAILED,
        credentialStatesBelow(CredentialState.FAILED),
        { at: expect.any(Date) },
        mockManager,
      );
      expect(mockSendInTransaction).toHaveBeenCalledWith(
        mockManager,
        JOB_QUEUES.WEBHOOK_DISPATCH,
        expect.objectContaining({
          tenantId,
          event: 'credential.offer.failed',
        }),
      );
      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          action: AuditAction.ISSUE,
          resourceType: 'credential',
          resourceId: credentialId,
        }),
      );
      expect(result).toBe(failedOperation);
    });

    it('marks the linked durable exchange failed with the operation', async () => {
      mockCreateOperation.mockResolvedValue(
        buildOperation({ exchangeId: 'local-exchange' }),
      );
      mockOfferCredential.mockRejectedValue(
        new TimeoutError('agent unreachable'),
      );
      mockTransitionStateIfForward.mockResolvedValue(
        buildOperation({ state: OperationState.FAILED }),
      );

      await service.offer(tenantId, buildDto());

      expect(mockMarkFailed).toHaveBeenCalledWith(
        tenantId,
        'local-exchange',
        mockManager,
      );
    });

    it('propagates a non-adapter error from the adapter call untouched', async () => {
      const unexpected = new Error('socket hang up');
      mockOfferCredential.mockRejectedValue(unexpected);

      await expect(service.offer(tenantId, buildDto())).rejects.toBe(
        unexpected,
      );
      expect(mockTransitionStateIfForward).not.toHaveBeenCalled();
    });
  });
});
