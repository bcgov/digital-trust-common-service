import { createHash } from 'node:crypto';

import { HttpStatus, ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource, EntityManager } from 'typeorm';

import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';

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

  const buildOperation = (): Operation =>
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
      results: ids.map((id) => ({
        credential_id: id,
        status: 'marked_for_revocation',
      })),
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
          useValue: { createCompleted: mockCreateCompleted },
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
    expect(response).toEqual({
      statusCode: HttpStatus.OK,
      body: {
        results: [
          { credential_id: credentialId, status: 'marked_for_revocation' },
        ],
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

    expect(response.body.results).toEqual([
      {
        credential_id: credentialId,
        status: 'failed',
        error: {
          code: 'CREDENTIAL_NOT_FOUND',
          message: 'Credential not found',
        },
      },
      {
        credential_id: secondCredentialId,
        status: 'failed',
        error: {
          code: 'REVOCATION_NOT_SUPPORTED',
          message: "Credential format 'sd-jwt' does not support revocation",
        },
      },
    ]);
    expect(mockFindByIdForTenantForUpdate).toHaveBeenCalledTimes(2);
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

    expect(response.body.results[0].status).toBe('marked_for_revocation');
    expect(mockCreateCompleted).not.toHaveBeenCalled();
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
        responseBody: response.body,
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
    mockIdempotencyFind.mockResolvedValue(
      buildIdempotencyRecord(hashIds(ids), ids),
    );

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

    expect(response.body).toEqual(record.responseBody);
    expect(response.statusCode).toBe(record.responseStatus);
  });
});
