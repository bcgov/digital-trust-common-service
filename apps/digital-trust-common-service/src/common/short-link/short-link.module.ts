import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { JobsModule } from '../../jobs/jobs.module';

import { ShortLinkPurgeWorker } from './short-link-purge.worker';
import { ShortLink } from './short-link.entity';
import { ShortLinkRepository } from './short-link.repository';
import { ShortLinkService } from './short-link.service';

@Module({
  imports: [TypeOrmModule.forFeature([ShortLink]), JobsModule],
  providers: [ShortLinkRepository, ShortLinkService, ShortLinkPurgeWorker],
  exports: [ShortLinkService],
})
export class ShortLinkModule {}
