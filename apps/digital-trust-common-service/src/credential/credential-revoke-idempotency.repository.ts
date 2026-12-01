import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, LessThanOrEqual, Repository } from 'typeorm';

import { CredentialRevokeIdempotency } from './credential-revoke-idempotency.entity';

@Injectable()
export class CredentialRevokeIdempotencyRepository {
  public constructor(
    @InjectRepository(CredentialRevokeIdempotency)
    private readonly repository: Repository<CredentialRevokeIdempotency>,
  ) {}

  public create(
    data: Partial<CredentialRevokeIdempotency>,
  ): CredentialRevokeIdempotency {
    return this.repository.create(data);
  }

  public async findForTenant(
    tenantId: string,
    idempotencyKey: string,
    manager?: EntityManager,
  ): Promise<CredentialRevokeIdempotency | null> {
    return await (
      manager?.getRepository(CredentialRevokeIdempotency) ?? this.repository
    ).findOne({
      where: { tenantId, idempotencyKey },
    });
  }

  public async deleteExpiredForTenant(
    tenantId: string,
    now: Date,
    manager?: EntityManager,
  ): Promise<void> {
    await (
      manager?.getRepository(CredentialRevokeIdempotency) ?? this.repository
    ).delete({
      tenantId,
      expiresAt: LessThanOrEqual(now),
    });
  }

  public async save(
    record: CredentialRevokeIdempotency,
    manager?: EntityManager,
  ): Promise<CredentialRevokeIdempotency> {
    return await (manager ?? this.repository.manager).save(record);
  }
}
