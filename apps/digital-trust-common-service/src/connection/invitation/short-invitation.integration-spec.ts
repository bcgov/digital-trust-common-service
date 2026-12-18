import { randomUUID } from 'node:crypto';

import { AppDataSource } from '@app/database/data-source';
import { OidcConfigService } from '@app/oidc/config';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { DataSource, In, QueryRunner } from 'typeorm';

import { AdapterRegistry } from '../../adapter-registry/adapter-registry.service';
import { DomainAuditService } from '../../audit-log/domain-audit.service';
import { OobUrlDecoder } from '../../common/decoder/decoders/oob-url.decoder';
import { UrlDecoderRegistry } from '../../common/decoder/url-decoder.registry';
import { ShortLink } from '../../common/short-link/short-link.entity';
import { ShortLinkRepository } from '../../common/short-link/short-link.repository';
import { ShortLinkService } from '../../common/short-link/short-link.service';
import { JobsService } from '../../jobs/jobs.service';
import { OperationState } from '../../operation/operation.entity';
import { OperationService } from '../../operation/operation.service';
import { SEED_ENTITIES } from '../../seed/seed.constants';
import { Tenant } from '../../tenant/tenant.entity';
import {
  Connection,
  ConnectionProtocol,
  ConnectionState,
  ConnectorType,
} from '../connection.entity';
import { ConnectionRepository } from '../connection.repository';
import { ConnectionService } from '../connection.service';

import { ShortInvitationService } from './short-invitation.service';

