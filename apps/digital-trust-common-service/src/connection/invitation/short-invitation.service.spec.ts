import { OidcConfigService } from '@app/oidc/config';
import {
  BadGatewayException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';

import { DecoderModule } from '../../common/decoder/decoder.module';
import { UrlDecoderRegistry } from '../../common/decoder/url-decoder.registry';
import { ShortLink } from '../../common/short-link/short-link.entity';
import { ShortLinkRepository } from '../../common/short-link/short-link.repository';
import { ShortLinkService } from '../../common/short-link/short-link.service';
import { TenantNotActiveException } from '../../tenant/tenant-not-active.exception';
import { TenantStatus } from '../../tenant/tenant.entity';
import { ConnectionState } from '../connection.entity';
import { ConnectionRepository } from '../connection.repository';

import { ShortInvitationService } from './short-invitation.service';

describe('ShortInvitationService', () => {
  const tenantId = '123e4567-e89b-42d3-a456-426614174001';
  const invitation = {
    '@id': 'invitation-1',
    '@type': 'https://didcomm.org/out-of-band/1.1/invitation',
  };
  const encoded = Buffer.from(JSON.stringify(invitation)).toString('base64url');
  const invitationUrl = `https://agent.example.test/invite?oob=${encoded}`;
  const findConnection = jest.fn();
  const links = { create: jest.fn(), findByCode: jest.fn() };
  const activeLink = () => ({
    id: 'link-1',
    code: 'code-1',
    tenantId,
    tenant: { id: tenantId, status: TenantStatus.ACTIVE },
    targetUrl: invitationUrl,
    expiresAt: new Date('2026-01-02T00:00:00.000Z'),
    revokedAt: null,
  });
  let service: ShortInvitationService;
  let decoder: UrlDecoderRegistry;
  let oidcConfig: OidcConfigService;

  beforeEach(async () => {
    jest
      .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
      .setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    jest.resetAllMocks();
    findConnection.mockResolvedValue({
      state: ConnectionState.INVITED,
      metadata: {},
    });
    links.create.mockImplementation((data: Partial<ShortLink>) =>
      Promise.resolve({ ...activeLink(), ...data }),
    );
    links.findByCode.mockResolvedValue(activeLink());
    const config = new ConfigService({
      APP_PUBLIC_URL: 'https://service.example.test',
    });
    const module = await Test.createTestingModule({
      imports: [DecoderModule],
      providers: [
        ShortInvitationService,
        ShortLinkService,
        { provide: ShortLinkRepository, useValue: links },
        {
          provide: ConnectionRepository,
          useValue: {
            findByInvitationShortLinkId: findConnection,
            findByIdForTenant: findConnection,
          },
        },
        { provide: ConfigService, useValue: config },
        OidcConfigService,
      ],
    }).compile();
    service = module.get(ShortInvitationService);
    decoder = module.get(UrlDecoderRegistry);
    oidcConfig = module.get(OidcConfigService);
  });

  afterEach(() => jest.useRealTimers());

  it('stores the target independently and resolves using the connection link, not metadata', async () => {
    const link = await service.create(tenantId, invitationUrl);
    expect(link.id).toBe('link-1');
    expect(link.url).toMatch(
      /^https:\/\/service\.example\.test\/api\/v1\/tenants\/[^/]+\/invitation-id\/[A-Za-z0-9_-]{22}$/,
    );
    expect(link.expiresAt).toBe('2026-01-02T00:00:00.000Z');
    expect(links.create).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        targetUrl: invitationUrl,
        expiresAt: new Date(link.expiresAt),
      }),
    );
    await expect(service.resolve(tenantId, 'code-1')).resolves.toEqual(
      invitation,
    );
    expect(findConnection).toHaveBeenCalledWith(tenantId, link.id);

    jest.advanceTimersByTime(24 * 60 * 60 * 1000);
    await expect(service.resolve(tenantId, 'code-1')).rejects.toBeInstanceOf(
      GoneException,
    );
  });

  it('does not expose a generic short link through the invitation endpoint without a matching connection', async () => {
    findConnection.mockResolvedValue(null);
    await expect(service.resolve(tenantId, 'code-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('does not resolve an unknown or cross-tenant code', async () => {
    links.findByCode.mockResolvedValue(null);
    await expect(
      service.resolve('other-tenant', 'code'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(links.findByCode).toHaveBeenCalledWith('other-tenant', 'code');
    expect(findConnection).not.toHaveBeenCalled();
  });

  it.each([
    TenantStatus.SUSPENDED,
    TenantStatus.DEACTIVATED,
    TenantStatus.PENDING_APPROVAL,
    TenantStatus.REJECTED,
  ])(
    'stops resolving an existing link when its tenant becomes %s',
    async (status) => {
      const link = activeLink();
      links.findByCode.mockResolvedValue(link);
      const decode = jest.spyOn(decoder, 'decode');
      await expect(service.resolve(tenantId, link.code)).resolves.toEqual(
        invitation,
      );
      link.tenant.status = status;
      await expect(service.resolve(tenantId, link.code)).rejects.toBeInstanceOf(
        TenantNotActiveException,
      );
      expect(decode).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses a link whose tenant is missing or soft deleted', async () => {
    links.findByCode.mockResolvedValue({ ...activeLink(), tenant: null });
    await expect(service.resolve(tenantId, 'code-1')).rejects.toBeInstanceOf(
      TenantNotActiveException,
    );
  });

  it('does not revive an abandoned invitation after tenant reactivation', async () => {
    const link = activeLink();
    const connection = { state: ConnectionState.INVITED };
    links.findByCode.mockResolvedValue(link);
    findConnection.mockResolvedValue(connection);
    await expect(service.resolve(tenantId, link.code)).resolves.toEqual(
      invitation,
    );
    link.tenant.status = TenantStatus.DEACTIVATED;
    await expect(service.resolve(tenantId, link.code)).rejects.toBeInstanceOf(
      TenantNotActiveException,
    );
    connection.state = ConnectionState.ABANDONED;
    link.tenant.status = TenantStatus.ACTIVE;
    await expect(service.resolve(tenantId, link.code)).rejects.toMatchObject({
      status: 410,
      message: 'Invitation abandoned',
    });
  });

  it('checks revocation before decoding', async () => {
    links.findByCode.mockResolvedValue({
      ...activeLink(),
      revokedAt: new Date(),
    });
    const decode = jest.spyOn(decoder, 'decode');
    await expect(service.resolve(tenantId, 'code-1')).rejects.toBeInstanceOf(
      GoneException,
    );
    expect(decode).not.toHaveBeenCalled();
  });

  it('does not persist a link if the public origin is missing', async () => {
    jest.spyOn(oidcConfig, 'getConfig').mockImplementationOnce(() => {
      throw new Error('APP_PUBLIC_URL must be configured in production.');
    });
    await expect(service.create(tenantId, invitationUrl)).rejects.toThrow(
      'APP_PUBLIC_URL',
    );
    expect(links.create).not.toHaveBeenCalled();
  });

  it('rejects an unsupported stored target in the OOB handler', async () => {
    links.findByCode.mockResolvedValue({
      ...activeLink(),
      targetUrl: 'https://agent.example.test/?c_i=unsupported',
    });
    await expect(service.resolve(tenantId, 'code-1')).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it.each([
    'https://agent.example.test/invite',
    'https://agent.example.test/invite?c_i=unsupported',
    'https://agent.example.test/invite?oob=',
    'https://agent.example.test/invite?oob=not-json',
    `https://agent.example.test/invite?oob=${Buffer.from('[]').toString('base64url')}`,
    'not a URL',
  ])(
    'rejects invalid connector invitations without storing a link',
    async (url) => {
      await expect(service.create(tenantId, url)).rejects.toBeInstanceOf(
        BadGatewayException,
      );
      expect(links.create).not.toHaveBeenCalled();
    },
  );

  describe('qrCode', () => {
    const shortInvitationUrl = 'https://service.example.test/api/v1/short/abc';
    const metadata = {
      shortInvitationUrl,
      shortInvitationExpiresAt: '2026-01-02T00:00:00.000Z',
    };

    it('renders a PNG that decodes to the short invitation link', async () => {
      findConnection.mockResolvedValue({
        state: ConnectionState.INVITED,
        metadata,
      });

      const { data, width, height } = PNG.sync.read(
        await service.qrCode(tenantId, 'connection-1'),
      );

      expect(findConnection).toHaveBeenCalledWith(tenantId, 'connection-1');
      expect(jsQR(new Uint8ClampedArray(data), width, height)?.data).toBe(
        shortInvitationUrl,
      );
    });

    it.each([
      [null, NotFoundException],
      [{ state: ConnectionState.INVITED, metadata: {} }, NotFoundException],
      [{ state: ConnectionState.ABANDONED, metadata }, GoneException],
    ])('rejects %j', async (connection, error) => {
      findConnection.mockResolvedValue(connection);
      await expect(service.qrCode(tenantId, 'c')).rejects.toBeInstanceOf(error);
    });
  });
});
