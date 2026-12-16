import { BadGatewayException, Inject, Injectable } from '@nestjs/common';

import { URL_DECODERS, UrlDecoder } from './url-decoder';

@Injectable()
export class UrlDecoderRegistry<T = unknown> {
  public constructor(
    @Inject(URL_DECODERS)
    private readonly decoders: UrlDecoder<T>[],
  ) {}

  public decode(value: string): T {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new BadGatewayException('Invalid URL');
    }

    const decoder = this.decoders.find((candidate) => candidate.supports(url));
    if (!decoder) {
      throw new BadGatewayException('No decoder supports this URL');
    }
    return decoder.decode(url);
  }
}
