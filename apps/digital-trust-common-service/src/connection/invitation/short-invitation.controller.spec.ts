import type { Server } from 'node:http';

import { OidcConfigService } from '@app/oidc/config';
import { INestApplication, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { DecoderModule } from '../../common/decoder/decoder.module';
import { ShortLinkRepository } from '../../common/short-link/short-link.repository';
import { ShortLinkService } from '../../common/short-link/short-link.service';
import { TenantStatus } from '../../tenant/tenant.entity';
import { ConnectionState } from '../connection.entity';
import { ConnectionRepository } from '../connection.repository';

import { ShortInvitationController } from './short-invitation.controller';
import { ShortInvitationService } from './short-invitation.service';

describe('ShortInvitationController', () => {
  const tenantId = '123e4567-e89b-42d3-a456-426614174001';
  const otherTenantId = '123e4567-e89b-42d3-a456-426614174002';
  const message = { '@id': 'invitation-1', '@type': 'example' };
  const encoded = Buffer.from(JSON.stringify(message)).toString('base64url');
  const find = jest.fn();
  const findConnection = jest.fn();
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [DecoderModule],
      controllers: [ShortInvitationController],
      providers: [
        ShortInvitationService,
        ShortLinkService,
        {
          provide: ShortLinkRepository,
          useValue: { findByCode: find },
        },
        {
          provide: ConnectionRepository,
          useValue: { findByInvitationShortLinkId: findConnection },
        },
        { provide: ConfigService, useValue: new ConfigService() },
        OidcConfigService,
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();
  });

  afterAll(async () => app.close());

  it('serves JSON without authentication only for the matching tenant and code', async () => {
    findConnection.mockResolvedValue({ state: ConnectionState.INVITED });
    find.mockImplementation((tenant: string, code: string) =>
      Promise.resolve(
        tenant === tenantId && (code === 'valid' || code === 'expired')
          ? {
              id: 'link-1',
              tenant: { status: TenantStatus.ACTIVE },
              targetUrl: `https://agent.example.test/?oob=${encoded}`,
              expiresAt: new Date(
                code === 'valid'
                  ? '2099-01-01T00:00:00.000Z'
                  : '2000-01-01T00:00:00.000Z',
              ),
            }
          : null,
      ),
    );
    const response = await request(app.getHttpServer() as Server)
      .get(`/api/v1/tenants/${tenantId}/invitation-id/valid`)
      .expect(200)
      .expect('Content-Type', /json/)
      .expect('Cache-Control', 'no-store');
    expect(response.body).toEqual(message);

    await request(app.getHttpServer() as Server)
      .get(`/api/v1/tenants/${otherTenantId}/invitation-id/valid`)
      .expect(404);
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/tenants/${tenantId}/invitation-id/invalid`)
      .expect(404);
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/tenants/${tenantId}/invitation-id/expired`)
      .expect(410);
  });

  it.each([TenantStatus.SUSPENDED, TenantStatus.DEACTIVATED])(
    'refuses a public link after tenant %s',
    async (status) => {
      const link = {
        id: 'link-1',
        tenant: { status: TenantStatus.ACTIVE },
        targetUrl: `https://agent.example.test/?oob=${encoded}`,
        expiresAt: new Date('2099-01-01T00:00:00.000Z'),
      };
      const connection = {
        state: ConnectionState.INVITED,
      };
      find.mockResolvedValue(link);
      findConnection.mockResolvedValue(connection);
      const url = `/api/v1/tenants/${tenantId}/invitation-id/valid`;

      await request(app.getHttpServer() as Server)
        .get(url)
        .expect(200);
      link.tenant.status = status;
      const response = await request(app.getHttpServer() as Server)
        .get(url)
        .expect(403);
      expect(response.body).not.toEqual(message);

      connection.state = ConnectionState.ABANDONED;
      link.tenant.status = TenantStatus.ACTIVE;
      await request(app.getHttpServer() as Server)
        .get(url)
        .expect(410);
    },
  );
});
