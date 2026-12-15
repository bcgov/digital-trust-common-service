import { randomUUID } from 'node:crypto';

import { AppDataSource } from '@app/database/data-source';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { DataSource, In } from 'typeorm';

import { AdapterRegistry } from '../../adapter-registry/adapter-registry.service';
import { DomainAuditService } from '../../audit-log/domain-audit.service';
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

import { OobInvitationDecoder } from './decoders/oob-invitation.decoder';
import { InvitationDecoderRegistry } from './invitation-decoder.registry';
import { ShortInvitationService } from './short-invitation.service';

describe('short invitation lookup (integration)', () => {
  let dataSource: DataSource;
  let repository: ConnectionRepository;
  let tenants: Tenant[];

  beforeAll(async () => {
    dataSource = new DataSource({
      ...AppDataSource.options,
      entities: [...SEED_ENTITIES],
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
    await connections.save(
      connections.create({
        tenantId: tenants[0].id,
        connectorType: ConnectorType.TRACTION,
        protocol: ConnectionProtocol.DIDCOMM_V1,
        state: ConnectionState.INVITED,
        metadata: { shortInvitationCode: 'test-code' },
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

  it('finds only the matching code in the owning tenant', async () => {
    await expect(
      repository.findByShortInvitationCode(tenants[0].id, 'test-code'),
    ).resolves.toMatchObject({ tenantId: tenants[0].id });
    await expect(
      repository.findByShortInvitationCode(tenants[1].id, 'test-code'),
    ).resolves.toBeNull();
    await expect(
      repository.findByShortInvitationCode(tenants[0].id, 'other-code'),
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
         SELECT * FROM connection
         WHERE tenant_id = $1 AND metadata ->> 'shortInvitationCode' = $2`,
        [tenants[0].id, 'test-code'],
      );
      const serialized = JSON.stringify(plan);
      expect(serialized).toContain('idx_connection_tenant_short_invitation');
      expect(serialized).toMatch(
        /"Index Cond":"[^"]*tenant_id[^"]*shortInvitationCode/,
      );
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
      new ConfigService({ APP_PUBLIC_URL: 'https://service.example.test' }),
      new InvitationDecoderRegistry([new OobInvitationDecoder()]),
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
      const code = connection?.metadata.shortInvitationCode;
      if (typeof code !== 'string') throw new Error('Missing short code');
      expect(result.short_invitation_url).toBe(
        `https://service.example.test/api/v1/tenants/${tenantId}/short-invitations/${code}`,
      );
      await expect(shortInvitations.resolve(tenantId, code)).resolves.toEqual(
        invitation,
      );
      await expect(
        shortInvitations.resolve(tenants[1].id, code),
      ).rejects.toThrow('Invitation not found');
    } finally {
      await module.close();
    }
  });
});
