import { randomBytes } from 'node:crypto';

import {
  BadGatewayException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { API_BASE_PATH } from '../common/constants/api-version.constants';

import { ConnectionRepository } from './connection.repository';

const SHORT_INVITATION_LIFETIME_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class ShortInvitationService {
  public constructor(
    private readonly connections: ConnectionRepository,
    private readonly config: ConfigService,
  ) {}

  public create(
    tenantId: string,
    invitationUrl: string,
  ): {
    code: string;
    expiresAt: string;
    url: string;
  } {
    this.decode(invitationUrl);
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

  public async resolve(
    tenantId: string,
    code: string,
  ): Promise<Record<string, unknown>> {
    const connection = await this.connections.findByShortInvitationCode(
      tenantId,
      code,
    );
    if (!connection) {
      throw new NotFoundException('Invitation not found');
    }

    const { shortInvitationExpiresAt, invitationUrl } = connection.metadata;
    if (
      typeof shortInvitationExpiresAt !== 'string' ||
      Number.isNaN(Date.parse(shortInvitationExpiresAt))
    ) {
      throw new BadGatewayException('Invitation expiry is invalid');
    }
    if (Date.parse(shortInvitationExpiresAt) <= Date.now()) {
      throw new GoneException('Invitation expired');
    }
    if (typeof invitationUrl !== 'string') {
      throw new BadGatewayException('Invitation URL is unavailable');
    }
    return this.decode(invitationUrl);
  }

  private decode(invitationUrl: string): Record<string, unknown> {
    try {
      const encoded = new URL(invitationUrl).searchParams.get('oob');
      if (!encoded) {
        throw new Error('Missing OOB invitation');
      }
      const invitation: unknown = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8'),
      );
      if (
        typeof invitation !== 'object' ||
        invitation === null ||
        Array.isArray(invitation)
      ) {
        throw new Error('Invalid OOB invitation');
      }
      return invitation as Record<string, unknown>;
    } catch {
      throw new BadGatewayException('Connector returned an invalid invitation');
    }
  }
}
