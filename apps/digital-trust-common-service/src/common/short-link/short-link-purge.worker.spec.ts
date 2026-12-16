import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { JobsService } from '../../jobs/jobs.service';

import { ShortLinkPurgeWorker } from './short-link-purge.worker';
import { ShortLinkRepository } from './short-link.repository';

describe('ShortLinkPurgeWorker', () => {
  const jobs = { registerWorker: jest.fn(), schedule: jest.fn() };
  const links = { purgeExpiredBatch: jest.fn() };
  let worker: ShortLinkPurgeWorker;
  let config: ConfigService;

  beforeEach(async () => {
    jest.resetAllMocks();
    links.purgeExpiredBatch.mockResolvedValue(0);
    config = new ConfigService();
    const module = await Test.createTestingModule({
      providers: [
        ShortLinkPurgeWorker,
        { provide: JobsService, useValue: jobs },
        { provide: ConfigService, useValue: config },
        { provide: ShortLinkRepository, useValue: links },
      ],
    }).compile();
    worker = module.get(ShortLinkPurgeWorker);
  });

  it('schedules hourly and runs the purge through the registered worker', async () => {
    jest.spyOn(config, 'get').mockReturnValue('true');
    await worker.onModuleInit();
    expect(jobs.schedule).toHaveBeenCalledWith(
      'short-link.purge',
      '0 * * * *',
      {},
    );
    expect(jobs.registerWorker).toHaveBeenCalledWith(
      'short-link.purge',
      expect.any(Function),
      { enabled: true },
    );
    const handler = jobs.registerWorker.mock.calls[0][1] as () => Promise<void>;
    await handler();
    expect(links.purgeExpiredBatch).toHaveBeenCalledTimes(1);
  });

  it('does not schedule or enable the worker on API-only pods', async () => {
    jest.spyOn(config, 'get').mockReturnValue('false');
    await worker.onModuleInit();
    expect(jobs.registerWorker).toHaveBeenCalledWith(
      'short-link.purge',
      expect.any(Function),
      { enabled: false },
    );
    expect(jobs.schedule).not.toHaveBeenCalled();
  });

  it('continues through nonempty batches until drained', async () => {
    links.purgeExpiredBatch
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(0);
    await worker.handle();
    expect(links.purgeExpiredBatch).toHaveBeenCalledTimes(3);
  });

  it('stops after 50 batches even when there is a backlog', async () => {
    links.purgeExpiredBatch.mockResolvedValue(500);
    await worker.handle();
    expect(links.purgeExpiredBatch).toHaveBeenCalledTimes(50);
  });

  it('propagates failures for the job runner to log and retry', async () => {
    const error = new Error('Database unavailable');
    links.purgeExpiredBatch.mockRejectedValue(error);
    await expect(worker.handle()).rejects.toBe(error);
    expect(links.purgeExpiredBatch).toHaveBeenCalledTimes(1);
  });
});
