import {
  BadRequestException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { TenantNotActiveException } from '../../tenant/tenant-not-active.exception';
import { Tenant, TenantStatus } from '../../tenant/tenant.entity';

import { ShortLink } from './short-link.entity';
import { ShortLinkRepository } from './short-link.repository';
import { ShortLinkService } from './short-link.service';

describe('ShortLinkService', () => {
  const tenantId = 'tenant-1';
  const targetUrl = 'https://issuer.example.test/interaction?request_uri=value';
  const expiresAt = new Date('2026-01-02T00:00:00.000Z');
  const repository = {
    create: jest.fn(),
    findByCode: jest.fn(),
    revoke: jest.fn(),
  };
  const link = () =>
    Object.assign(new ShortLink(), {
      id: 'link-1',
      tenantId,
      tenant: Object.assign(new Tenant(), {
        id: tenantId,
        status: TenantStatus.ACTIVE,
      }),
      code: 'code-1',
      targetUrl,
      expiresAt,
      revokedAt: null,
    });
  let service: ShortLinkService;

  beforeEach(async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    jest.resetAllMocks();
    repository.create.mockImplementation((data: Partial<ShortLink>) =>
      Promise.resolve(Object.assign(link(), data)),
    );
    repository.findByCode.mockResolvedValue(link());
    const module = await Test.createTestingModule({
      providers: [
        ShortLinkService,
        { provide: ShortLinkRepository, useValue: repository },
      ],
    }).compile();
    service = module.get(ShortLinkService);
  });

  afterEach(() => jest.useRealTimers());

  it('creates and resolves a URL independently of connections and decoding', async () => {
    const created = await service.create(tenantId, targetUrl, expiresAt);
    const other = await service.create(tenantId, targetUrl, expiresAt);
    expect(created.code).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(other.code).not.toBe(created.code);
    expect(repository.create).toHaveBeenCalledWith({
      tenantId,
      targetUrl,
      expiresAt,
      code: created.code,
    });
    repository.findByCode.mockResolvedValue(created);

    await expect(
      service.resolve(tenantId, created.code),
    ).resolves.toMatchObject({
      targetUrl,
      expiresAt,
    });
    expect(repository.findByCode).toHaveBeenCalledWith(tenantId, created.code);
  });

  it('does not resolve an unknown or cross-tenant code', async () => {
    repository.findByCode.mockResolvedValue(null);
    await expect(
      service.resolve('other-tenant', 'code'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(repository.findByCode).toHaveBeenCalledWith('other-tenant', 'code');
  });

  it('expires a previously usable link at its expiry boundary', async () => {
    await expect(service.resolve(tenantId, 'code')).resolves.toBeDefined();
    jest.setSystemTime(expiresAt);
    await expect(service.resolve(tenantId, 'code')).rejects.toBeInstanceOf(
      GoneException,
    );
  });

  it('refuses a revoked link before its expiry', async () => {
    repository.findByCode.mockResolvedValue({
      ...link(),
      revokedAt: new Date(),
    });
    await expect(service.resolve(tenantId, 'code')).rejects.toBeInstanceOf(
      GoneException,
    );
  });

  it.each([TenantStatus.SUSPENDED, TenantStatus.DEACTIVATED])(
    'refuses a link after tenant %s',
    async (status) => {
      const row = link();
      repository.findByCode.mockResolvedValue(row);
      await expect(service.resolve(tenantId, row.code)).resolves.toBe(row);
      row.tenant.status = status;
      await expect(service.resolve(tenantId, row.code)).rejects.toBeInstanceOf(
        TenantNotActiveException,
      );
    },
  );

  it('revokes only within the given tenant and rejects missing links', async () => {
    repository.revoke.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await service.revoke(tenantId, 'link-1');
    expect(repository.revoke).toHaveBeenCalledWith(tenantId, 'link-1');
    await expect(
      service.revoke('other-tenant', 'link-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([new Date('invalid'), new Date('2026-01-01T00:00:00.000Z')])(
    'rejects invalid or non-future expiry',
    async (expiry) => {
      await expect(
        service.create(tenantId, targetUrl, expiry),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(repository.create).not.toHaveBeenCalled();
    },
  );

  it('rejects invalid URLs before persisting a link', async () => {
    await expect(
      service.create(tenantId, 'not a URL', expiresAt),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repository.create).not.toHaveBeenCalled();
  });
});
