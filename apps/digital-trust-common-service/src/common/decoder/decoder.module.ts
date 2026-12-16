import { Module } from '@nestjs/common';

import { OobUrlDecoder } from './decoders/oob-url.decoder';
import { URL_DECODERS } from './url-decoder';
import { UrlDecoderRegistry } from './url-decoder.registry';

@Module({
  providers: [
    UrlDecoderRegistry,
    OobUrlDecoder,
    {
      provide: URL_DECODERS,
      useFactory: (oob: OobUrlDecoder) => [oob],
      inject: [OobUrlDecoder],
    },
  ],
  exports: [UrlDecoderRegistry],
})
export class DecoderModule {}
