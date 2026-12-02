import { BadRequestException, NotFoundException } from '@nestjs/common';

import { decodeCursor, encodeCursor } from '../common/cursor-pagination';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';

import { CredentialReadService } from './credential-read.service';
import { CredentialState } from './credential.entity';
import { CredentialRepository } from './credential.repository';

describe('CredentialReadService', () => {
  const credentials = {
    findPageForTenant: jest.fn(),
    findByIdForTenant: jest.fn(),
  };
  const service = new CredentialReadService(
    credentials as unknown as CredentialRepository,
  );
  const cursor = {
    createdAt: '2026-01-01T00:00:00.123456Z',
    id: '123e4567-e89b-42d3-a456-426614174000',
  };

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('passes filters and decoded cursor to the tenant-scoped query', async () => {
    credentials.findPageForTenant.mockResolvedValue({
      items: [],
      nextCursor: cursor,
      hasMore: true,
    });

    const page = await service.list('tenant', {
      cursor: encodeCursor(cursor),
      state: CredentialState.ISSUED,
      issuanceProfileId: 'profile',
      connectionId: 'connection',
      format: CredentialDefinitionFormat.ANONCREDS,
    });

    expect(credentials.findPageForTenant).toHaveBeenCalledWith('tenant', {
      limit: 20,
      cursor,
      state: CredentialState.ISSUED,
      issuanceProfileId: 'profile',
      connectionId: 'connection',
      format: CredentialDefinitionFormat.ANONCREDS,
    });
    expect(page.pagination.has_more).toBe(true);
    expect(decodeCursor(page.pagination.next_cursor!)).toEqual(cursor);
  });

  it('rejects invalid and empty cursors before querying', async () => {
    for (const cursorValue of ['', 'invalid']) {
      await expect(
        service.list('tenant', { cursor: cursorValue }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(credentials.findPageForTenant).not.toHaveBeenCalled();
  });

  it('returns 404 for a credential outside the tenant or absent', async () => {
    credentials.findByIdForTenant.mockResolvedValue(null);

    await expect(service.get('tenant', 'id')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(credentials.findByIdForTenant).toHaveBeenCalledWith('id', 'tenant');
  });
});
