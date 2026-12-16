import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';

import { Cursor } from '../common/cursor-pagination';
import { Credential } from '../credential/credential.entity';
import {
  CredentialDefinitionFormat,
  CredentialDefinitionStatus,
} from '../credential-definition/credential-definition.entity';

import {
  IssuanceProfile,
  IssuanceProfileStatus,
} from './issuance-profile.entity';

export interface IssuanceProfileFilters {
  readonly status?: IssuanceProfileStatus;
  readonly format?: CredentialDefinitionFormat;
  readonly name?: string;
}

export type IssuanceProfilePage = {
  items: IssuanceProfile[];
  nextCursor: Cursor | null;
  hasMore: boolean;
};

export enum IssuanceProfileDeleteResult {
  DELETED = 'deleted',
  USED = 'used',
  NOT_FOUND = 'not_found',
}

@Injectable()
export class IssuanceProfileRepository {
  public constructor(
    @InjectRepository(IssuanceProfile)
    private readonly repository: Repository<IssuanceProfile>,
  ) {}

  public async create(
    profile: Partial<IssuanceProfile>,
    manager?: EntityManager,
  ): Promise<IssuanceProfile> {
    const repository =
      manager?.getRepository(IssuanceProfile) ?? this.repository;
    const entity = repository.create(profile);
    return await repository.save(entity);
  }

  public async findById(
    id: string,
    manager?: EntityManager,
  ): Promise<IssuanceProfile | null> {
    return await (
      manager?.getRepository(IssuanceProfile) ?? this.repository
    ).findOne({ where: { id } });
  }

  public async findByIdForTenant(
    tenantId: string,
    id: string,
    manager?: EntityManager,
  ): Promise<IssuanceProfile | null> {
    return await (
      manager?.getRepository(IssuanceProfile) ?? this.repository
    ).findOne({ where: { id, tenantId } });
  }

  public async findForUpdate(
    tenantId: string,
    id: string,
    manager: EntityManager,
  ): Promise<IssuanceProfile | null> {
    return manager.getRepository(IssuanceProfile).findOne({
      where: { id, tenantId },
      lock: { mode: 'pessimistic_write' },
    });
  }

  public async findByTenant(tenantId: string): Promise<IssuanceProfile[]> {
    return await this.repository.find({
      where: { tenantId },
      order: { createdAt: 'ASC' },
    });
  }

  public async findPublished(tenantId: string): Promise<IssuanceProfile[]> {
    return await this.repository.find({
      where: { tenantId, status: IssuanceProfileStatus.PUBLISHED },
      order: { createdAt: 'ASC' },
    });
  }

  public async findPage(
    tenantId: string,
    filters: IssuanceProfileFilters,
    options: {
      limit: number;
      cursor?: Cursor | null;
    },
  ): Promise<IssuanceProfilePage> {
    const qb = this.repository
      .createQueryBuilder('profile')
      .where('profile.tenant_id = :tenantId', { tenantId })
      .orderBy('profile.created_at', 'ASC')
      .addOrderBy('profile.id', 'ASC');

    if (filters.status !== undefined) {
      qb.andWhere('profile.status = :status', { status: filters.status });
    }

    if (filters.format !== undefined) {
      qb.andWhere(
        'profile.credential_definition_id IN (SELECT id FROM credential_definition WHERE tenant_id = :tenantId AND format = :format)',
        { tenantId, format: filters.format },
      );
    }

    if (filters.name !== undefined) {
      qb.andWhere('profile.name = :name', { name: filters.name });
    }

    if (options.cursor) {
      // Use CAST(...) — TypeORM mishandles `:param::type` binding.
      qb.andWhere(
        '(profile.created_at, profile.id) > (CAST(:cursorCreatedAt AS timestamptz), CAST(:cursorId AS uuid))',
        {
          cursorCreatedAt: options.cursor.createdAt,
          cursorId: options.cursor.id,
        },
      );
    }

    qb.take(options.limit + 1);

    const rows = await qb.getMany();
    const hasMore = rows.length > options.limit;
    const items = hasMore ? rows.slice(0, options.limit) : rows;
    const last = items[items.length - 1];
    const nextCursor =
      hasMore && last
        ? {
            createdAt: last.createdAt.toISOString(),
            id: last.id,
          }
        : null;

    return { items, nextCursor, hasMore };
  }

