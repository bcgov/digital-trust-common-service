import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { ShortLink } from './short-link.entity';
import { ShortLinkRepository } from './short-link.repository';
import { ShortLinkService } from './short-link.service';

@Module({
  imports: [TypeOrmModule.forFeature([ShortLink])],
  providers: [ShortLinkRepository, ShortLinkService],
  exports: [ShortLinkService],
})
export class ShortLinkModule {}