describe('short invitation lookup (integration)', () => {
  let dataSource: DataSource;
  let repository: ConnectionRepository;
  let linkRepository: ShortLinkRepository;
  let links: ShortLinkService;
  let storedLink: ShortLink;
  let tenants: Tenant[];

  beforeAll(async () => {
    dataSource = new DataSource({
      ...AppDataSource.options,
      entities: [...SEED_ENTITIES, ShortLink],
    });
    await dataSource.initialize();
    const tenantRepository = dataSource.getRepository(Tenant);
    tenants = await tenantRepository.save(
      ['issuer', 'other'].map((name) =>
        tenantRepository.create({
          name,
          slug: `short-invitation-${name}-${randomUUID()}`,
        }),
      ),
    );
    const connections = dataSource.getRepository(Connection);
    repository = new ConnectionRepository(connections);
    linkRepository = new ShortLinkRepository(
      dataSource.getRepository(ShortLink),
    );
    links = new ShortLinkService(linkRepository);
    storedLink = await links.create(
      tenants[0].id,
      'https://issuer.example.test/interaction',
      new Date(Date.now() + 86400000),
    );
    await connections.save(
      connections.create({
        tenantId: tenants[0].id,
        connectorType: ConnectorType.TRACTION,
        protocol: ConnectionProtocol.DIDCOMM_V1,
        state: ConnectionState.INVITED,
        invitationShortLinkId: storedLink.id,
        metadata: {},
      }),
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      if (tenants) {
        const ids = tenants.map((tenant) => tenant.id);
        await dataSource
          .getRepository(Connection)
          .delete({ tenantId: In(ids) });
        await dataSource.getRepository(Tenant).delete({ id: In(ids) });
      }
      await dataSource.destroy();
    }
  });

  it('finds only the matching code and connection link in the owning tenant', async () => {
    await expect(
      linkRepository.findByCode(tenants[0].id, storedLink.code),
    ).resolves.toMatchObject({ id: storedLink.id });
    await expect(
      linkRepository.findByCode(tenants[1].id, storedLink.code),
    ).resolves.toBeNull();
    await expect(
      repository.findByInvitationShortLinkId(tenants[0].id, storedLink.id),
    ).resolves.toMatchObject({ tenantId: tenants[0].id });
    await expect(
      repository.findByInvitationShortLinkId(tenants[1].id, storedLink.id),
    ).resolves.toBeNull();
    await expect(
      repository.findByInvitationShortLinkId(tenants[0].id, randomUUID()),
    ).resolves.toBeNull();
  });

  it('can use the tenant and invitation code index for a lookup', async () => {
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await runner.query('SET LOCAL enable_seqscan = off');
      const plan: unknown = await runner.query(
        `EXPLAIN (FORMAT JSON)
         SELECT * FROM short_link WHERE tenant_id = $1 AND code = $2`,
        [tenants[0].id, storedLink.code],
      );
      const serialized = JSON.stringify(plan);
      expect(serialized).toContain('uq_short_link_tenant_code');
      expect(serialized).toMatch(/"Index Cond":"[^"]*tenant_id[^"]*code/);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('creates a connection and resolves its stored short link', async () => {
    const invitation = {
      '@id': 'invitation-1',
      '@type': 'https://didcomm.org/out-of-band/1.1/invitation',
    };
    const encoded = Buffer.from(JSON.stringify(invitation)).toString(
      'base64url',
    );
    const invitationUrl = `https://agent.example.test/invite?oob=${encoded}`;
    const shortInvitations = new ShortInvitationService(
      repository,
      new OidcConfigService(
        new ConfigService({ APP_PUBLIC_URL: 'https://service.example.test' }),
      ),
      new UrlDecoderRegistry([new OobUrlDecoder()]),
      links,
    );
    const module = await Test.createTestingModule({
      providers: [
        ConnectionService,
        { provide: ConnectionRepository, useValue: repository },
        { provide: ShortInvitationService, useValue: shortInvitations },
        { provide: DomainAuditService, useValue: { emit: jest.fn() } },
        {
          provide: AdapterRegistry,
          useValue: {
            resolve: jest.fn().mockResolvedValue({
              adapter: {
                createInvitation: jest.fn().mockResolvedValue({
                  invitationId: 'invitation-1',
                  invitationUrl,
                }),
              },
              connector: { connectorType: ConnectorType.TRACTION },
              context: {},
            }),
          },
        },
        {
          provide: OperationService,
          useValue: {
            createOperation: jest.fn().mockResolvedValue({ id: randomUUID() }),
            transitionState: jest
              .fn()
              .mockImplementation(
                (id: string, state: OperationState, result: unknown) =>
                  Promise.resolve({ id, state, result }),
              ),
          },
        },
        { provide: JobsService, useValue: {} },
        { provide: EventEmitter2, useValue: {} },
      ],
    }).compile();
    try {
      const tenantId = tenants[0].id;
      const operation = await module.get(ConnectionService).create(
        tenantId,
        {},
        {
          sub: 'user',
          tokenType: 'user',
          clientId: 'client',
          tenantId,
          roles: [],
          scope: 'connections:manage',
          scopes: ['connections:manage'],
          iss: 'https://service.example.test/oidc',
          aud: 'https://service.example.test/oidc',
          exp: 9999999999,
          iat: 1,
        },
      );
      expect(operation.state).toBe(OperationState.COMPLETED);
      const result = operation.result;
      if (
        !result ||
        !('connection_id' in result) ||
        !('invitation_url' in result) ||
        !('short_invitation_url' in result)
      ) {
        throw new Error('Missing invitation result');
      }
      expect(result.invitation_url).toBe(invitationUrl);
      const connectionId = result.connection_id;
      if (typeof connectionId !== 'string')
        throw new Error('Missing connection');
      const connection = await repository.findByIdForTenant(
        tenantId,
        connectionId,
      );
      const code = new URL(String(result.short_invitation_url)).pathname
        .split('/')
        .pop();
      if (typeof code !== 'string') throw new Error('Missing short code');
      const link = await links.resolve(tenantId, code);
      expect(connection?.invitationShortLinkId).toBe(link.id);
      expect(connection?.metadata).not.toHaveProperty('shortInvitationCode');
      expect(result.short_invitation_url).toBe(
        `https://service.example.test/api/v1/tenants/${tenantId}/invitation-id/${code}`,
      );
      await expect(shortInvitations.resolve(tenantId, code)).resolves.toEqual(
        invitation,
      );
      await expect(
        shortInvitations.resolve(tenants[1].id, code),
      ).rejects.toThrow('Short link not found');
    } finally {
      await module.close();
    }
  });

  describe('short-link purge', () => {
    let runner: QueryRunner;
    let purgeRepository: ShortLinkRepository;

    beforeEach(async () => {
      runner = dataSource.createQueryRunner();
      await runner.startTransaction();
      const schema = `short_link_purge_${randomUUID().replaceAll('-', '')}`;
      await runner.query(`CREATE SCHEMA "${schema}"`);
      await runner.query(`SET LOCAL search_path TO "${schema}", public`);
      await runner.query(
        'CREATE TABLE short_link (LIKE public.short_link INCLUDING ALL)',
      );
      purgeRepository = new ShortLinkRepository(
        runner.manager.getRepository(ShortLink),
      );
    });

    afterEach(async () => {
      await runner.rollbackTransaction();
      await runner.release();
    });

    it('removes expired and revoked targets across tenants but preserves live links', async () => {
      await runner.query(
        `INSERT INTO short_link (tenant_id, code, target_url, expires_at, revoked_at)
         VALUES
           ($1, 'live', 'https://example.test/live', now() + interval '1 day', NULL),
           ($1, 'expired', 'https://example.test/expired', now() - interval '1 day', NULL),
           ($1, 'boundary', 'https://example.test/boundary', now(), NULL),
           ($2, 'revoked', 'https://example.test/revoked', now() + interval '1 day', now()),
           ($2, 'both', 'https://example.test/both', now() - interval '1 day', now())`,
        tenants.map((tenant) => tenant.id),
      );
      expect(await purgeRepository.purgeExpiredBatch()).toBe(4);
      expect(
        await runner.query('SELECT code, target_url FROM short_link'),
      ).toEqual([{ code: 'live', target_url: 'https://example.test/live' }]);
      expect(await purgeRepository.purgeExpiredBatch()).toBe(0);
    });

    it('deletes at most 500 rows per batch and leaves the rest for later', async () => {
      await runner.query(
        `INSERT INTO short_link (tenant_id, code, target_url, expires_at)
         SELECT $1, n::text, 'https://example.test/expired', now() - interval '1 day'
         FROM generate_series(1, 501) AS n`,
        [tenants[0].id],
      );
      expect(await purgeRepository.purgeExpiredBatch()).toBe(500);
      expect(
        await runner.query('SELECT COUNT(*)::integer AS count FROM short_link'),
      ).toEqual([{ count: 1 }]);
      expect(await purgeRepository.purgeExpiredBatch()).toBe(1);
      expect(await purgeRepository.purgeExpiredBatch()).toBe(0);
    });
  });
});