  public async findByNameAndVersion(
    tenantId: string,
    name: string,
    version: string,
  ): Promise<IssuanceProfile | null> {
    return await this.repository.findOne({
      where: { tenantId, name, version },
    });
  }

  public async updateStatus(
    id: string,
    status: IssuanceProfileStatus,
  ): Promise<void> {
    await this.repository.update(id, { status });
  }

  /**
   * Atomically moves a profile from `fromStatus` to `toStatus`, scoped to
   * the tenant. The `status = fromStatus` condition on the UPDATE makes this
   * a single atomic operation, mirroring
   * `TenantUserRepository.claimInvitedById`: only one concurrent caller
   * can win the transition, and a caller racing against an already-moved
   * profile gets 0 affected rows back instead of silently overwriting it.
   *
   * Publishing also locks and rechecks the definition and active connector
   * against the binding validated by the service, within this statement.
   */
  public async transitionStatus(
    tenantId: string,
    id: string,
    fromStatus: IssuanceProfileStatus,
    toStatus: IssuanceProfileStatus,
    expectedDefinition?: {
      id: string;
      connectorId: string;
      format: CredentialDefinitionFormat;
    },
    manager?: EntityManager,
  ): Promise<boolean> {
    const query = (manager?.getRepository(IssuanceProfile) ?? this.repository)
      .createQueryBuilder()
      .update(IssuanceProfile)
      .set({ status: toStatus })
      .where('id = :id', { id })
      .andWhere('tenant_id = :tenantId', { tenantId })
      .andWhere('status = :fromStatus', { fromStatus });

    if (expectedDefinition !== undefined) {
      query.andWhere(
        `EXISTS (
          SELECT 1 FROM credential_definition definition
          INNER JOIN connector_credential connector
            ON connector.id = definition.connector_id
            AND connector.tenant_id = definition.tenant_id
          WHERE definition.id = issuance_profile.credential_definition_id
            AND definition.id = :expectedDefinitionId
            AND definition.tenant_id = :tenantId
            AND definition.is_active = true
            AND definition.status = :expectedDefinitionStatus
            AND definition.registration_state = 'ready'
            AND definition.issuer_id ~ '[^[:space:]]'
            AND definition.schema_id ~ '[^[:space:]]'
            AND (definition.format::text <> 'anoncreds'
              OR definition.cred_def_id ~ '[^[:space:]]')
            AND definition.connector_id = :expectedConnectorId
            AND definition.format = :expectedFormat
            AND connector.active = true
          FOR SHARE OF definition, connector
        )`,
        {
          expectedDefinitionId: expectedDefinition.id,
          expectedConnectorId: expectedDefinition.connectorId,
          expectedFormat: expectedDefinition.format,
          expectedDefinitionStatus: CredentialDefinitionStatus.PUBLISHED,
        },
      );
    }

    const result = await query.execute();

    return (result.affected ?? 0) > 0;
  }

  public async save(
    profile: IssuanceProfile,
    manager?: EntityManager,
  ): Promise<IssuanceProfile> {
    return await (
      manager?.getRepository(IssuanceProfile) ?? this.repository
    ).save(profile);
  }

  public async deleteIfUnused(
    tenantId: string,
    id: string,
  ): Promise<IssuanceProfileDeleteResult> {
    return this.repository.manager.transaction(async (manager) => {
      const profile = await manager.findOne(IssuanceProfile, {
        where: { id, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!profile) return IssuanceProfileDeleteResult.NOT_FOUND;

      const used = await manager.exists(Credential, {
        where: { tenantId, issuanceProfileId: id },
      });
      if (used) return IssuanceProfileDeleteResult.USED;

      await manager.delete(IssuanceProfile, { id, tenantId });
      return IssuanceProfileDeleteResult.DELETED;
    });
  }

  public async findUsedProfileIds(
    tenantId: string,
    profileIds: string[],
  ): Promise<Set<string>> {
    if (profileIds.length === 0) return new Set();

    const usedProfiles = await this.repository.manager
      .createQueryBuilder(Credential, 'credential')
      .select('credential.issuanceProfileId', 'profileId')
      .distinct(true)
      .where('credential.tenantId = :tenantId', { tenantId })
      .andWhere('credential.issuanceProfileId IN (:...profileIds)', {
        profileIds,
      })
      .getRawMany<{ profileId: string }>();
    return new Set(usedProfiles.map((profile) => profile.profileId));
  }
}
