import type { Server } from 'node:http';

import { INestApplication, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { ConnectionRepository } from '../connection.repository';

import { OobInvitationDecoder } from './decoders/oob-invitation.decoder';
import { INVITATION_DECODERS } from './invitation-decoder';
import { InvitationDecoderRegistry } from './invitation-decoder.registry';
import { ShortInvitationController } from './short-invitation.controller';
import { ShortInvitationService } from './short-invitation.service';

describe('ShortInvitationController', () => {
  const tenantId = '123e4567-e89b-42d3-a456-426614174001';
  const otherTenantId = '123e4567-e89b-42d3-a456-426614174002';
  const message = { '@id': 'invitation-1', '@type': 'example' };
  const encoded = Buffer.from(JSON.stringify(message)).toString('base64url');
  const find = jest.fn();
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ShortInvitationController],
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
        { provide: ConfigService, useValue: new ConfigService() },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();
  });

  afterAll(async () => app.close());

  it('serves JSON without authentication only for the matching tenant and code', async () => {
    find.mockImplementation((tenant: string, code: string) =>
      Promise.resolve(
        tenant === tenantId && (code === 'valid' || code === 'expired')
          ? {
              metadata: {
                invitationUrl: `https://agent.example.test/?oob=${encoded}`,
                shortInvitationExpiresAt:
                  code === 'valid'
                    ? '2099-01-01T00:00:00.000Z'
                    : '2000-01-01T00:00:00.000Z',
              },
            }
          : null,
      ),
    );
    const response = await request(app.getHttpServer() as Server)
      .get(`/api/v1/tenants/${tenantId}/short-invitations/valid`)
      .expect(200)
      .expect('Content-Type', /json/)
      .expect('Cache-Control', 'no-store');
    expect(response.body).toEqual(message);

    await request(app.getHttpServer() as Server)
      .get(`/api/v1/tenants/${otherTenantId}/short-invitations/valid`)
      .expect(404);
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/tenants/${tenantId}/short-invitations/invalid`)
      .expect(404);
    await request(app.getHttpServer() as Server)
      .get(`/api/v1/tenants/${tenantId}/short-invitations/expired`)
      .expect(410);
  });
});
