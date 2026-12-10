import {
  ConnectorUnavailableError,
  CredentialFormat,
} from '@app/credential-ports';
import { NotFoundException } from '@nestjs/common';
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
  const manager = { name: 'tx-manager' };

  const tenantId = '123e4567-e89b-12d3-a456-426614174001';
  const profileId = '123e4567-e89b-12d3-a456-426614174002';
  const connectorId = '123e4567-e89b-12d3-a456-426614174004';
  const secondConnectorId = '123e4567-e89b-12d3-a456-426614174005';
  const connectorContext = {
    connectorId,
    tenantId,
    endpointUrl: 'https://traction.example.com',
    credentials: {},
  };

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
      type: OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH,
      state,
      result,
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
            transaction: jest.fn(
              (work: (txManager: unknown) => Promise<unknown>) => work(manager),
            ),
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
    mockPublishRevocations.mockResolvedValue({
      status: 'published',
      published: { 'rev-reg-1': ['1', '2'] },
    });

    const operation = await service.publish(tenantId, {
      issuanceProfileId: profileId,
    });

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
      .mockResolvedValueOnce({
        status: 'published',
        published: { 'rev-reg-1': ['1'] },
      })
      .mockResolvedValueOnce({
        status: 'published',
        published: { 'rev-reg-2': ['5'] },
      });

    const operation = await service.publish(tenantId, {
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
    mockPublishRevocations.mockResolvedValue({
      status: 'published',
      published: { 'rev-reg-1': ['1'] },
    });

    const operation = await service.publish(tenantId, {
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

  it('fails without calling the connector when no pending credential has a status list entry', async () => {
    mockFindPending.mockResolvedValue([
      pendingCredential('cred-1', null, null),
    ]);

    const operation = await service.publish(tenantId, {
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
      status: 'pending',
      published: {},
      jobId: 'job-1',
    });

    const operation = await service.publish(tenantId, {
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
    const operation = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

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
      .mockResolvedValueOnce({
        status: 'published',
        published: { 'rev-reg-1': ['1'] },
      })
      .mockRejectedValueOnce(
        new ConnectorUnavailableError('Traction is down', {
          connectorId: secondConnectorId,
        }),
      );

    const operation = await service.publish(tenantId, {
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

    const operation = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockTransitionState).toHaveBeenCalledWith(
      'op-publish-1',
      OperationState.FAILED,
      expect.objectContaining({ code: 'UNEXPECTED_ERROR' }),
    );
    expect(operation.state).toBe(OperationState.FAILED);
  });
});
