import { OidcConfigService } from '@app/oidc/config';
import { Test } from '@nestjs/testing';

import { TractionConnector } from './traction-connector.service';
import { TractionTokenManager } from './traction-token-manager.service';
import { TractionWebhookRegistrar } from './traction-webhook-registrar.service';

jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { lookup } = require('node:dns/promises') as {
  lookup: jest.Mock;
};

describe('TractionConnectorManager health check', () => {
  let manager: TractionConnector;
  let originalFetch: typeof global.fetch | undefined;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        TractionConnector,
        {
          provide: TractionWebhookRegistrar,
          useValue: {
            ensureWebhookRegistered: jest.fn(),
            isWebhookRegistered: jest.fn(),
          },
        },
        { provide: TractionTokenManager, useValue: { evict: jest.fn() } },
        { provide: OidcConfigService, useValue: { getConfig: jest.fn() } },
      ],
    }).compile();
    manager = module.get(TractionConnector);
    originalFetch = global.fetch;
    global.fetch = jest.fn();
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  });

  afterEach(() => {
    global.fetch = originalFetch as typeof global.fetch;
    jest.restoreAllMocks();
  });

  it('rejects an endpoint that resolves to a private address before fetching', async () => {
    lookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);

    await expect(
      manager.check('https://internal.example.com', {
        apiKey: 'key-1',
        tractionTenantId: 'tenant-abc',
      }),
    ).rejects.toThrow(
      'Connector endpoint resolves to a private, loopback, or reserved network address.',
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  const tokenFor = (claims: Record<string, unknown>): string => {
    const encode = (value: unknown): string =>
      Buffer.from(JSON.stringify(value)).toString('base64url');

    return `${encode({ alg: 'none' })}.${encode(claims)}.sig`;
  };

  const checkWithToken = async (token: unknown) => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ token }),
    });

    return manager.check('https://traction.example.com', {
      apiKey: 'key-1',
      tractionTenantId: 'tenant-abc',
    });
  };

  it('reads the wallet_id claim from the issued token', async () => {
    const walletId = '3f2a9c1e-7b4d-4e08-9a15-c2d4e6f80b13';

    const result = await checkWithToken(tokenFor({ wallet_id: walletId }));

    expect(result).toMatchObject({ status: 'healthy', agentLogId: walletId });
  });

  it.each([
    ['is absent', { sub: 'x' }],
    ['is not a canonical UUID', { wallet_id: 'A|b/c' }],
    ['is not a string', { wallet_id: 42 }],
  ])('returns no identifier when wallet_id %s', async (_name, claims) => {
    const result = await checkWithToken(tokenFor(claims));

    expect(result.status).toBe('healthy');
    expect(result).not.toHaveProperty('agentLogId');
  });

  it.each([
    ['absent', undefined],
    ['not a string', 42],
  ])(
    'returns no identifier when the token field is %s',
    async (_name, token) => {
      const result = await checkWithToken(token);

      expect(result.status).toBe('healthy');
      expect(result).not.toHaveProperty('agentLogId');
    },
  );

  it('returns no identifier when the token is not a JWT', async () => {
    const result = await checkWithToken('not-a-jwt');

    expect(result.status).toBe('healthy');
    expect(result).not.toHaveProperty('agentLogId');
  });

  it('requests a tenant token when tractionTenantId is provided', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, status: 200 });

    const result = await manager.check('https://traction.example.com', {
      apiKey: 'key-1',
      tractionTenantId: 'tenant-abc',
    });

    expect(global.fetch).toHaveBeenCalledWith(
      'https://traction.example.com/multitenancy/tenant/tenant-abc/token',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: 'key-1' }),
        redirect: 'manual',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(result.status).toBe('healthy');
  });

  it('reports unhealthy on a non-ok response', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 401 });

    const result = await manager.check('https://traction.example.com', {
      apiKey: 'bad-key',
      tractionTenantId: 'tenant-abc',
    });

    expect(result).toMatchObject({
      status: 'unhealthy',
      message: expect.stringContaining('401'),
    });
  });

  it('reports unhealthy on a network error', async () => {
    (global.fetch as jest.Mock).mockRejectedValue(new Error('ECONNREFUSED'));

    const result = await manager.check('https://traction.example.com', {
      apiKey: 'key-1',
      tractionTenantId: 'tenant-abc',
    });

    expect(result).toMatchObject({
      status: 'unhealthy',
      message: 'ECONNREFUSED',
    });
  });

  it('reports unhealthy without fetching when tractionTenantId is missing', async () => {
    const result = await manager.check('https://traction.example.com', {
      apiKey: 'key-1',
    });

    expect(result).toMatchObject({
      status: 'unhealthy',
      message: 'Traction connectors require traction_tenant_id.',
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
