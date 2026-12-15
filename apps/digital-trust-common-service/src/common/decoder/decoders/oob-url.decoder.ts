import { BadGatewayException, Injectable } from '@nestjs/common';

import { UrlDecoder } from '../url-decoder';

@Injectable()
export class OobUrlDecoder extends UrlDecoder<Record<string, unknown>> {
  public supports(url: URL): boolean {
    return url.searchParams.has('oob');
  }

  public decode(url: URL): Record<string, unknown> {
    try {
      const encoded = url.searchParams.get('oob');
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
