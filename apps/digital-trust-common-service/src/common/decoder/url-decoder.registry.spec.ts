import { BadGatewayException } from '@nestjs/common';

import { OobUrlDecoder } from './decoders/oob-url.decoder';
import { UrlDecoder } from './url-decoder';
import { UrlDecoderRegistry } from './url-decoder.registry';

describe('UrlDecoderRegistry', () => {
  const invitation = { '@id': 'invitation-1' };
  const encoded = Buffer.from(JSON.stringify(invitation)).toString('base64url');

  it('selects a matching registered decoder', () => {
    const decodeOther = jest.fn().mockReturnValue({ format: 'other' });
    const other: UrlDecoder = {
      supports: jest.fn((url: URL) => url.searchParams.has('other')),
      decode: decodeOther,
    };
    const registry = new UrlDecoderRegistry([new OobUrlDecoder(), other]);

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
    const registry = new UrlDecoderRegistry([new OobUrlDecoder()]);
    expect(() => registry.decode(url)).toThrow(BadGatewayException);
  });

  it('supports decoders returning non-object values', () => {
    const decoder: UrlDecoder<number> = {
      supports: (url) => url.searchParams.has('number'),
      decode: (url) => Number(url.searchParams.get('number')),
    };
    const registry = new UrlDecoderRegistry([decoder]);
    const result: number = registry.decode('https://example.test/?number=42');

    expect(result).toBe(42);
  });
});
