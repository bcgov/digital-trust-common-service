import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { ShortLink } from './short-link.entity';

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
}
