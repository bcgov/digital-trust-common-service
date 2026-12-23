import {
  ConnectorUnavailableError,
  CredentialFormat,
  RevocationRegistryNotFoundError,
} from '@app/credential-ports';
import type {
  EntryOutcome,
  PublishRevocationsResult,
} from '@app/credential-ports';
import {
  ConflictException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';

import { AdapterRegistry } from '../adapter-registry/adapter-registry.service';
import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { IssuanceProfileRepository } from '../issuance-profile/issuance-profile.repository';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';

import { CredentialRevocationPublishService } from './credential-revocation-publish.service';
import { CredentialRevokeIdempotencyRepository } from './credential-revoke-idempotency.repository';
import { CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';

describe('CredentialRevocationPublishService', () => {
  let service: CredentialRevocationPublishService;
  let mockFindProfileForTenant: jest.Mock;
  let mockFindPending: jest.Mock;
  let mockUpdateStateIfForward: jest.Mock;
  let mockResolveAdapter: jest.Mock;
  let mockPublishRevocations: jest.Mock;
  let mockCreateOperation: jest.Mock;
  let mockCreateCompleted: jest.Mock;
  let mockTransitionState: jest.Mock;
  let mockAuditEmit: jest.Mock;
  let mockDeleteExpiredIdempotency: jest.Mock;
  let mockFindIdempotency: jest.Mock;
  let mockCreateIdempotency: jest.Mock;
  let mockSaveIdempotency: jest.Mock;
  let mockTransaction: jest.Mock;
  let mockManagerQuery: jest.Mock;
  const manager = {
    name: 'tx-manager',
    query: (...args: unknown[]): Promise<unknown> =>
      mockManagerQuery(...args) as Promise<unknown>,
  };

  const tenantId = '123e4567-e89b-12d3-a456-426614174001';
  const profileId = '123e4567-e89b-12d3-a456-426614174002';
  const connectorId = '123e4567-e89b-12d3-a456-426614174004';
  const secondConnectorId = '123e4567-e89b-12d3-a456-426614174005';
  const idempotencyKey = '11111111-1111-4111-8111-111111111111';
  const createdAt = new Date('2024-01-01T00:00:00.000Z');
  const connectorContext = {
    connectorId,
    tenantId,
    endpointUrl: 'https://traction.example.com',
    credentials: {},
  };

  const published = (
    ...entries: readonly [string, string][]
  ): PublishRevocationsResult => ({
    outcomes: entries.map(([statusListId, index]): EntryOutcome => ({
      entry: { statusListId, index },
      kind: 'published',
    })),
  });

  const pendingCredential = (
    id: string,
    revRegId: string | null,
    credRevId: string | null,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    id,
    tenantId,
    connectorId,
    format: CredentialDefinitionFormat.ANONCREDS,
    state: CredentialState.ISSUED,
    metadata: { _issuance: { rev_reg_id: revRegId, cred_rev_id: credRevId } },
    connection: null,
    ...overrides,
  });

  const makeOperation = (
    state: OperationState,
    result: Record<string, unknown> | null = null,
  ): Operation =>
    ({
      id: 'op-publish-1',
      tenantId,
      batchId: null,
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      state,
      request: { method: 'POST', path: '/publish', body: {} },
      result,
      externalId: null,
      viewedAt: null,
      expiresAt: new Date('2024-01-04T00:00:00.000Z'),
      createdAt,
      updatedAt: createdAt,
    }) as Operation;

  beforeEach(async () => {
    mockFindProfileForTenant = jest.fn().mockResolvedValue({ id: profileId });
    mockFindPending = jest.fn().mockResolvedValue([]);
    mockUpdateStateIfForward = jest.fn().mockResolvedValue(true);
    mockPublishRevocations = jest.fn();
    mockResolveAdapter = jest.fn().mockResolvedValue({
      adapter: { publishRevocations: mockPublishRevocations },
      context: connectorContext,
    });
    mockCreateOperation = jest
      .fn()
      .mockResolvedValue(makeOperation(OperationState.PENDING));
    mockCreateCompleted = jest
      .fn()
      .mockImplementation((_input, result: Record<string, unknown>) =>
        Promise.resolve(makeOperation(OperationState.COMPLETED, result)),
      );
    mockTransitionState = jest
      .fn()
      .mockImplementation(
        (_id, state: OperationState, result: Record<string, unknown>) =>
          Promise.resolve(makeOperation(state, result)),
      );
    mockAuditEmit = jest.fn();
    mockDeleteExpiredIdempotency = jest.fn().mockResolvedValue(undefined);
    mockFindIdempotency = jest.fn().mockResolvedValue(null);
    mockCreateIdempotency = jest.fn((record: unknown) => record);
    mockSaveIdempotency = jest
      .fn()
      .mockImplementation((record: unknown) => Promise.resolve(record));
    mockManagerQuery = jest
      .fn()
      .mockResolvedValue([{ pg_advisory_xact_lock: '' }]);
    mockTransaction = jest.fn(
      (work: (txManager: unknown) => Promise<unknown>) => work(manager),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CredentialRevocationPublishService,
        {
          provide: IssuanceProfileRepository,
          useValue: { findByIdForTenant: mockFindProfileForTenant },
        },
        {
          provide: CredentialRepository,
          useValue: {
            findPendingRevocationPublish: mockFindPending,
            updateStateIfForward: mockUpdateStateIfForward,
          },
        },
        {
          provide: CredentialRevokeIdempotencyRepository,
          useValue: {
            deleteExpiredForTenant: mockDeleteExpiredIdempotency,
            findForTenant: mockFindIdempotency,
            create: mockCreateIdempotency,
            save: mockSaveIdempotency,
          },
        },
        {
          provide: AdapterRegistry,
          useValue: { resolve: mockResolveAdapter },
        },
        {
          provide: OperationService,
          useValue: {
            createOperation: mockCreateOperation,
            createCompleted: mockCreateCompleted,
            transitionState: mockTransitionState,
          },
        },
        {
          provide: DomainAuditService,
          useValue: { emit: mockAuditEmit },
        },
        {
          provide: DataSource,
          useValue: {
            transaction: mockTransaction,
          },
        },
      ],
    }).compile();

    service = module.get(CredentialRevocationPublishService);
  });

  it('revokes and publishes only the selected profile credentials, then marks them revoked', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', 'rev-reg-1', '1', {
        connection: { externalConnectionId: 'acapy-conn-1' },
      }),
      pendingCredential('cred-2', 'rev-reg-1', '2'),
    ]);
    mockPublishRevocations.mockResolvedValue(
      published(['rev-reg-1', '1'], ['rev-reg-1', '2']),
    );

    const { statusCode, body: operation } = await service.publish(tenantId, {
      issuanceProfileId: profileId,
    });

    expect(statusCode).toBe(HttpStatus.OK);
    expect(mockFindProfileForTenant).toHaveBeenCalledWith(tenantId, profileId);
    expect(mockFindPending).toHaveBeenCalledWith(tenantId, {
      formats: [CredentialDefinitionFormat.ANONCREDS],
      issuanceProfileId: profileId,
    });
    expect(mockResolveAdapter).toHaveBeenCalledWith(
      tenantId,
      CredentialFormat.AnonCreds,
      { connectorId },
    );
    expect(mockPublishRevocations).toHaveBeenCalledWith(connectorContext, {
      entries: [
        {
          statusListId: 'rev-reg-1',
          index: '1',
          notifyConnectionId: 'acapy-conn-1',
        },
        { statusListId: 'rev-reg-1', index: '2' },
      ],
    });
    for (const id of ['cred-1', 'cred-2']) {
      expect(mockUpdateStateIfForward).toHaveBeenCalledWith(
        id,
        tenantId,
        CredentialState.REVOKED,
        [CredentialState.ISSUED],
        { at: expect.any(Date) as Date },
        manager,
      );
    }
    expect(operation.state).toBe(OperationState.COMPLETED);
    expect(operation.result).toEqual({
      publishedCount: 2,
      published: { 'rev-reg-1': ['1', '2'] },
      revokedCredentialIds: ['cred-1', 'cred-2'],
      issuanceProfileId: profileId,
    });
    expect(mockAuditEmit).toHaveBeenCalledWith({
      tenantId,
      action: AuditAction.REVOKE,
      resourceType: 'revocation_list',
      resourceId: profileId,
      metadata: {
        operationId: operation.id,
        state: OperationState.COMPLETED,
        publishedCount: 2,
        issuanceProfileId: profileId,
      },
    });
  });

  it('publishes tenant-wide pending credentials once per connector', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', 'rev-reg-1', '1'),
      pendingCredential('cred-2', 'rev-reg-2', '5', {
        connectorId: secondConnectorId,
      }),
    ]);
    mockPublishRevocations
      .mockResolvedValueOnce(published(['rev-reg-1', '1']))
      .mockResolvedValueOnce(published(['rev-reg-2', '5']));

    const { body: operation } = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockFindProfileForTenant).not.toHaveBeenCalled();
    expect(mockFindPending).toHaveBeenCalledWith(tenantId, {
      formats: [CredentialDefinitionFormat.ANONCREDS],
    });
    expect(mockResolveAdapter).toHaveBeenCalledTimes(2);
    expect(mockResolveAdapter).toHaveBeenCalledWith(
      tenantId,
      CredentialFormat.AnonCreds,
      { connectorId: secondConnectorId },
    );
    expect(operation.result).toMatchObject({
      publishedCount: 2,
      published: { 'rev-reg-1': ['1'], 'rev-reg-2': ['5'] },
    });
  });

  it('leaves credentials the connector did not publish pending and fails the operation', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', 'rev-reg-1', '1'),
      pendingCredential('cred-2', 'rev-reg-1', '2'),
    ]);
    mockPublishRevocations.mockResolvedValue(published(['rev-reg-1', '1']));

    const { body: operation } = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockUpdateStateIfForward).toHaveBeenCalledTimes(1);
    expect(mockUpdateStateIfForward).toHaveBeenCalledWith(
      'cred-1',
      tenantId,
      CredentialState.REVOKED,
      [CredentialState.ISSUED],
      expect.anything(),
      manager,
    );
    expect(operation.state).toBe(OperationState.FAILED);
    expect(operation.result).toMatchObject({
      code: 'REVOCATION_NOT_PUBLISHED',
      publishedCount: 1,
      revokedCredentialIds: ['cred-1'],
      failures: [
        expect.objectContaining({
          code: 'REVOCATION_NOT_PUBLISHED',
          credentialIds: ['cred-2'],
        }),
      ],
    });
  });

  it('reports a rejected entry by its revocation code and revokes the rest', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', 'rev-reg-1', '1'),
      pendingCredential('cred-2', 'rev-reg-2', '2'),
    ]);
    mockPublishRevocations.mockResolvedValue({
      outcomes: [
        ...published(['rev-reg-1', '1']).outcomes,
        {
          entry: { statusListId: 'rev-reg-2', index: '2' },
          kind: 'rejected',
          error: new RevocationRegistryNotFoundError(),
        },
      ],
    });

    const { body: operation } = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(operation.result).toMatchObject({
      code: 'REVOCATION_REGISTRY_NOT_FOUND',
      revokedCredentialIds: ['cred-1'],
      failures: [expect.objectContaining({ credentialIds: ['cred-2'] })],
    });
  });

  it('fails without calling the connector when no pending credential has a status list entry', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', null, null),
    ]);

    const { body: operation } = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockResolveAdapter).not.toHaveBeenCalled();
    expect(mockCreateCompleted).not.toHaveBeenCalled();
    expect(operation.state).toBe(OperationState.FAILED);
    expect(operation.result).toMatchObject({
      code: 'REVOCATION_NOT_SUPPORTED',
      failures: [expect.objectContaining({ credentialIds: ['cred-1'] })],
    });
  });

  it('fails the target closed when the connector defers publishing asynchronously', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', 'rev-reg-1', '1'),
    ]);
    mockPublishRevocations.mockResolvedValue({
      outcomes: [
        {
          entry: { statusListId: 'rev-reg-1', index: '1' },
          kind: 'pending',
        },
      ],
    });

    const { body: operation } = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockUpdateStateIfForward).not.toHaveBeenCalled();
    expect(operation.state).toBe(OperationState.FAILED);
    expect(operation.result).toMatchObject({
      code: 'ASYNC_PUBLISH_UNSUPPORTED',
      failures: [
        expect.objectContaining({
          connectorId,
          format: CredentialFormat.AnonCreds,
          credentialIds: ['cred-1'],
        }),
      ],
    });
  });

  it('completes as a noop when nothing is pending', async () => {
    const { statusCode, body: operation } = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(statusCode).toBe(HttpStatus.OK);
    expect(mockCreateOperation).not.toHaveBeenCalled();
    expect(mockResolveAdapter).not.toHaveBeenCalled();
    expect(operation.state).toBe(OperationState.COMPLETED);
    expect(operation.result).toEqual({
      publishedCount: 0,
      published: {},
      revokedCredentialIds: [],
    });
  });

  it('throws 404 when the issuance profile does not belong to the tenant', async () => {
    mockFindProfileForTenant.mockResolvedValue(null);

    await expect(
      service.publish(tenantId, { issuanceProfileId: profileId }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(mockFindPending).not.toHaveBeenCalled();
    expect(mockCreateOperation).not.toHaveBeenCalled();
  });

  it('records partial results when one connector succeeds and another fails', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', 'rev-reg-1', '1'),
      pendingCredential('cred-2', 'rev-reg-2', '1', {
        connectorId: secondConnectorId,
      }),
    ]);
    mockPublishRevocations
      .mockResolvedValueOnce(published(['rev-reg-1', '1']))
      .mockRejectedValueOnce(
        new ConnectorUnavailableError('Traction is down', {
          connectorId: secondConnectorId,
        }),
      );

    const { body: operation } = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(operation.state).toBe(OperationState.FAILED);
    expect(operation.result).toMatchObject({
      code: 'CONNECTOR_UNAVAILABLE',
      publishedCount: 1,
      revokedCredentialIds: ['cred-1'],
      failures: [
        expect.objectContaining({
          code: 'CONNECTOR_UNAVAILABLE',
          connectorId: secondConnectorId,
          credentialIds: ['cred-2'],
        }),
      ],
    });
  });

  it('records unexpected errors as UNEXPECTED_ERROR without throwing', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', 'rev-reg-1', '1'),
    ]);
    mockPublishRevocations.mockRejectedValue(new Error('boom'));

    const { body: operation } = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockTransitionState).toHaveBeenCalledWith(
      'op-publish-1',
      OperationState.FAILED,
      expect.objectContaining({ code: 'UNEXPECTED_ERROR' }),
    );
    expect(operation.state).toBe(OperationState.FAILED);
  });

  it('records UNEXPECTED_ERROR when persisting revoked state fails after publish', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', 'rev-reg-1', '1'),
    ]);
    mockPublishRevocations.mockResolvedValue(published(['rev-reg-1', '1']));
    mockTransaction.mockRejectedValueOnce(new Error('db write failed'));

    const { body: operation } = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(operation.state).toBe(OperationState.FAILED);
    expect(operation.result).toMatchObject({
      code: 'UNEXPECTED_ERROR',
      publishedCount: 0,
      revokedCredentialIds: [],
      failures: [
        expect.objectContaining({
          code: 'UNEXPECTED_ERROR',
          credentialIds: ['cred-1'],
        }),
      ],
    });
  });

  it('stores and replays a response when the same Idempotency-Key is reused with the same filter', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', 'rev-reg-1', '1'),
    ]);
    mockPublishRevocations.mockResolvedValue(published(['rev-reg-1', '1']));

    const first = await service.publish(
      tenantId,
      { issuanceProfileId: profileId },
      idempotencyKey,
    );

    expect(mockSaveIdempotency).toHaveBeenCalledTimes(1);
    const savedRecord = mockSaveIdempotency.mock.calls[0][0] as {
      requestHash: string;
      responseStatus: HttpStatus.OK | HttpStatus.ACCEPTED;
      responseBody: Record<string, unknown>;
      expiresAt: Date;
    };
    mockFindIdempotency.mockResolvedValueOnce(savedRecord);

    const replay = await service.publish(
      tenantId,
      { issuanceProfileId: profileId },
      idempotencyKey,
    );

    expect(replay).toEqual(first);
    expect(mockPublishRevocations).toHaveBeenCalledTimes(1);
    expect(mockCreateOperation).toHaveBeenCalledTimes(1);
    expect(mockManagerQuery).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
      [tenantId, idempotencyKey],
    );
  });

  it('rejects a reused Idempotency-Key with a different request filter with 409', async () => {
    const first = await service.publish(
      tenantId,
      { issuanceProfileId: null },
      idempotencyKey,
    );
    expect(first.statusCode).toBe(HttpStatus.OK);
    const savedRecord = mockSaveIdempotency.mock.calls[0][0] as {
      requestHash: string;
      responseStatus: HttpStatus.OK | HttpStatus.ACCEPTED;
      responseBody: Record<string, unknown>;
      expiresAt: Date;
    };
    mockFindIdempotency.mockResolvedValueOnce(savedRecord);

    await expect(
      service.publish(
        tenantId,
        { issuanceProfileId: profileId },
        idempotencyKey,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(mockFindPending).toHaveBeenCalledTimes(1);
  });
});
