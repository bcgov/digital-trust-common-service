import { BadGatewayException, Injectable } from '@nestjs/common';

import { InvitationDecoder } from '../invitation-decoder';

@Injectable()
export class OobInvitationDecoder extends InvitationDecoder {
  public supports(invitationUrl: URL): boolean {
    return invitationUrl.searchParams.has('oob');
  }

  public decode(invitationUrl: URL): Record<string, unknown> {
    try {
      const encoded = invitationUrl.searchParams.get('oob');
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
