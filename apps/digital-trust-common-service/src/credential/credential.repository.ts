import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';

import type { Cursor } from '../common/cursor-pagination';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';

import { Credential, CredentialState } from './credential.entity';

export interface CredentialPageOptions {
  limit: number;
  cursor?: Cursor;
  state?: CredentialState;
  issuanceProfileId?: string;
  connectionId?: string;
  format?: CredentialDefinitionFormat;
}

@Injectable()
export class CredentialRepository {
  public constructor(
    @InjectRepository(Credential)
    private readonly repository: Repository<Credential>,
  ) {}

  public async create(
    data: Partial<Credential>,
    manager?: EntityManager,
  ): Promise<Credential> {
    const entity = this.repository.create(data);
    return manager
      ? await manager.save(entity)
      : await this.repository.save(entity);
  }

  public async findById(id: string): Promise<Credential | null> {
    return await this.repository.findOne({ where: { id } });
  }

  public async findByTenant(tenantId: string): Promise<Credential[]> {
    return await this.repository.find({
      where: { tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  public async findPageForTenant(
    tenantId: string,
    options: CredentialPageOptions,
  ): Promise<{
    items: Credential[];
    nextCursor: Cursor | null;
    hasMore: boolean;
  }> {
    const query = this.repository
      .createQueryBuilder('credential')
      .where('credential.tenant_id = :tenantId', { tenantId })
      .orderBy('credential.created_at', 'DESC')
      .addOrderBy('credential.id', 'DESC');

    if (options.state !== undefined) {
      query.andWhere('credential.state = :state', { state: options.state });
    }
    if (options.issuanceProfileId !== undefined) {
      query.andWhere('credential.issuance_profile_id = :issuanceProfileId', {
        issuanceProfileId: options.issuanceProfileId,
      });
    }
    if (options.connectionId !== undefined) {
      query.andWhere('credential.connection_id = :connectionId', {
        connectionId: options.connectionId,
      });
    }
    if (options.format !== undefined) {
      query.andWhere('credential.format = :format', { format: options.format });
    }
    if (options.cursor !== undefined) {
      query.andWhere(
        '(credential.created_at, credential.id) < (CAST(:cursorCreatedAt AS timestamptz), CAST(:cursorId AS uuid))',
        {
          cursorCreatedAt: options.cursor.createdAt,
          cursorId: options.cursor.id,
        },
      );
    }

    const { entities: rows, raw } = await query
      .take(options.limit + 1)
      .addSelect(
        `to_char(credential.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        'cursor_created_at',
      )
      .getRawAndEntities<{ cursor_created_at: string }>();
    const hasMore = rows.length > options.limit;
    const items = hasMore ? rows.slice(0, options.limit) : rows;
    const last = items[items.length - 1];
    const nextCursor =
      hasMore && last
        ? { createdAt: raw[items.length - 1].cursor_created_at, id: last.id }
        : null;

    return { items, nextCursor, hasMore };
  }

  public async findByExternalId(
    tenantId: string,
    externalId: string,
  ): Promise<Credential | null> {
    return await this.repository.findOne({
      where: { tenantId, externalId },
    });
  }

  public async findByExchangeId(
    tenantId: string,
    exchangeId: string,
  ): Promise<Credential | null> {
    return await this.repository.findOne({
      where: { tenantId, exchangeId },
    });
  }

  /**
   * Tenant-scoped lookup. The tenant filter lives in the WHERE clause rather
   * than a post-load comparison so another tenant's credential id is
   * indistinguishable from a missing row.
   * A transaction manager enables a pessimistic write lock.
   */
  public async findByIdForTenant(
    id: string,
    tenantId: string,
    manager?: EntityManager,
  ): Promise<Credential | null> {
    if (manager) {
      return await manager.getRepository(Credential).findOne({
        where: { id, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
    }

    return await this.repository.findOne({ where: { id, tenantId } });
  }

  public async findByIdsForTenantForUpdate(
    ids: string[],
    tenantId: string,
    manager: EntityManager,
  ): Promise<Credential[]> {
    return await manager
      .getRepository(Credential)
      .createQueryBuilder('credential')
      .where('credential.tenant_id = :tenantId', { tenantId })
      .andWhere('credential.id IN (:...ids)', { ids })
      .orderBy('credential.id', 'ASC')
      .setLock('pessimistic_write')
      .getMany();
  }

  public async save(
    credential: Credential,
    manager?: EntityManager,
  ): Promise<Credential> {
    return await (manager ?? this.repository.manager).save(credential);
  }

  public async saveRevocationMarks(
    tenantId: string,
    credentials: Credential[],
    requestedAt: Date,
    manager: EntityManager,
  ): Promise<void> {
    if (credentials.length === 0) return;

    const metadataById = Object.fromEntries(
      credentials.map((credential) => [credential.id, credential.metadata]),
    );
    const result = await manager
      .getRepository(Credential)
      .createQueryBuilder()
      .update(Credential)
      .set({
        revocationRequestedAt: requestedAt,
        metadata: () => 'CAST(:metadataById AS jsonb) -> "id"::text',
      })
      .where('tenant_id = :tenantId', { tenantId })
      .andWhere('id IN (:...ids)', {
        ids: credentials.map((credential) => credential.id),
      })
      .setParameter('metadataById', JSON.stringify(metadataById))
      .execute();

    if (result.affected !== credentials.length) {
      throw new Error(
        'Failed to update all tenant credential revocation marks',
      );
    }
  }

  /**
   * Issued credentials marked for revocation whose revocation has not been
   * published yet, with their connection loaded so the holder can be
   * notified. The connection join is also tenant-constrained.
   */
  public async findPendingRevocationPublish(
    tenantId: string,
    options: {
      formats: readonly CredentialDefinitionFormat[];
      issuanceProfileId?: string;
    },
  ): Promise<Credential[]> {
    if (options.formats.length === 0) return [];

    const query = this.repository
      .createQueryBuilder('credential')
      .leftJoinAndSelect(
        'credential.connection',
        'connection',
        'connection.tenant_id = credential.tenant_id',
      )
      .where('credential.tenant_id = :tenantId', { tenantId })
      .andWhere('credential.revocation_requested_at IS NOT NULL')
      .andWhere('credential.revoked_at IS NULL')
      .andWhere('credential.state = :state', { state: CredentialState.ISSUED })
      .andWhere('credential.format IN (:...formats)', {
        formats: options.formats,
      })
      .orderBy('credential.revocation_requested_at', 'ASC')
      .addOrderBy('credential.id', 'ASC');

    if (options.issuanceProfileId !== undefined) {
      query.andWhere('credential.issuance_profile_id = :issuanceProfileId', {
        issuanceProfileId: options.issuanceProfileId,
      });
    }

    return await query.getMany();
  }

  public async findByProfile(
    tenantId: string,
    issuanceProfileId: string,
  ): Promise<Credential[]> {
    return await this.repository.find({
      where: { tenantId, issuanceProfileId },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Guarded state write for callers where the same logical
   * transition can be delivered more than once concurrently (the
   * protocol.state-change worker, given pg-boss's at-least-once delivery).
   * `fromStates` — the full set of states a forward move into `state` could
   * legitimately come from, via state-mapping.ts's `credentialStatesBelow()`
   * — is enforced by the database at write time (`WHERE state IN (...)`),
   * not by a value the caller read moments earlier. `tenantId` is also part
   * of that WHERE clause: this is a system-triggered write with no
   * AuthContext, so the guard must not rely solely on the caller having
   * resolved `id` through a tenant-scoped read moments earlier — the
   * mutation itself enforces the tenant boundary. Returns whether this
   * call's UPDATE actually matched a row; a duplicate or losing delivery
   * (or a cross-tenant id) gets `false` and must not repeat any side
   * effects.
   *
   * `at` is when the transition happened. It is stamped onto `issuedAt` or
   * `revokedAt` when moving into ISSUED or REVOKED, so neither state can be
   * written without its timestamp.
   *
   * `externalId`, when provided, is written atomically with the state in
   * the same guarded UPDATE — see `setExternalId` below for the case where
   * the target state is `OFFERED` itself (never a valid transition target,
   * so this guard can't be used to persist externalId there).
   */
  public async updateStateIfForward(
    id: string,
    tenantId: string,
    state: CredentialState,
    fromStates: CredentialState[],
    changes: { at: Date; externalId?: string | null },
    manager?: EntityManager,
  ): Promise<boolean> {
    const result = await (manager ?? this.repository.manager).update(
      Credential,
      { id, tenantId, state: In(fromStates) },
      {
        state,
        ...(state === CredentialState.ISSUED ? { issuedAt: changes.at } : {}),
        ...(state === CredentialState.REVOKED ? { revokedAt: changes.at } : {}),
        ...(changes.externalId !== undefined
          ? { externalId: changes.externalId }
          : {}),
      },
    );

    return (result.affected ?? 0) > 0;
  }

  /**
   * Sets externalId without a state guard. `CredentialState.OFFERED` is
   * never a valid *target* of a guarded transition (it's the row's initial
   * state only — see state-mapping.ts's `CREDENTIAL_ALLOWED_FROM_STATES`),
   * so the common "offer sent, still in flight" outcome (no credential
   * state change yet) has no guarded-transition call to piggy-back this
   * write onto, unlike updateStateIfForward above. The back-end agent's
   * exchange id still needs to be durably recorded here so the
   * protocol.state-change worker can later correlate a webhook back to this
   * credential (see `CredentialRepository.findByExternalId`). `tenantId`
   * scopes the WHERE clause for the same reason as updateStateIfForward: a
   * system-triggered write with no AuthContext must not rely solely on a
   * tenant-scoped read moments earlier.
   */
  public async setExternalId(
    id: string,
    tenantId: string,
    externalId: string,
    manager?: EntityManager,
  ): Promise<void> {
    await (manager ?? this.repository.manager).update(
      Credential,
      { id, tenantId },
      { externalId },
    );
  }

  /**
   * Used to block connector deletion when credential records still reference
   * it (mirrors the `fk_credential_connector` ON DELETE RESTRICT constraint,
   * but surfaces as a clean check before the DB rejects the delete).
   */
  public async existsByConnectorId(connectorId: string): Promise<boolean> {
    const count = await this.repository.count({
      where: { connectorId },
    });
    return count > 0;
  }
}
