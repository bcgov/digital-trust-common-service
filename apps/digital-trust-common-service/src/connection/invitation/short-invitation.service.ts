import { OidcConfigService } from '@app/oidc/config';
import { GoneException, Injectable, NotFoundException } from '@nestjs/common';
import QRCode from 'qrcode';

import { API_BASE_PATH } from '../../common/constants/api-version.constants';
import { UrlDecoderRegistry } from '../../common/decoder/url-decoder.registry';
import { ShortLinkService } from '../../common/short-link/short-link.service';
import { ConnectionState } from '../connection.entity';
import { ConnectionRepository } from '../connection.repository';

import { qrTarget } from './qr-target';

const SHORT_INVITATION_LIFETIME_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ShortInvitationService<T = unknown> {
  public constructor(
    private readonly connections: ConnectionRepository,
    private readonly oidcConfig: OidcConfigService,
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
    const origin = this.oidcConfig.getConfig().publicUrl;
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

  public async qrCode(tenantId: string, connectionId: string): Promise<Buffer> {
    const connection = await this.connections.findByIdForTenant(
      tenantId,
      connectionId,
    );
    if (!connection) {
      throw new NotFoundException('Connection not found');
    }

    const target = qrTarget(connection, Date.now());
    switch (target.kind) {
      case 'missing':
        throw new NotFoundException('Invitation not available');
      case 'gone':
        throw new GoneException('Invitation expired or abandoned');
      case 'ready':
        return await QRCode.toBuffer(target.url, { type: 'png' });
      default: {
        const unreachable: never = target;
        return unreachable;
      }
    }
  }
}
