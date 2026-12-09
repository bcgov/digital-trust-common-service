import {
  ConnectorUnavailableError,
  CredentialFormat,
} from '@app/credential-ports';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import { AdapterRegistry } from '../adapter-registry/adapter-registry.service';
import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import {
  CredentialDefinition,
  CredentialDefinitionFormat,
} from '../credential-definition/credential-definition.entity';
import { CredentialDefinitionRepository } from '../credential-definition/credential-definition.repository';
import { IssuanceProfileRepository } from '../issuance-profile/issuance-profile.repository';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { Operation, OperationState } from '../operation/operation.entity';
import { OperationService } from '../operation/operation.service';

import { CredentialRevocationPublishService } from './credential-revocation-publish.service';

describe('CredentialRevocationPublishService', () => {
  let service: CredentialRevocationPublishService;
  let mockFindProfileForTenant: jest.Mock;
  let mockFindDefinitionForTenant: jest.Mock;
  let mockFindDefinitionsByTenant: jest.Mock;
  let mockResolveAdapter: jest.Mock;
  let mockPublishRevocations: jest.Mock;
  let mockCreateOperation: jest.Mock;
  let mockCreateCompleted: jest.Mock;
  let mockTransitionState: jest.Mock;
  let mockAuditEmit: jest.Mock;

  const tenantId = '123e4567-e89b-12d3-a456-426614174001';
  const profileId = '123e4567-e89b-12d3-a456-426614174002';
  const definitionId = '123e4567-e89b-12d3-a456-426614174003';
  const connectorId = '123e4567-e89b-12d3-a456-426614174004';
  const secondConnectorId = '123e4567-e89b-12d3-a456-426614174005';
  const externalCredDefId = 'cred-def-external-1';
  const connectorContext = {
    connectorId,
    tenantId,
    endpointUrl: 'https://traction.example.com',
    credentials: {},
  };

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
    mockFindProfileForTenant = jest.fn();
    mockFindDefinitionForTenant = jest.fn();
    mockFindDefinitionsByTenant = jest.fn();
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
          provide: CredentialDefinitionRepository,
          useValue: {
            findByIdForTenant: mockFindDefinitionForTenant,
            findByTenantId: mockFindDefinitionsByTenant,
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
      ],
    }).compile();

    service = module.get(CredentialRevocationPublishService);
  });

  it('publishes revocations for a scoped issuance profile and audits the operation', async () => {
    mockFindProfileForTenant.mockResolvedValue({
      id: profileId,
      tenantId,
      credentialDefinitionId: definitionId,
    });
    mockFindDefinitionForTenant.mockResolvedValue({
      id: definitionId,
      tenantId,
      format: CredentialDefinitionFormat.ANONCREDS,
      connectorId,
      externalId: externalCredDefId,
    });
    mockPublishRevocations.mockResolvedValue({
      status: 'published',
      published: { 'rev-reg-1': ['1', '2'] },
    });

    const operation = await service.publish(tenantId, {
      issuanceProfileId: profileId,
    });

    expect(mockFindProfileForTenant).toHaveBeenCalledWith(tenantId, profileId);
    expect(mockFindDefinitionForTenant).toHaveBeenCalledWith(
      tenantId,
      definitionId,
    );
    expect(mockResolveAdapter).toHaveBeenCalledWith(
      tenantId,
      CredentialFormat.AnonCreds,
      { connectorId },
    );
    expect(mockPublishRevocations).toHaveBeenCalledWith(connectorContext, {
      credentialDefinitionId: externalCredDefId,
    });
    expect(operation.state).toBe(OperationState.COMPLETED);
    expect(operation.result).toEqual({
      publishedCount: 2,
      published: { 'rev-reg-1': ['1', '2'] },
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

  it('publishes tenant-wide revocations once per unique connector and format', async () => {
    mockFindDefinitionsByTenant.mockResolvedValue([
      {
        id: 'def-1',
        tenantId,
        format: CredentialDefinitionFormat.ANONCREDS,
        connectorId,
        externalId: 'cred-def-1',
      },
      {
        id: 'def-2',
        tenantId,
        format: CredentialDefinitionFormat.ANONCREDS,
        connectorId,
        externalId: 'cred-def-2',
      },
    ] as CredentialDefinition[]);
    mockPublishRevocations.mockResolvedValue({
      status: 'published',
      published: { 'rev-reg-1': ['1'] },
    });

    const operation = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockResolveAdapter).toHaveBeenCalledTimes(1);
    expect(mockPublishRevocations).toHaveBeenCalledWith(
      connectorContext,
      undefined,
    );
    expect(operation.state).toBe(OperationState.COMPLETED);
    expect(operation.result).toEqual({
      publishedCount: 1,
      published: { 'rev-reg-1': ['1'] },
    });
    expect(mockAuditEmit).toHaveBeenCalledWith({
      tenantId,
      action: AuditAction.REVOKE,
      resourceType: 'revocation_list',
      resourceId: tenantId,
      metadata: {
        operationId: operation.id,
        state: OperationState.COMPLETED,
        publishedCount: 1,
      },
    });
  });

  it('fails the target closed when the connector defers publishing asynchronously', async () => {
    mockFindDefinitionsByTenant.mockResolvedValue([
      {
        id: 'def-1',
        tenantId,
        format: CredentialDefinitionFormat.ANONCREDS,
        connectorId,
        externalId: 'cred-def-1',
      },
    ] as CredentialDefinition[]);
    mockPublishRevocations.mockResolvedValue({
      status: 'pending',
      published: { 'rev-reg-1': ['1'] },
      jobId: 'job-1',
    });

    const operation = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockTransitionState).toHaveBeenCalledWith(
      'op-publish-1',
      OperationState.FAILED,
      {
        code: 'ASYNC_PUBLISH_UNSUPPORTED',
        message: 'Connector deferred publishing, which is not supported',
        publishedCount: 0,
        published: {},
        failures: [
          {
            connectorId,
            format: CredentialFormat.AnonCreds,
            code: 'ASYNC_PUBLISH_UNSUPPORTED',
            message: 'Connector deferred publishing, which is not supported',
          },
        ],
      },
    );
    expect(operation.state).toBe(OperationState.FAILED);
  });

  it('completes idempotently as a noop when no publishable definitions exist', async () => {
    mockFindDefinitionsByTenant.mockResolvedValue([]);

    const operation = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockResolveAdapter).not.toHaveBeenCalled();
    expect(mockCreateOperation).not.toHaveBeenCalled();
    expect(mockCreateCompleted).toHaveBeenCalledTimes(1);
    expect(operation.state).toBe(OperationState.COMPLETED);
    expect(operation.result).toEqual({
      publishedCount: 0,
      published: {},
    });
  });

  it('throws 404 when the issuance profile does not belong to the tenant', async () => {
    mockFindProfileForTenant.mockResolvedValue(null);

    await expect(
      service.publish(tenantId, { issuanceProfileId: profileId }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(mockCreateOperation).not.toHaveBeenCalled();
    expect(mockResolveAdapter).not.toHaveBeenCalled();
  });

  it('throws 404 when the profile credential definition is missing', async () => {
    mockFindProfileForTenant.mockResolvedValue({
      id: profileId,
      tenantId,
      credentialDefinitionId: definitionId,
    });
    mockFindDefinitionForTenant.mockResolvedValue(null);

    await expect(
      service.publish(tenantId, { issuanceProfileId: profileId }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws 400 when the credential format does not support revocation publishing', async () => {
    mockFindProfileForTenant.mockResolvedValue({
      id: profileId,
      tenantId,
      credentialDefinitionId: definitionId,
    });
    mockFindDefinitionForTenant.mockResolvedValue({
      id: definitionId,
      tenantId,
      format: CredentialDefinitionFormat.SD_JWT,
      connectorId,
      externalId: externalCredDefId,
    });

    await expect(
      service.publish(tenantId, { issuanceProfileId: profileId }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(mockResolveAdapter).not.toHaveBeenCalled();
  });

  it('records AdapterError failures on the operation instead of throwing', async () => {
    mockFindDefinitionsByTenant.mockResolvedValue([
      {
        id: definitionId,
        tenantId,
        format: CredentialDefinitionFormat.ANONCREDS,
        connectorId,
        externalId: externalCredDefId,
      },
    ] as CredentialDefinition[]);
    mockPublishRevocations.mockRejectedValue(
      new ConnectorUnavailableError('Traction timed out', { connectorId }),
    );

    const operation = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(operation.state).toBe(OperationState.FAILED);
    expect(operation.result).toMatchObject({
      code: 'CONNECTOR_UNAVAILABLE',
      message: 'Traction timed out',
      publishedCount: 0,
      published: {},
    });
    expect(mockAuditEmit).toHaveBeenCalledWith({
      tenantId,
      action: AuditAction.REVOKE,
      resourceType: 'revocation_list',
      resourceId: tenantId,
      metadata: {
        operationId: operation.id,
        state: OperationState.FAILED,
        publishedCount: 0,
      },
    });
  });

  it('records partial published results when one connector succeeds and another throws AdapterError', async () => {
    mockFindDefinitionsByTenant.mockResolvedValue([
      {
        id: 'def-1',
        tenantId,
        format: CredentialDefinitionFormat.ANONCREDS,
        connectorId,
        externalId: 'cred-def-1',
      },
      {
        id: 'def-2',
        tenantId,
        format: CredentialDefinitionFormat.ANONCREDS,
        connectorId: secondConnectorId,
        externalId: 'cred-def-2',
      },
    ] as CredentialDefinition[]);

    const secondPublishMock = jest.fn().mockRejectedValue(
      new ConnectorUnavailableError('Second connector down', {
        connectorId: secondConnectorId,
      }),
    );
    mockPublishRevocations.mockResolvedValue({
      status: 'published',
      published: { 'rev-reg-1': ['1', '2'] },
    });
    mockResolveAdapter
      .mockResolvedValueOnce({
        adapter: { publishRevocations: mockPublishRevocations },
        context: connectorContext,
      })
      .mockResolvedValueOnce({
        adapter: { publishRevocations: secondPublishMock },
        context: { ...connectorContext, connectorId: secondConnectorId },
      });

    const operation = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(operation.state).toBe(OperationState.FAILED);
    expect(operation.result).toEqual({
      code: 'CONNECTOR_UNAVAILABLE',
      message: 'Second connector down',
      publishedCount: 2,
      published: { 'rev-reg-1': ['1', '2'] },
      failures: [
        {
          connectorId: secondConnectorId,
          format: CredentialFormat.AnonCreds,
          code: 'CONNECTOR_UNAVAILABLE',
          message: 'Second connector down',
        },
      ],
    });
    expect(mockAuditEmit).toHaveBeenCalledWith({
      tenantId,
      action: AuditAction.REVOKE,
      resourceType: 'revocation_list',
      resourceId: tenantId,
      metadata: {
        operationId: operation.id,
        state: OperationState.FAILED,
        publishedCount: 2,
      },
    });
  });

  it('transitions the operation to FAILED and preserves sibling results when an unexpected error is thrown', async () => {
    mockFindDefinitionsByTenant.mockResolvedValue([
      {
        id: 'def-1',
        tenantId,
        format: CredentialDefinitionFormat.ANONCREDS,
        connectorId,
        externalId: 'cred-def-1',
      },
      {
        id: 'def-2',
        tenantId,
        format: CredentialDefinitionFormat.ANONCREDS,
        connectorId: secondConnectorId,
        externalId: 'cred-def-2',
      },
    ] as CredentialDefinition[]);

    const secondPublishMock = jest
      .fn()
      .mockRejectedValue(new Error('Unexpected crash'));
    mockPublishRevocations.mockResolvedValue({
      status: 'published',
      published: { 'rev-reg-1': ['1'] },
    });
    mockResolveAdapter
      .mockResolvedValueOnce({
        adapter: { publishRevocations: mockPublishRevocations },
        context: connectorContext,
      })
      .mockResolvedValueOnce({
        adapter: { publishRevocations: secondPublishMock },
        context: { ...connectorContext, connectorId: secondConnectorId },
      });

    const operation = await service.publish(tenantId, {
      issuanceProfileId: null,
    });

    expect(mockTransitionState).toHaveBeenCalledWith(
      'op-publish-1',
      OperationState.FAILED,
      {
        code: 'UNEXPECTED_ERROR',
        message: 'Unexpected error while publishing revocations',
        publishedCount: 1,
        published: { 'rev-reg-1': ['1'] },
        failures: [
          {
            connectorId: secondConnectorId,
            format: CredentialFormat.AnonCreds,
            code: 'UNEXPECTED_ERROR',
            message: 'Unexpected error while publishing revocations',
          },
        ],
      },
    );
    expect(operation.state).toBe(OperationState.FAILED);
    expect(mockAuditEmit).toHaveBeenCalledWith({
      tenantId,
      action: AuditAction.REVOKE,
      resourceType: 'revocation_list',
      resourceId: tenantId,
      metadata: {
        operationId: operation.id,
        state: OperationState.FAILED,
        publishedCount: 1,
      },
    });
  });
});
