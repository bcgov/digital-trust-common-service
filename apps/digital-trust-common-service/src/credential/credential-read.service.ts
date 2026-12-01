import { Injectable, NotFoundException } from '@nestjs/common';

import { decodeCursor, encodeCursor } from '../common/cursor-pagination';

import { Credential } from './credential.entity';
import { CredentialRepository } from './credential.repository';
import { ListCredentialsQueryDto } from './dto/list-credentials-query.dto';

@Injectable()
export class CredentialReadService {
  public constructor(private readonly credentials: CredentialRepository) {}

  public async list(
    tenantId: string,
    query: ListCredentialsQueryDto,
  ): Promise<{
    data: Credential[];
    pagination: { next_cursor: string | null; has_more: boolean };
  }> {
    const page = await this.credentials.findPageForTenant(tenantId, {
      limit: query.limit ?? 20,
      cursor:
        query.cursor === undefined ? undefined : decodeCursor(query.cursor),
      state: query.state,
      issuanceProfileId: query.issuanceProfileId,
      connectionId: query.connectionId,
      format: query.format,
    });

    return {
      data: page.items,
      pagination: {
        next_cursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
        has_more: page.hasMore,
      },
    };
  }

  public async get(tenantId: string, id: string): Promise<Credential> {
    const credential = await this.credentials.findByIdForTenant(id, tenantId);
    if (!credential) {
      throw new NotFoundException('Credential not found');
    }
    return credential;
  }
}
