import type { Repository } from 'typeorm';

import { OidcModel } from '../entities/oidc-model.entity';
import type { OidcClientLookupPort } from '../ports/oidc-client-lookup.port';

import { OidcAdapterFactory } from './oidc-adapter.factory';
import { OidcClientAdapter } from './oidc-client.adapter';
import { OidcModelAdapter } from './oidc-model.adapter';

describe('OidcAdapterFactory', () => {
  let repository: jest.Mocked<Repository<OidcModel>>;
  let mockFindOne: jest.Mock;
  let clientLookup: jest.Mocked<OidcClientLookupPort>;
  let factory: OidcAdapterFactory;

  beforeEach(() => {
    mockFindOne = jest.fn();
    repository = { findOne: mockFindOne } as unknown as jest.Mocked<
      Repository<OidcModel>
    >;
    clientLookup = { findActiveClient: jest.fn() };
    factory = new OidcAdapterFactory(repository, clientLookup);
  });

  it('returns an OidcClientAdapter for the "Client" model', () => {
    expect(factory.forModel('Client')).toBeInstanceOf(OidcClientAdapter);
  });

  it('returns an OidcModelAdapter for any other model name', () => {
    expect(factory.forModel('AccessToken')).toBeInstanceOf(OidcModelAdapter);
    expect(factory.forModel('Session')).toBeInstanceOf(OidcModelAdapter);
  });

  it('preserves "this" binding when destructured, matching oidc-provider usage', () => {
    const { forModel } = factory;

    expect(forModel('Client')).toBeInstanceOf(OidcClientAdapter);
  });

  it('resolves a selected tenant only for its live account session', async () => {
    mockFindOne
      .mockResolvedValueOnce({
        accountId: 'account-1',
        payload: { tenantId: 'tenant-1' },
        expiresAt: new Date(Date.now() + 60_000),
      })
      .mockResolvedValueOnce({
        expiresAt: new Date(Date.now() + 60_000),
      });

    await expect(
      factory.findPlatformTenant('session-1', 'account-1'),
    ).resolves.toBe('tenant-1');
    expect(mockFindOne).toHaveBeenLastCalledWith({
      where: { modelName: 'Session', uid: 'session-1', accountId: 'account-1' },
    });
  });

  it.each([
    ['another account', 'account-2', { expiresAt: null }],
    ['a deleted session', 'account-1', null],
    ['an expired session', 'account-1', { expiresAt: new Date(0) }],
  ])(
    'rejects a selected tenant with %s',
    async (_label, accountId, session) => {
      mockFindOne
        .mockResolvedValueOnce({
          accountId,
          payload: { tenantId: 'tenant-1' },
        })
        .mockResolvedValueOnce(session);

      await expect(
        factory.findPlatformTenant('session-1', 'account-1'),
      ).rejects.toMatchObject({
        error: 'invalid_grant',
        error_detail: 'Invalid platform tenant session',
      });
    },
  );

  it('rejects a grant if its selected tenant no longer matches the session', async () => {
    mockFindOne
      .mockResolvedValueOnce({
        accountId: 'account-1',
        payload: { sessionUid: 'session-1', tenantId: 'tenant-1' },
      })
      .mockResolvedValueOnce({
        accountId: 'account-1',
        payload: { tenantId: 'tenant-2' },
      })
      .mockResolvedValueOnce({ expiresAt: null });

    await expect(
      factory.findPlatformTenant('session-1', 'account-1', 'grant-1'),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
  });

  it('rejects an expired grant even if its binding was already purged', async () => {
    mockFindOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ expiresAt: new Date(0) });

    await expect(
      factory.findPlatformTenant('session-1', 'account-1', 'grant-1'),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
  });
});
