import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { ShortLink } from './short-link.entity';
import { ShortLinkRepository } from './short-link.repository';

describe('ShortLinkRepository', () => {
  const storage = {
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    manager: { query: jest.fn() },
  };
  let repository: ShortLinkRepository;

  beforeEach(async () => {
    jest.resetAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        ShortLinkRepository,
        { provide: getRepositoryToken(ShortLink), useValue: storage },
      ],
    }).compile();
    repository = module.get(ShortLinkRepository);
  });

  it('scopes bearer-code lookup to the target tenant and loads its lifecycle', async () => {
    storage.findOne.mockResolvedValue(null);
    await expect(
      repository.findByCode('tenant-1', 'foreign-code'),
    ).resolves.toBeNull();
    expect(storage.findOne).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-1', code: 'foreign-code' },
      relations: { tenant: true },
    });
  });

  it('includes the tenant in revocation updates', async () => {
    storage.update
      .mockResolvedValueOnce({ affected: 1 })
      .mockResolvedValueOnce({ affected: 0 });
    await expect(repository.revoke('tenant-1', 'link-1')).resolves.toBe(true);
    expect(storage.update).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', id: 'link-1' },
      { revokedAt: expect.any(Date) },
    );
    await expect(repository.revoke('other-tenant', 'link-1')).resolves.toBe(
      false,
    );
  });

  it('bounds maintenance batches and returns only a deletion count', async () => {
    storage.manager.query.mockResolvedValue([{ count: 2 }]);
    await expect(repository.purgeExpiredBatch()).resolves.toBe(2);
    expect(storage.manager.query).toHaveBeenCalledWith(
      expect.stringContaining('LIMIT $1 FOR UPDATE SKIP LOCKED'),
      [500],
    );
  });
});
