import { GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { API_BASE_PATH } from '../../common/constants/api-version.constants';
import { UrlDecoderRegistry } from '../../common/decoder/url-decoder.registry';
import { ShortLinkService } from '../../common/short-link/short-link.service';
import { ConnectionState } from '../connection.entity';
import { ConnectionRepository } from '../connection.repository';

const SHORT_INVITATION_LIFETIME_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ShortInvitationService<T = unknown> {
  public constructor(
    private readonly connections: ConnectionRepository,
    private readonly config: ConfigService,
    private readonly decoder: UrlDecoderRegistry<T>,
    private readonly links: ShortLinkService,
  ) {}

  public async create(
    tenantId: string,
    invitationUrl: string,
  ): Promise<{
    id: string;
    expiresAt: string;
    url: string;
  }> {
    this.decoder.decode(invitationUrl);
    const origin = this.config.getOrThrow<string>('APP_PUBLIC_URL');
    const baseUrl = new URL(
      `${API_BASE_PATH}/tenants/${tenantId}/invitation-id/`,
      origin,
    );
    const link = await this.links.create(
      tenantId,
      invitationUrl,
      new Date(Date.now() + SHORT_INVITATION_LIFETIME_MS),
    );
    return {
      id: link.id,
      expiresAt: link.expiresAt.toISOString(),
      url: new URL(link.code, baseUrl).toString(),
    };
  }

  public async resolve(tenantId: string, code: string): Promise<T> {
    const link = await this.links.resolve(tenantId, code);
    const connection = await this.connections.findByInvitationShortLinkId(
      tenantId,
      link.id,
    );
    if (!connection) {
      throw new NotFoundException('Invitation not found');
    }

    if (connection.state === ConnectionState.ABANDONED) {
      throw new GoneException('Invitation abandoned');
    }

    return this.decoder.decode(link.targetUrl);
  }
}
