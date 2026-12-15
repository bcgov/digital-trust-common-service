import { randomBytes } from 'node:crypto';

import {
  BadGatewayException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { API_BASE_PATH } from '../../common/constants/api-version.constants';
import { UrlDecoderRegistry } from '../../common/decoder/url-decoder.registry';
import { assertTenantActive } from '../../tenant/assert-tenant-active';
import { ConnectionState } from '../connection.entity';
import { ConnectionRepository } from '../connection.repository';

const SHORT_INVITATION_LIFETIME_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ShortInvitationService<T = unknown> {
  public constructor(
    private readonly connections: ConnectionRepository,
    private readonly config: ConfigService,
    private readonly decoder: UrlDecoderRegistry<T>,
  ) {}

  public create(
    tenantId: string,
    invitationUrl: string,
  ): {
    code: string;
    expiresAt: string;
    url: string;
  } {
    this.decoder.decode(invitationUrl);
    const code = randomBytes(16).toString('base64url');
    const origin = this.config.getOrThrow<string>('APP_PUBLIC_URL');
    const url = new URL(
      `${API_BASE_PATH}/tenants/${tenantId}/short-invitations/${code}`,
      origin,
    ).toString();
    return {
      code,
      expiresAt: new Date(
        Date.now() + SHORT_INVITATION_LIFETIME_MS,
      ).toISOString(),
      url,
    };
  }

  public async resolve(tenantId: string, code: string): Promise<T> {
    const connection = await this.connections.findByShortInvitationCode(
      tenantId,
      code,
    );
    if (!connection) {
      throw new NotFoundException('Invitation not found');
    }

    assertTenantActive(connection.tenant);
    if (connection.state === ConnectionState.ABANDONED) {
      throw new GoneException('Invitation abandoned');
    }

    const invitationUrl = this.validateInvitationMetadata(connection.metadata);
    return this.decoder.decode(invitationUrl);
  }

  private validateInvitationMetadata(
    metadata: Record<string, unknown>,
  ): string {
    const { shortInvitationExpiresAt, invitationUrl } = metadata;
    const expiry =
      typeof shortInvitationExpiresAt === 'string'
        ? Date.parse(shortInvitationExpiresAt)
        : NaN;

    switch (true) {
      case Number.isNaN(expiry):
        throw new BadGatewayException('Invitation expiry is invalid');
      case expiry <= Date.now():
        throw new GoneException('Invitation expired');
      case typeof invitationUrl !== 'string':
        throw new BadGatewayException('Invitation URL is unavailable');
      default:
        return invitationUrl;
    }
  }
}
