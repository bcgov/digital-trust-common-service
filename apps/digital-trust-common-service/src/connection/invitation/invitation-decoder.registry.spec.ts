import { BadGatewayException } from '@nestjs/common';

import { OobInvitationDecoder } from './decoders/oob-invitation.decoder';
import { InvitationDecoder } from './invitation-decoder';
import { InvitationDecoderRegistry } from './invitation-decoder.registry';

describe('InvitationDecoderRegistry', () => {
  const invitation = { '@id': 'invitation-1' };
  const encoded = Buffer.from(JSON.stringify(invitation)).toString('base64url');

  it('selects a matching registered decoder', () => {
    const decodeOther = jest.fn().mockReturnValue({ format: 'other' });
    const other: InvitationDecoder = {
      supports: jest.fn((url: URL) => url.searchParams.has('other')),
      decode: decodeOther,
    };
    const registry = new InvitationDecoderRegistry([
      new OobInvitationDecoder(),
      other,
    ]);

    expect(
      registry.decode(`https://agent.example.test/?oob=${encoded}`),
    ).toEqual(invitation);
    expect(decodeOther).not.toHaveBeenCalled();
    expect(registry.decode('https://agent.example.test/?other=value')).toEqual({
      format: 'other',
    });
    expect(decodeOther).toHaveBeenCalledWith(
      new URL('https://agent.example.test/?other=value'),
    );
  });

  it.each([
    'not a URL',
    'https://agent.example.test/?c_i=unsupported',
    'https://agent.example.test/?oob=',
    'https://agent.example.test/?oob=invalid',
  ])('rejects malformed or unsupported invitations: %s', (url) => {
    const registry = new InvitationDecoderRegistry([
      new OobInvitationDecoder(),
    ]);
    expect(() => registry.decode(url)).toThrow(BadGatewayException);
  });
});
