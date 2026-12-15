import {
  BadGatewayException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { ConnectionRepository } from '../connection.repository';

import { OobInvitationDecoder } from './decoders/oob-invitation.decoder';
import { INVITATION_DECODERS } from './invitation-decoder';
import { InvitationDecoderRegistry } from './invitation-decoder.registry';
import { ShortInvitationService } from './short-invitation.service';

describe('ShortInvitationService', () => {
  const tenantId = '123e4567-e89b-42d3-a456-426614174001';
  const invitation = {
    '@id': 'invitation-1',
    '@type': 'https://didcomm.org/out-of-band/1.1/invitation',
  };
  const encoded = Buffer.from(JSON.stringify(invitation)).toString('base64url');
  const invitationUrl = `https://agent.example.test/invite?oob=${encoded}`;
  const find = jest.fn();
  let service: ShortInvitationService;
  let decoder: InvitationDecoderRegistry;

  beforeEach(async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    find.mockReset();
    const module = await Test.createTestingModule({
      providers: [
        ShortInvitationService,
        InvitationDecoderRegistry,
        {
          provide: INVITATION_DECODERS,
          useValue: [new OobInvitationDecoder()],
        },
        {
          provide: ConnectionRepository,
          useValue: { findByShortInvitationCode: find },
        },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            APP_PUBLIC_URL: 'https://service.example.test',
          }),
        },
      ],
    }).compile();
    service = module.get(ShortInvitationService);
    decoder = module.get(InvitationDecoderRegistry);
  });

  afterEach(() => jest.useRealTimers());

  it('creates an opaque link that resolves to the invitation for 24 hours', async () => {
    const link = service.create(tenantId, invitationUrl);
    expect(link.code).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(link.url).toBe(
      `https://service.example.test/api/v1/tenants/${tenantId}/short-invitations/${link.code}`,
    );
    expect(link.url.length).toBeLessThan(invitationUrl.length);
    expect(link.expiresAt).toBe('2026-01-02T00:00:00.000Z');
    expect(service.create(tenantId, invitationUrl).code).not.toBe(link.code);

    find.mockResolvedValue({
      metadata: {
        invitationUrl,
        shortInvitationExpiresAt: link.expiresAt,
      },
    });
    await expect(service.resolve(tenantId, link.code)).resolves.toEqual(
      invitation,
    );
    expect(find).toHaveBeenCalledWith(tenantId, link.code);

    jest.advanceTimersByTime(24 * 60 * 60 * 1000);
    await expect(service.resolve(tenantId, link.code)).rejects.toBeInstanceOf(
      GoneException,
    );
  });

  it('does not resolve an unknown or cross-tenant link', async () => {
    find.mockResolvedValue(null);
    await expect(
      service.resolve('other-tenant', 'code'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(find).toHaveBeenCalledWith('other-tenant', 'code');
  });

  it.each([
    {
      metadata: { shortInvitationExpiresAt: 'invalid' },
      status: 502,
      message: 'Invitation expiry is invalid',
    },
    {
      metadata: { shortInvitationExpiresAt: 123 },
      status: 502,
      message: 'Invitation expiry is invalid',
    },
    {
      metadata: { shortInvitationExpiresAt: '2026-01-01T00:00:00.000Z' },
      status: 410,
      message: 'Invitation expired',
    },
    {
      metadata: { shortInvitationExpiresAt: '2026-01-02T00:00:00.000Z' },
      status: 502,
      message: 'Invitation URL is unavailable',
    },
  ])(
    'rejects invalid stored metadata: $message',
    async ({ metadata, status, message }) => {
      find.mockResolvedValue({ metadata });
      await expect(service.resolve(tenantId, 'code')).rejects.toMatchObject({
        status,
        message,
      });
    },
  );

  it('rejects an unsupported stored invitation when resolving a link', async () => {
    find.mockResolvedValue({
      metadata: {
        invitationUrl: 'https://agent.example.test/invite?c_i=unsupported',
        shortInvitationExpiresAt: '2026-01-02T00:00:00.000Z',
      },
    });

    await expect(service.resolve(tenantId, 'code')).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it('uses the injected decoder when creating and resolving links', async () => {
    const decode = jest.spyOn(decoder, 'decode').mockReturnValue(invitation);
    const customUrl = 'https://agent.example.test/custom-invitation';
    const link = service.create(tenantId, customUrl);
    find.mockResolvedValue({
      metadata: {
        invitationUrl: customUrl,
        shortInvitationExpiresAt: link.expiresAt,
      },
    });

    await expect(service.resolve(tenantId, link.code)).resolves.toEqual(
      invitation,
    );
    expect(decode).toHaveBeenCalledTimes(2);
    expect(decode).toHaveBeenNthCalledWith(1, customUrl);
    expect(decode).toHaveBeenNthCalledWith(2, customUrl);
  });

  it.each([
    'https://agent.example.test/invite',
    'https://agent.example.test/invite?c_i=unsupported',
    'https://agent.example.test/invite?oob=',
    'https://agent.example.test/invite?oob=not-json',
    `https://agent.example.test/invite?oob=${Buffer.from('[]').toString('base64url')}`,
    'not a URL',
  ])(
    'rejects an invalid connector invitation before publishing a link',
    (url) => {
      expect(() => service.create(tenantId, url)).toThrow(BadGatewayException);
    },
  );
});
