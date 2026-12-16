import { JwtGuard, ScopeGuard, TenantGuard, type AuthContext } from '@app/auth';
import { CanActivate } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { instanceToPlain } from 'class-transformer';

import { OperationResponseDto } from '../operation/dto/operation-response.dto';
import { Operation, OperationState } from '../operation/operation.entity';
import { TenantTierRateLimitGuard } from '../rate-limit/tenant-tier-rate-limit.guard';
import { TenantStatusGuard } from '../tenant/tenant-status.guard';
import { TenantStatus } from '../tenant/tenant.entity';

import { CredentialDefinitionController } from './credential-definition.controller';
import {
  CredentialDefinition,
  CredentialDefinitionConnectorType,
  CredentialDefinitionFormat,
  CredentialDefinitionStatus,
} from './credential-definition.entity';
import { CredentialDefinitionService } from './credential-definition.service';
import { CreateCredentialDefinitionDto } from './dto/create-credential-definition.dto';
import { CredentialDefinitionResponseDto } from './dto/credential-definition-response.dto';

class AllowGuard implements CanActivate {
  public canActivate(): boolean {
    return true;
  }
}

describe('CredentialDefinitionController', () => {
  let controller: CredentialDefinitionController;

  let mockCreate: jest.Mock;
  let mockFindById: jest.Mock;
  let mockFindByTenantId: jest.Mock;
  let mockFindByFormat: jest.Mock;
  let mockFindByConnector: jest.Mock;
  let mockUpdate: jest.Mock;
  let mockDelete: jest.Mock;

  const auth: AuthContext = {
    sub: 'user-1',
    tokenType: 'user',
    clientId: 'spa',
    tenantId: '123e4567-e89b-12d3-a456-426614174001',
    roles: [],
    scope: 'tenants:admin',
    scopes: ['tenants:admin'],
    iss: 'http://localhost/oidc',
    aud: 'http://localhost/oidc',
    exp: 9_999_999_999,
    iat: 1,
  };

  const mockCredentialDefinition: CredentialDefinition = {
    id: '123e4567-e89b-12d3-a456-426614174000',
    tenantId: '123e4567-e89b-12d3-a456-426614174001',
    name: 'Test Credential',
    format: CredentialDefinitionFormat.ANONCREDS,
    schemaDefinition: { schema: 'test' },
    externalId: 'external-123',
    connectorType: CredentialDefinitionConnectorType.TRACTION,
    connectorId: '123e4567-e89b-12d3-a456-426614174002',
    version: '1.0',
    status: CredentialDefinitionStatus.DRAFT,
    isActive: true,
    metadata: { key: 'value' },
    options: {
      format: CredentialDefinitionFormat.ANONCREDS,
      tag: 'default',
      status: { revocation: { enabled: true } },
    },
    createdAt: new Date(),
    updatedAt: new Date(),
    tenant: {
      id: '123e4567-e89b-12d3-a456-426614174001',
      name: 'Test Tenant',
      slug: 'test-tenant',
      description: 'A test tenant',
      status: TenantStatus.ACTIVE,
      config: {},
      created_at: new Date(),
      updated_at: new Date(),
      deleted_at: new Date(),
      users: [],
    },
  };

  beforeEach(async () => {
    mockCreate = jest.fn();
    mockFindById = jest.fn();
    mockFindByTenantId = jest.fn();
    mockFindByFormat = jest.fn();
    mockFindByConnector = jest.fn();
    mockUpdate = jest.fn();
    mockDelete = jest.fn();

    const mockService = {
      create: mockCreate,
      findById: mockFindById,
      findByTenantId: mockFindByTenantId,
      findByFormat: mockFindByFormat,
      findByConnector: mockFindByConnector,
      update: mockUpdate,
      delete: mockDelete,
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CredentialDefinitionController],
      providers: [
        {
          provide: CredentialDefinitionService,
          useValue: mockService,
        },
      ],
    })
      .overrideGuard(JwtGuard)
      .useClass(AllowGuard)
      .overrideGuard(ScopeGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantStatusGuard)
      .useClass(AllowGuard)
      .overrideGuard(TenantTierRateLimitGuard)
      .useClass(AllowGuard)
      .compile();

    controller = module.get<CredentialDefinitionController>(
      CredentialDefinitionController,
    );
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('POST /tenants/:tenantId/credential-definitions', () => {
    it('should create a new credential definition', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const dto: CreateCredentialDefinitionDto = {
        name: mockCredentialDefinition.name,
        options: {
          format: CredentialDefinitionFormat.ANONCREDS,
          tag: 'default',
          status: { revocation: { enabled: true } },
        },
        schema: { definition: mockCredentialDefinition.schemaDefinition },
        metadata: mockCredentialDefinition.metadata,
      };

      const operation = Object.assign(new Operation(), {
        id: 'operation',
        type: 'credential-definition.register',
        state: OperationState.PENDING,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      mockCreate.mockResolvedValue(operation);

      const result = await controller.create(tenantId, dto, auth);

      expect(mockCreate).toHaveBeenCalledWith(tenantId, dto, auth);
      expect(result).toEqual(OperationResponseDto.fromEntity(operation));
    });
  });

  describe('GET /tenants/:tenantId/credential-definitions/:id', () => {
    it('should return a credential definition by id', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const id = mockCredentialDefinition.id;
      mockFindById.mockResolvedValue(mockCredentialDefinition);

      const result = await controller.findById(tenantId, id, auth);

      expect(mockFindById).toHaveBeenCalledWith(tenantId, id, auth);
      expect(result).toEqual(
        CredentialDefinitionResponseDto.fromEntity(mockCredentialDefinition),
      );
      expect(result.options).toEqual(mockCredentialDefinition.options);
      expect(result.format).toBe(mockCredentialDefinition.options.format);
      expect(result.metadata).toEqual(mockCredentialDefinition.metadata);
    });

    it('serializes native identity columns rather than legacy registration fields', () => {
      const definition: CredentialDefinition = {
        ...mockCredentialDefinition,
        issuerId: 'did:indy:column-issuer',
        schemaId: 'column-schema',
        credDefId: 'column-cred-def',
        registration: {
          issuerId: 'legacy-issuer',
          schema: { id: 'legacy-schema', state: 'finished' },
          definition: { id: 'legacy-cred-def', state: 'finished' },
        },
      };

      const response = instanceToPlain(
        CredentialDefinitionResponseDto.fromEntity(definition),
      );
      expect(response).toMatchObject({
        issuer: { id: 'did:indy:column-issuer' },
        schema: { id: 'column-schema' },
        cred_def: { id: 'column-cred-def' },
        external_id: mockCredentialDefinition.externalId,
      });
      expect(response.schema).toEqual({ id: 'column-schema' });
      expect(response).not.toHaveProperty('credDef');
      expect(response).not.toHaveProperty('issuerId');
      expect(response).not.toHaveProperty('schemaId');
      expect(response).not.toHaveProperty('credDefId');
      expect(response).not.toHaveProperty('registration');
    });

    it('always returns identity objects without promoting provisional or legacy IDs', () => {
      const definition: CredentialDefinition = {
        ...mockCredentialDefinition,
        issuerId: null,
        schemaId: null,
        credDefId: null,
        registration: {
          issuerId: 'legacy-issuer',
          schema: { id: 'provisional-schema', state: 'wait' },
          definition: { id: 'provisional-definition', state: 'action' },
        },
      };
      for (const registration of [null, definition.registration]) {
        const response = instanceToPlain(
          CredentialDefinitionResponseDto.fromEntity({
            ...definition,
            registration,
          }),
        );
        expect(response).toMatchObject({
          issuer: { id: null },
          schema: { id: null },
          cred_def: { id: null },
          external_id: mockCredentialDefinition.externalId,
        });
      }
    });

    it.each<[CredentialDefinitionFormat, string, string]>([
      [CredentialDefinitionFormat.MDL, 'abcdef012345', 'org.iso.18013.5.1.mDL'],
      [
        CredentialDefinitionFormat.SD_JWT,
        'https://issuer.example.test',
        'urn:example:employee',
      ],
      [
        CredentialDefinitionFormat.W3C_VC,
        'did:web:issuer.example.test',
        'EmployeeCredential',
      ],
    ])(
      'returns native identities without a cred-def ID for %s',
      (format, issuerId, schemaId) => {
        const response = instanceToPlain(
          CredentialDefinitionResponseDto.fromEntity({
            ...mockCredentialDefinition,
            format,
            issuerId,
            schemaId,
            credDefId: 'not-applicable',
          }),
        );
        expect(response).toMatchObject({
          issuer: { id: issuerId },
          schema: { id: schemaId },
          cred_def: { id: null },
        });
      },
    );

    it('should throw NotFoundException if credential definition not found', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const id = '999e4567-e89b-12d3-a456-426614174000';
      mockFindById.mockRejectedValue(
        new Error('Credential definition not found'),
      );

      await expect(controller.findById(tenantId, id, auth)).rejects.toThrow();
      expect(mockFindById).toHaveBeenCalledWith(tenantId, id, auth);
    });
  });

  describe('GET /tenants/:tenantId/credential-definitions', () => {
    it('should return all credential definitions for a tenant', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const definitions = [mockCredentialDefinition];
      mockFindByTenantId.mockResolvedValue(definitions);

      const result = await controller.findByTenantId(tenantId);

      expect(mockFindByTenantId).toHaveBeenCalledWith(tenantId);
      expect(result).toEqual(
        definitions.map((definition) =>
          CredentialDefinitionResponseDto.fromEntity(definition),
        ),
      );
    });

    it('should return empty array if no definitions found for tenant', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      mockFindByTenantId.mockResolvedValue([]);

      const result = await controller.findByTenantId(tenantId);

      expect(result).toEqual([]);
    });
  });

  describe('GET /tenants/:tenantId/credential-definitions/format/:format', () => {
    it('should return all credential definitions with specified format', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const format = CredentialDefinitionFormat.ANONCREDS;
      const definitions = [mockCredentialDefinition];
      mockFindByFormat.mockResolvedValue(definitions);

      const result = await controller.findByFormat(tenantId, format);

      expect(mockFindByFormat).toHaveBeenCalledWith(tenantId, format);
      expect(result).toEqual(
        definitions.map((definition) =>
          CredentialDefinitionResponseDto.fromEntity(definition),
        ),
      );
    });

    it('should return empty array if no definitions found for format', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const format = CredentialDefinitionFormat.SD_JWT;
      mockFindByFormat.mockResolvedValue([]);

      const result = await controller.findByFormat(tenantId, format);

      expect(mockFindByFormat).toHaveBeenCalledWith(tenantId, format);
      expect(result).toEqual([]);
    });
  });

  describe('GET /tenants/:tenantId/credential-definitions/connector/:connectorType', () => {
    it('should return all credential definitions for connector type', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const connectorType = CredentialDefinitionConnectorType.TRACTION;
      const definitions = [mockCredentialDefinition];
      mockFindByConnector.mockResolvedValue(definitions);

      const result = await controller.findByConnector(tenantId, connectorType);

      expect(mockFindByConnector).toHaveBeenCalledWith(tenantId, connectorType);
      expect(result).toEqual(
        definitions.map((definition) =>
          CredentialDefinitionResponseDto.fromEntity(definition),
        ),
      );
    });

    it('should return empty array if no definitions found for connector', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const connectorType = CredentialDefinitionConnectorType.CREDO;
      mockFindByConnector.mockResolvedValue([]);

      const result = await controller.findByConnector(tenantId, connectorType);

      expect(mockFindByConnector).toHaveBeenCalledWith(tenantId, connectorType);
      expect(result).toEqual([]);
    });
  });

  describe('PATCH /tenants/:tenantId/credential-definitions/:id', () => {
    it('should update a credential definition', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const id = mockCredentialDefinition.id;
      const dto = { name: 'Updated Name' };
      const updatedDefinition = { ...mockCredentialDefinition, ...dto };

      mockUpdate.mockResolvedValue(updatedDefinition);

      const result = await controller.update(tenantId, id, dto, auth);

      expect(mockUpdate).toHaveBeenCalledWith(tenantId, id, dto, auth);
      expect(result).toEqual(
        CredentialDefinitionResponseDto.fromEntity(updatedDefinition),
      );
    });

    it('should throw NotFoundException if credential definition not found', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const id = '999e4567-e89b-12d3-a456-426614174000';
      const dto = { name: 'Updated Name' };

      mockUpdate.mockRejectedValue(
        new Error('Credential definition not found'),
      );

      await expect(
        controller.update(tenantId, id, dto, auth),
      ).rejects.toThrow();
      expect(mockUpdate).toHaveBeenCalledWith(tenantId, id, dto, auth);
    });
  });

  describe('DELETE /tenants/:tenantId/credential-definitions/:id', () => {
    it('should deactivate a credential definition', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const id = mockCredentialDefinition.id;
      mockDelete.mockResolvedValue(undefined);

      await controller.delete(tenantId, id, auth);

      expect(mockDelete).toHaveBeenCalledWith(tenantId, id, auth);
    });

    it('should throw NotFoundException if credential definition not found', async () => {
      const tenantId = mockCredentialDefinition.tenantId;
      const id = '999e4567-e89b-12d3-a456-426614174000';
      mockDelete.mockRejectedValue(
        new Error('Credential definition not found'),
      );

      await expect(controller.delete(tenantId, id, auth)).rejects.toThrow();
      expect(mockDelete).toHaveBeenCalledWith(tenantId, id, auth);
    });
  });
});
