import { randomBytes } from 'node:crypto';

import {
  BadRequestException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { assertTenantActive } from '../../tenant/assert-tenant-active';

import { ShortLink } from './short-link.entity';
import { ShortLinkRepository } from './short-link.repository';

@Injectable()
export class ShortLinkService {
  public constructor(private readonly links: ShortLinkRepository) {}

  public async create(
    tenantId: string,
    targetUrl: string,
    expiresAt: Date,
  ): Promise<ShortLink> {
    try {
      new URL(targetUrl);
    } catch {
      throw new BadRequestException(
        'Short-link target must be an absolute URL',
      );
    }
    if (
      !Number.isFinite(expiresAt.getTime()) ||
      expiresAt.getTime() <= Date.now()
    ) {
      throw new BadRequestException('Short-link expiry must be in the future');
    }
    return this.links.create({
      tenantId,
      code: randomBytes(16).toString('base64url'),
      targetUrl,
      expiresAt,
    });
  }

  public async resolve(tenantId: string, code: string): Promise<ShortLink> {
    const link = await this.links.findByCode(tenantId, code);
    if (!link) {
      throw new NotFoundException('Short link not found');
    }
    assertTenantActive(link.tenant);
    if (link.revokedAt || link.expiresAt.getTime() <= Date.now()) {
      throw new GoneException('Short link expired or revoked');
    }
    return link;
  }

  public async revoke(tenantId: string, id: string): Promise<void> {
    if (!(await this.links.revoke(tenantId, id))) {
      throw new NotFoundException('Short link not found');
    }
  }
}
