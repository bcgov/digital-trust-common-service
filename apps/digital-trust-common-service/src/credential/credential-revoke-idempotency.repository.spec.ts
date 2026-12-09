import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { CredentialRevokeIdempotency } from './credential-revoke-idempotency.entity';
import { CredentialRevokeIdempotencyRepository } from './credential-revoke-idempotency.repository';

describe('CredentialRevokeIdempotencyRepository', () => {
  let repository: CredentialRevokeIdempotencyRepository;
  let mockRepo: jest.Mocked<Partial<Repository<CredentialRevokeIdempotency>>>;

  beforeEach(async () => {
    mockRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      delete: jest.fn().mockResolvedValue({ affected: 0, raw: [] }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CredentialRevokeIdempotencyRepository,
        {
          provide: getRepositoryToken(CredentialRevokeIdempotency),
          useValue: mockRepo,
        },
      ],
    }).compile();

    repository = module.get(CredentialRevokeIdempotencyRepository);
  });

  it('scopes idempotency lookup to the tenant and key', async () => {
    await repository.findForTenant('tenant-a', 'key-a');

    expect(mockRepo.findOne).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a', idempotencyKey: 'key-a' },
    });
  });

  it('deletes only expired records for the tenant', async () => {
    const now = new Date('2026-11-27T22:00:00.000Z');

    await repository.deleteExpiredForTenant('tenant-a', now);

    const criteria = (mockRepo.delete as jest.Mock).mock.calls[0][0] as {
      tenantId: string;
      expiresAt: { value: Date };
    };
    expect(criteria.tenantId).toBe('tenant-a');
    expect(criteria.expiresAt.value).toEqual(now);
  });
});
