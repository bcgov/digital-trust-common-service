import { BadGatewayException, Inject, Injectable } from '@nestjs/common';

import { INVITATION_DECODERS, InvitationDecoder } from './invitation-decoder';

@Injectable()
export class InvitationDecoderRegistry {
  public constructor(
    @Inject(INVITATION_DECODERS)
    private readonly decoders: InvitationDecoder[],
  ) {}

  public decode(invitationUrl: string): Record<string, unknown> {
    let url: URL;
    try {
      url = new URL(invitationUrl);
    } catch {
      throw new BadGatewayException('Connector returned an invalid invitation');
    }

    const decoder = this.decoders.find((candidate) => candidate.supports(url));
    if (!decoder) {
      throw new BadGatewayException('Connector returned an invalid invitation');
    }
    return decoder.decode(url);
  }
}
