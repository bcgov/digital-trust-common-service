import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';

import {
  CredentialDefinition,
  CredentialDefinitionConnectorType,
  CredentialDefinitionFormat,
} from './credential-definition.entity';

@Injectable()
export class CredentialDefinitionRepository {
  public constructor(
    @InjectRepository(CredentialDefinition)
    private readonly repository: Repository<CredentialDefinition>,
  ) {}

  public async create(
    credentialDefinition: Partial<CredentialDefinition>,
    manager?: EntityManager,
  ): Promise<CredentialDefinition> {
    const repository =
      manager?.getRepository(CredentialDefinition) ?? this.repository;
    const entity = repository.create(credentialDefinition);
    return await repository.save(entity);
  }

  public async findById(id: string): Promise<CredentialDefinition | null> {
    return await this.repository.findOne({
      where: { id, isActive: true },
    });
  }

  public async findByIdForTenant(
    tenantId: string,
    id: string,
  ): Promise<CredentialDefinition | null> {
    return await this.repository.findOne({
      where: { id, tenantId, isActive: true },
    });
  }

  public async findByTenantId(
    tenantId: string,
  ): Promise<CredentialDefinition[]> {
    return await this.repository.find({
      where: { tenantId, isActive: true },
      order: {
        createdAt: 'ASC',
      },
    });
  }

  public async findByTenantAndName(
    tenantId: string,
    name: string,
  ): Promise<CredentialDefinition | null> {
    return await this.repository.findOne({
      where: { tenantId, name, isActive: true },
    });
  }

  public async findByTenantAndNameAndFormat(
    tenantId: string,
    name: string,
    format: CredentialDefinitionFormat,
    manager?: EntityManager,
  ): Promise<CredentialDefinition | null> {
    const repository =
      manager?.getRepository(CredentialDefinition) ?? this.repository;
    return await repository.findOne({
      where: { tenantId, name, format, isActive: true },
    });
  }

  public async findExistingByTenantAndNameAndFormat(
    tenantId: string,
    name: string,
    format: CredentialDefinitionFormat,
    manager?: EntityManager,
  ): Promise<CredentialDefinition | null> {
    const repository =
      manager?.getRepository(CredentialDefinition) ?? this.repository;
    return await repository.findOne({
      where: { tenantId, name, format },
      order: { isActive: 'DESC', createdAt: 'DESC', id: 'ASC' },
      ...(manager ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
  }

  public async findByFormat(
    format: CredentialDefinitionFormat,
    tenantId: string,
  ): Promise<CredentialDefinition[]> {
    return await this.repository.find({
      where: { format, tenantId, isActive: true },
      order: {
        createdAt: 'ASC',
      },
    });
  }

  public async findByConnector(
    connectorType: CredentialDefinitionConnectorType,
    tenantId: string,
  ): Promise<CredentialDefinition[]> {
    return await this.repository.find({
      where: { connectorType, tenantId, isActive: true },
      order: {
        createdAt: 'ASC',
      },
    });
  }

  public async updateEditableFields(
    tenantId: string,
    id: string,
    changes: Partial<Pick<CredentialDefinition, 'name' | 'metadata'>>,
  ): Promise<CredentialDefinition | null> {
    if (Object.keys(changes).length > 0) {
      await this.repository.update(
        { id, tenantId, isActive: true },
        changes as QueryDeepPartialEntity<CredentialDefinition>,
      );
    }
    return await this.repository.findOne({
      where: { id, tenantId, isActive: true },
    });
  }

  public async update(
    credentialDefinition: CredentialDefinition,
  ): Promise<CredentialDefinition> {
    return await this.repository.save(credentialDefinition);
  }

  public async updateWithLock(
    tenantId: string,
    id: string,
    applyUpdate: (definition: CredentialDefinition) => Promise<void>,
  ): Promise<CredentialDefinition | null> {
    return await this.repository.manager.transaction(async (manager) => {
      const repository = manager.getRepository(CredentialDefinition);
      const definition = await repository.findOne({
        where: { id, tenantId, isActive: true },
        lock: { mode: 'pessimistic_write' },
      });
      if (!definition) return null;

      await applyUpdate(definition);
      return await repository.save(definition);
    });
  }

  /**
   * Deactivates a credential definition rather than removing its row: other
   * records (e.g. an issuance profile) may still reference its id, and
   * deactivation stops it from being offered for new issuance without
   * breaking those references.
   */
  public async deactivate(id: string): Promise<void> {
    await this.repository.update({ id }, { isActive: false });
  }
}
