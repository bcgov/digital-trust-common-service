import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { ShortLink } from './short-link.entity';

const PURGE_BATCH_SIZE = 500;

@Injectable()
export class ShortLinkRepository {
  public constructor(
    @InjectRepository(ShortLink)
    private readonly repository: Repository<ShortLink>,
  ) {}

  public async create(
    data: Pick<ShortLink, 'tenantId' | 'code' | 'targetUrl' | 'expiresAt'>,
  ): Promise<ShortLink> {
    return this.repository.save(this.repository.create(data));
  }

  public findByCode(tenantId: string, code: string): Promise<ShortLink | null> {
    return this.repository.findOne({
      where: { tenantId, code },
      relations: { tenant: true },
    });
  }

  public async revoke(tenantId: string, id: string): Promise<boolean> {
    const result = await this.repository.update(
      { tenantId, id },
      { revokedAt: new Date() },
    );
    return (result.affected ?? 0) > 0;
  }

  // System maintenance only: sweep all tenants without exposing targets or codes.
  public async purgeExpiredBatch(): Promise<number> {
    const [result] = await this.repository.manager.query<{ count: number }[]>(
      `WITH expired AS (
         SELECT id, tenant_id FROM short_link
         WHERE expires_at <= now()
         ORDER BY expires_at, id
         LIMIT $1 FOR UPDATE SKIP LOCKED
       ), revoked AS (
         SELECT id, tenant_id FROM short_link
         WHERE revoked_at IS NOT NULL
         ORDER BY revoked_at, id
         LIMIT $1 FOR UPDATE SKIP LOCKED
       ), deleted AS (
         DELETE FROM short_link AS link
         USING (
           SELECT id, tenant_id FROM expired
           UNION
           SELECT id, tenant_id FROM revoked
           LIMIT $1
         ) AS candidates
         WHERE link.id = candidates.id AND link.tenant_id = candidates.tenant_id
         RETURNING 1
       )
       SELECT COUNT(*)::integer AS count FROM deleted`,
      [PURGE_BATCH_SIZE],
    );
    return result.count;
  }
}
