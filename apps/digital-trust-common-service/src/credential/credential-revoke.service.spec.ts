import { createHash } from 'node:crypto';

import { HttpStatus, ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource, EntityManager } from 'typeorm';

import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import {
  CreateOperationInput,
  OperationService,
} from '../operation/operation.service';

import {
  CREDENTIAL_REVOKE_IDEMPOTENCY_UNIQUE_INDEX,
  CredentialRevokeIdempotency,
} from './credential-revoke-idempotency.entity';
import { CredentialRevokeIdempotencyRepository } from './credential-revoke-idempotency.repository';
import { CredentialRevokeService } from './credential-revoke.service';
import { Credential, CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';

describe('CredentialRevokeService', () => {
  let service: CredentialRevokeService;
  let mockFindByIdForTenantForUpdate: jest.Mock;
  let mockCredentialSave: jest.Mock;
  let mockIdempotencyCreate: jest.Mock;
  let mockIdempotencyFind: jest.Mock;
  let mockDeleteExpired: jest.Mock;
  let mockIdempotencySave: jest.Mock;
  let mockCreateCompleted: jest.Mock;
  let mockCreateOperation: jest.Mock;
  let mockTransitionState: jest.Mock;
  let mockAuditEmit: jest.Mock;
  let mockTransaction: jest.Mock;
  const manager = {} as EntityManager;

  const tenantId = '123e4567-e89b-42d3-a456-426614174001';
  const credentialId = '123e4567-e89b-42d3-a456-426614174000';
  const secondCredentialId = '123e4567-e89b-42d3-a456-426614174002';
  const createdAt = new Date('2024-01-01T00:00:00.000Z');

  const buildCredential = (overrides: Partial<Credential> = {}): Credential =>
    ({
      id: credentialId,
      tenantId,
      connectorId: '123e4567-e89b-42d3-a456-426614174003',
      externalId: 'external-credential-1',
      format: CredentialDefinitionFormat.ANONCREDS,
      state: CredentialState.ISSUED,
      operationId: 'offer-op-1',
      metadata: {},
      issuedAt: createdAt,
      revokedAt: null,
      createdAt,
      updatedAt: createdAt,
      ...overrides,
    }) as Credential;

  const buildOperation = (overrides: Partial<Operation> = {}): Operation =>
    ({
      id: 'revoke-op-1',
      tenantId,
      batchId: null,
      type: OPERATION_TYPE.CREDENTIAL_REVOKE,
      state: OperationState.COMPLETED,
      request: { method: 'POST', path: '/revoke', body: {} },
      result: { status: 'marked_for_revocation' },
      externalId: 'external-credential-1',
      viewedAt: null,
      expiresAt: new Date('2024-01-04T00:00:00.000Z'),
      createdAt,
      updatedAt: createdAt,
      ...overrides,
    }) as Operation;

  const hashIds = (ids: string[]): string =>
    createHash('sha256').update(JSON.stringify({ ids })).digest('hex');

  const buildIdempotencyRecord = (
    requestHash: string,
    ids: string[],
    expiresAt = new Date('2030-01-01T00:00:00.000Z'),
  ): CredentialRevokeIdempotency => ({
    id: 'revoke-idem-1',
    tenantId,
    idempotencyKey: '11111111-1111-4111-8111-111111111111',
    requestHash,
    responseStatus: HttpStatus.OK,
    responseBody: {
      id: 'batch-op-1',
      batchId: null,
      type: OPERATION_TYPE.CREDENTIAL_REVOKE_BATCH,
      state: OperationState.COMPLETED,
      steps: [],
      createdAt: createdAt.toISOString(),
      updatedAt: createdAt.toISOString(),
      result: {
        results: ids.map((id) => ({
          credential_id: id,
          status: 'marked_for_revocation',
        })),
      },
    },
    expiresAt,
    createdAt,
  });

  beforeEach(async () => {
    mockFindByIdForTenantForUpdate = jest.fn();
    mockCredentialSave = jest
      .fn()
      .mockImplementation((credential: Credential) =>
        Promise.resolve(credential),
      );
    mockIdempotencyCreate = jest
      .fn()
      .mockImplementation(
        (record: Partial<CredentialRevokeIdempotency>) => record,
      );
    mockIdempotencyFind = jest.fn().mockResolvedValue(null);
    mockDeleteExpired = jest.fn().mockResolvedValue(undefined);
    mockIdempotencySave = jest
      .fn()
      .mockImplementation((record: CredentialRevokeIdempotency) =>
        Promise.resolve(record),
      );
    mockCreateCompleted = jest.fn().mockResolvedValue(buildOperation());
    let childNumber = 0;
    mockCreateOperation = jest
      .fn()
      .mockImplementation((input: CreateOperationInput) =>
        Promise.resolve(
          buildOperation({
            ...input,
            id:
              input.type === OPERATION_TYPE.CREDENTIAL_REVOKE_BATCH
                ? 'batch-op-1'
                : `failed-op-${++childNumber}`,
            state: OperationState.PENDING,
          }),
        ),
      );
    mockTransitionState = jest.fn().mockImplementation((id, state, result) =>
      Promise.resolve(
        buildOperation({
          id,
          type:
            id === 'batch-op-1'
              ? OPERATION_TYPE.CREDENTIAL_REVOKE_BATCH
              : OPERATION_TYPE.CREDENTIAL_REVOKE,
          state,
          result,
        }),
      ),
    );
    mockAuditEmit = jest.fn().mockResolvedValue(undefined);
    mockTransaction = jest.fn(
      async <T>(callback: (txManager: EntityManager) => Promise<T>) =>
        callback(manager),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CredentialRevokeService,
        {
          provide: CredentialRepository,
          useValue: {
            findByIdForTenant: mockFindByIdForTenantForUpdate,
            save: mockCredentialSave,
          },
        },
        {
          provide: CredentialRevokeIdempotencyRepository,
          useValue: {
            create: mockIdempotencyCreate,
            findForTenant: mockIdempotencyFind,
            deleteExpiredForTenant: mockDeleteExpired,
            save: mockIdempotencySave,
          },
        },
        {
          provide: OperationService,
          useValue: {
            createCompleted: mockCreateCompleted,
            createOperation: mockCreateOperation,
            transitionState: mockTransitionState,
          },
        },
        {
          provide: DomainAuditService,
          useValue: { emit: mockAuditEmit },
        },
        {
          provide: DataSource,
          useValue: { transaction: mockTransaction },
        },
      ],
    }).compile();

    service = module.get(CredentialRevokeService);
  });

  it('marks a credential in metadata without publishing or changing its state', async () => {
    const credential = buildCredential({ metadata: { retained: true } });
    mockFindByIdForTenantForUpdate.mockResolvedValue(credential);

    const response = await service.revoke(tenantId, [credentialId]);

    expect(mockFindByIdForTenantForUpdate).toHaveBeenCalledWith(
      credentialId,
      tenantId,
      manager,
    );
    expect(response).toMatchObject({
      statusCode: HttpStatus.OK,
      body: {
        id: 'batch-op-1',
        type: OPERATION_TYPE.CREDENTIAL_REVOKE_BATCH,
        state: OperationState.COMPLETED,
        result: {
          results: [
            {
              credential_id: credentialId,
              status: 'marked_for_revocation',
              operation_id: 'revoke-op-1',
            },
          ],
        },
      },
    });
    expect(credential.state).toBe(CredentialState.ISSUED);
    expect(credential.revokedAt).toBeNull();
    expect(credential.metadata).toMatchObject({
      retained: true,
      revocation_request: {
        status: 'marked_for_revocation',
        operation_id: 'revoke-op-1',
      },
    });
    expect(mockCreateCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        type: OPERATION_TYPE.CREDENTIAL_REVOKE,
        batchId: 'batch-op-1',
        request: expect.objectContaining({
          path: '/api/v1/tenants/123e4567-e89b-42d3-a456-426614174001/credentials/revoke',
          body: { ids: [credentialId] },
        }),
      }),
      { credential_id: credentialId, status: 'marked_for_revocation' },
      manager,
    );
    expect(mockCredentialSave).toHaveBeenCalledWith(credential, manager);
    expect(mockAuditEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        action: AuditAction.REVOKE,
        resourceType: 'credential',
        resourceId: credentialId,
      }),
      manager,
    );
  });

  it('uses the request start time for every batch mark and idempotency expiry', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
    try {
      const first = buildCredential();
      const second = buildCredential({ id: secondCredentialId });
      mockFindByIdForTenantForUpdate.mockImplementation((id: string) => {
        jest.advanceTimersByTime(1000);
        return Promise.resolve(id === credentialId ? first : second);
      });

      await service.revoke(
        tenantId,
        [credentialId, secondCredentialId],
        '11111111-1111-4111-8111-111111111111',
      );

      for (const value of [first, second]) {
        expect(value.metadata.revocation_request).toMatchObject({
          requested_at: '2024-01-01T00:00:00.000Z',
        });
      }
      expect(mockDeleteExpired).toHaveBeenCalledWith(
        tenantId,
        new Date('2024-01-01T00:00:00.000Z'),
        manager,
      );
      expect(mockIdempotencySave).toHaveBeenCalledWith(
        expect.objectContaining({
          expiresAt: new Date('2024-01-02T00:00:00.000Z'),
        }),
        manager,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('returns ordered per-item failures without stopping later IDs', async () => {
    const unsupported = buildCredential({
      id: secondCredentialId,
      format: CredentialDefinitionFormat.SD_JWT,
    });
    mockFindByIdForTenantForUpdate.mockImplementation(async (id: string) =>
      id === credentialId ? null : Promise.resolve(unsupported),
    );

    const response = await service.revoke(tenantId, [
      credentialId,
      secondCredentialId,
    ]);

    expect(response.body).toMatchObject({
      state: OperationState.FAILED,
      result: {
        results: [
          {
            credential_id: credentialId,
            status: 'failed',
            operation_id: 'failed-op-1',
            error: {
              code: 'CREDENTIAL_NOT_FOUND',
              message: 'Credential not found',
            },
          },
          {
            credential_id: secondCredentialId,
            status: 'failed',
            operation_id: 'failed-op-2',
            error: {
              code: 'REVOCATION_NOT_SUPPORTED',
              message: "Credential format 'sd-jwt' does not support revocation",
            },
          },
        ],
      },
    });
    expect(mockFindByIdForTenantForUpdate).toHaveBeenCalledTimes(2);
  });

  it('links mixed outcomes to the batch while continuing after a failure', async () => {
    mockFindByIdForTenantForUpdate.mockImplementation((id: string) =>
      Promise.resolve(id === credentialId ? null : buildCredential({ id })),
    );

    const response = await service.revoke(tenantId, [
      credentialId,
      secondCredentialId,
    ]);

    expect(response.body).toMatchObject({
      id: 'batch-op-1',
      state: OperationState.FAILED,
      result: {
        total: 2,
        completed: 1,
        failed: 1,
        errors: [{ id: 'failed-op-1', code: 'CREDENTIAL_NOT_FOUND' }],
        results: [
          {
            credential_id: credentialId,
            status: 'failed',
            operation_id: 'failed-op-1',
          },
          {
            credential_id: secondCredentialId,
            status: 'marked_for_revocation',
            operation_id: 'revoke-op-1',
          },
        ],
      },
    });
    expect(mockCreateCompleted).toHaveBeenCalledWith(
      expect.objectContaining({ batchId: 'batch-op-1' }),
      expect.any(Object),
      manager,
    );
    expect(mockTransitionState).toHaveBeenCalledWith(
      'failed-op-1',
      OperationState.FAILED,
      expect.objectContaining({ code: 'CREDENTIAL_NOT_FOUND' }),
      manager,
      tenantId,
    );
  });

  it('caps the batch error summary without truncating item outcomes', async () => {
    mockFindByIdForTenantForUpdate.mockResolvedValue(null);
    const ids = Array.from(
      { length: 101 },
      (_, index) => `credential-${index}`,
    );

    const response = await service.revoke(tenantId, ids);

    expect(response.body).toMatchObject({
      state: OperationState.FAILED,
      result: {
        total: 101,
        failed: 101,
        errors: expect.arrayContaining([
          {
            id: 'failed-op-1',
            code: 'CREDENTIAL_NOT_FOUND',
            message: 'Credential not found',
          },
        ]),
        results: expect.any(Array),
      },
    });
    if (
      !(response.body instanceof OperationResponseDto) ||
      !response.body.result ||
      !('errors' in response.body.result) ||
      !('results' in response.body.result)
    ) {
      throw new Error('Expected batch operation results');
    }
    expect(response.body.result.errors).toHaveLength(100);
    expect(response.body.result.results).toHaveLength(101);
  });

  it('treats a previously marked credential as a successful no-op', async () => {
    mockFindByIdForTenantForUpdate.mockResolvedValue(
      buildCredential({
        metadata: {
          revocation_request: { status: 'marked_for_revocation' },
        },
      }),
    );

    const response = await service.revoke(tenantId, [credentialId]);

    expect(response.body).toMatchObject({
      result: {
        results: [
          { credential_id: credentialId, status: 'marked_for_revocation' },
        ],
      },
    });
    expect(mockCreateCompleted).toHaveBeenCalledTimes(1);
    expect(mockCredentialSave).not.toHaveBeenCalled();
  });

  it('persists and replays the original response for 24 hours', async () => {
    const ids = [credentialId];
    mockFindByIdForTenantForUpdate.mockResolvedValue(buildCredential());

    const response = await service.revoke(
      tenantId,
      ids,
      '11111111-1111-4111-8111-111111111111',
    );

    expect(response.statusCode).toBe(HttpStatus.OK);
    expect(mockDeleteExpired).toHaveBeenCalledWith(
      tenantId,
      expect.any(Date),
      manager,
    );
    expect(mockIdempotencySave).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        idempotencyKey: '11111111-1111-4111-8111-111111111111',
        requestHash: hashIds(ids),
        responseStatus: HttpStatus.OK,
        responseBody: expect.objectContaining({ id: 'batch-op-1' }),
        expiresAt: expect.any(Date),
      }),
      manager,
    );
    const savedRecord = mockIdempotencySave.mock
      .calls[0][0] as CredentialRevokeIdempotency;
    expect(savedRecord.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(savedRecord.expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + 24 * 60 * 60 * 1000,
    );

    mockFindByIdForTenantForUpdate.mockClear();
    mockCreateCompleted.mockClear();
    mockIdempotencyFind.mockResolvedValue(savedRecord);

    const replay = await service.revoke(
      tenantId,
      ids,
      '11111111-1111-4111-8111-111111111111',
    );

    expect(replay.body).toEqual(response.body);
    expect(replay.statusCode).toBe(response.statusCode);
    expect(mockFindByIdForTenantForUpdate).not.toHaveBeenCalled();
    expect(mockCreateCompleted).not.toHaveBeenCalled();
  });

  it('rejects reusing a key with a different request body', async () => {
    mockIdempotencyFind.mockResolvedValue(
      buildIdempotencyRecord(hashIds([credentialId]), [credentialId]),
    );

    await expect(
      service.revoke(
        tenantId,
        [secondCredentialId],
        '11111111-1111-4111-8111-111111111111',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(mockFindByIdForTenantForUpdate).not.toHaveBeenCalled();
  });

  it('records publish in the batch request and rejects a different publish value on replay', async () => {
    mockFindByIdForTenantForUpdate.mockResolvedValue(buildCredential());
    const key = '11111111-1111-4111-8111-111111111111';

    await service.revoke(tenantId, [credentialId], key, true);

    expect(mockCreateOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: OPERATION_TYPE.CREDENTIAL_REVOKE_BATCH,
        request: expect.objectContaining({
          body: { ids: [credentialId], publish: true },
        }),
      }),
      manager,
    );
    mockIdempotencyFind.mockResolvedValue(mockIdempotencySave.mock.calls[0][0]);
    await expect(
      service.revoke(tenantId, [credentialId], key, false),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a stored response that is not an operation', async () => {
    mockIdempotencyFind.mockResolvedValue({
      ...buildIdempotencyRecord(hashIds([credentialId]), [credentialId]),
      responseBody: {},
    });

    await expect(
      service.revoke(
        tenantId,
        [credentialId],
        '11111111-1111-4111-8111-111111111111',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('replays the winner when concurrent requests claim the same key', async () => {
    const ids = [credentialId];
    const record = buildIdempotencyRecord(hashIds(ids), ids);
    const uniqueViolation = Object.assign(new Error('duplicate key'), {
      driverError: {
        code: '23505',
        constraint: CREDENTIAL_REVOKE_IDEMPOTENCY_UNIQUE_INDEX,
      },
    });
    mockTransaction.mockRejectedValue(uniqueViolation);
    mockIdempotencyFind.mockResolvedValue(record);

    const response = await service.revoke(
      tenantId,
      ids,
      '11111111-1111-4111-8111-111111111111',
    );

    expect(response.body).toMatchObject({
      id: record.responseBody.id,
      result: record.responseBody.result,
    });
    expect(response.statusCode).toBe(record.responseStatus);
  });
});
