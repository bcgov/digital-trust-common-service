import { JOB_QUEUES } from '@app/pg-boss';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { JobsService } from '../../jobs/jobs.service';

import { ShortLinkRepository } from './short-link.repository';

const MAX_BATCHES_PER_RUN = 50;

@Injectable()
export class ShortLinkPurgeWorker implements OnModuleInit {
  private readonly logger = new Logger(ShortLinkPurgeWorker.name);

  public constructor(
    private readonly jobs: JobsService,
    private readonly config: ConfigService,
    private readonly links: ShortLinkRepository,
  ) {}

  public async onModuleInit(): Promise<void> {
    const workersEnabled =
      this.config.get<string>('PG_BOSS_WORKERS_ENABLED', 'true') !== 'false';

    await this.jobs.registerWorker(
      JOB_QUEUES.SHORT_LINK_PURGE,
      () => this.handle(),
      { enabled: workersEnabled },
    );
    if (workersEnabled) {
      await this.jobs.schedule(JOB_QUEUES.SHORT_LINK_PURGE, '0 * * * *', {});
    }
  }

  public async handle(): Promise<void> {
    let total = 0;
    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
      const deleted = await this.links.purgeExpiredBatch();
      total += deleted;
      if (deleted === 0) {
        break;
      }
    }
    this.logger.log(`short-link.purge deleted ${total} link(s)`);
  }
}
