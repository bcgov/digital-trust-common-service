import { createHash, randomBytes, randomUUID } from 'crypto';
import { mkdtempSync, rmSync } from 'fs';
import { createServer } from 'http';
import { tmpdir } from 'os';
import { join } from 'path';

import { ASSIGNABLE_OAUTH_CLIENT_SCOPES } from '@app/auth';
import { AppDataSource } from '@app/database/data-source';
import { buildSslConfig } from '@app/database/ssl.util';
import { DEFAULT_JWT_AUDIENCE, OidcMountService } from '@app/oidc';
import { PgBossService } from '@app/pg-boss';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { hash, argon2i } from 'argon2';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';

import {
  buildBasicAuthHeader,
  verifyTokenAgainstJwks,
} from '../../test/support/oidc-test-helpers';
import { configureApp } from '../app.config';
import { AppModule } from '../app.module';
import { API_BASE_PATH } from '../common/constants/api-version.constants';
import { EncryptionService } from '../common/crypto/encryption.service';
import { LogAccessService } from '../log-access/log-access.service';
import { UpstreamOidcService } from '../upstream-oidc/oidc-upstream.service';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();

    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();

      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Unable to resolve free port')));
        return;
      }

      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve(port);
      });
    });
  });
}

type MockUpstreamInteraction = {
  id: string;
  state: string;
  nonce: string;
  interactionUid: string;
  codeVerifier: string;
  tenantId: string;
  tenantUserId: string | null;
  createdAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
};

/**
 * End-to-end exercise of authorization_code grant with real oidc-provider and
 * Postgres persistence, while mocking upstream federation interactions so no
 * real Keycloak/HTTPS endpoint is required.
 */
describe('OIDC authorization_code grant (integration)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let keysDir: string;
  let listenPort: number;
  let issuer: string;
  let tenantId: string;
  let secondTenantId: string;
  let clientId: string;
  let publicClientId: string;
  let federatedExternalUserId: string;

  /**
   * Tenants holding invitation fixtures, torn down after the suite. Unlike the
   * other fixtures, whose rows are pinned to a per-run external user id and so
   * are inert on the next run, an unclaimed invitation is matched by email —
   * the next run's login would sweep it up and gain a membership nobody in
   * that run created.
   */
  const invitedFixtureTenantIds: string[] = [];

  const clientSecret = 'authorization-code-secret-value';
  const redirectUri = 'https://oidc.localhost/callback';
  const postLogoutRedirectUri = 'https://oidc.localhost/login';
  const logAudience = 'https://logs.integration.example.test';
  const previousAdditionalAudiences = process.env.JWT_ADDITIONAL_AUDIENCES;
  const previousLogGatewayAudience = process.env.LOG_GATEWAY_AUDIENCE;

  const mockBoss = {
    start: jest.fn().mockResolvedValue(undefined),
    stop: jest.fn().mockResolvedValue(undefined),
    send: jest.fn().mockResolvedValue(undefined),
    createQueue: jest.fn().mockResolvedValue(undefined),
    schedule: jest.fn().mockResolvedValue(undefined),
    work: jest.fn().mockResolvedValue('worker-1'),
  };

  const interactionsByState = new Map<string, MockUpstreamInteraction>();
  const interactionsByUid = new Map<string, MockUpstreamInteraction>();

  const mockUpstreamOidcService = {
    getInteractionByUid: jest.fn((uid: string) => {
      return Promise.resolve(interactionsByUid.get(uid) ?? null);
    }),

    initiateUpstreamLogin: jest.fn(
      (interactionUid: string, interactionTenantId: string) => {
        const state = `mock-state-${randomUUID()}`;

        const interaction: MockUpstreamInteraction = {
          id: randomUUID(),
          state,
          nonce: 'mock-nonce',
          interactionUid,
          codeVerifier: 'mock-code-verifier',
          tenantId: interactionTenantId,
          tenantUserId: null,
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 15 * 60 * 1000),
          consumedAt: null,
        };

        interactionsByState.set(state, interaction);
        interactionsByUid.set(interactionUid, interaction);

        return Promise.resolve({
          state,
          authorizationUrl: new URL(
            `https://mock-keycloak.example/auth?state=${state}`,
          ),
        });
      },
    ),

    handleUpstreamCallback: jest.fn((state: string, code: string) => {
      if (code === 'invalid-code') {
        throw new Error('invalid_grant');
      }

      const interaction = interactionsByState.get(state);

      if (!interaction) {
        throw new Error(`Interaction not found for state: ${state}`);
      }

      const upstreamSubject = federatedExternalUserId;
      const upstreamIdToken = `mock-upstream-id-token-${randomUUID()}`;

      return Promise.resolve({
        claims: {
          sub: upstreamSubject,
          email: 'federated.user@example.com',
          name: 'Federated User',
        },
        interaction,
        upstreamSession: {
          upstreamSubject,
          upstreamIdToken,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
    }),

    setTenantUserIdForInteraction: jest.fn(
      (state: string, tenantUserId: string) => {
        const interaction = interactionsByState.get(state);

        if (!interaction) {
          throw new Error(`Interaction not found for state: ${state}`);
        }

        interaction.tenantUserId = tenantUserId;

        return Promise.resolve(interaction);
      },
    ),

    stagePendingUpstreamSession: jest.fn(
      (data: {
        tenantUserId: string;
        upstreamSubject: string;
        upstreamIdToken: string;
        expiresAt: Date | null;
      }) => {
        return Promise.resolve({
          id: randomUUID(),
          ...data,
        });
      },
    ),

    logoutUpstreamSessionForOidcSession: jest.fn((_oidcSessionId: string) => {
      return Promise.resolve(undefined);
    }),

    deleteExpiredPendingSessionBatch: jest.fn((_limit: number) => {
      return Promise.resolve(0);
    }),

    finalizeUpstreamSessionForOidcSession: jest.fn(
      (input: {
        oidcModelId: string;
        oidcSessionUid: string;
        tenantUserId: string;
      }) => {
        return Promise.resolve({
          id: randomUUID(),
          oidcModelId: input.oidcModelId,
          oidcSessionUid: input.oidcSessionUid,
          tenantUserId: input.tenantUserId,
          upstreamSubject: 'external-test-user',
          upstreamIdToken: `mock-upstream-id-token-${randomUUID()}`,
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        });
      },
    ),

    consumeInteraction: jest.fn((state: string) => {
      const interaction = interactionsByState.get(state);

      if (!interaction) {
        throw new Error(`Interaction not found for state: ${state}`);
      }

      interaction.consumedAt = new Date();

      return Promise.resolve(interaction);
    }),
  };

  const generatePkceVerifier = (): string => {
    return randomBytes(32).toString('base64url');
  };

  const toS256CodeChallenge = (verifier: string): string => {
    return createHash('sha256').update(verifier).digest('base64url');
  };

  /**
   * Follows the authorization flow from /oidc/auth through the upstream
   * callback until the authorization code is redirected back to the client.
   *
   * We intentionally do not use supertest's redirect-following support here
   * because the interaction/upstream flow crosses hosts and the upstream
   * federation endpoint is mocked.
   */
  const completeAuthorizationCodeFlow = async (
    state: string,
    options: { clientId?: string; scope?: string; prompt?: string } = {},
  ) => {
    const flowClientId = options.clientId ?? clientId;
    const scope = options.scope ?? 'openid offline_access credentials:verify';
    const codeVerifier = generatePkceVerifier();
    const codeChallenge = toS256CodeChallenge(codeVerifier);
    const issuerBase = new URL(issuer);
    const browser = request.agent(app.getHttpServer());

    const authorizeResponse = await browser
      .get('/oidc/auth')
      .query({
        client_id: flowClientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope,
        prompt: options.prompt,
        state,
        nonce: `nonce-${randomUUID()}`,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      })
      .expect((res) => {
        expect([302, 303]).toContain(res.status);
      });

    expect(authorizeResponse.headers.location).toEqual(expect.any(String));

    const interactionUrl = new URL(
      authorizeResponse.headers.location,
      issuerBase,
    );

    /*
     * The interaction endpoint starts the upstream federation flow.
     */
    const interactionResponse = await browser
      .get(`${interactionUrl.pathname}${interactionUrl.search}`)
      .expect((res) => {
        expect([302, 303]).toContain(res.status);
      });

    expect(interactionResponse.headers.location).toEqual(expect.any(String));

    const upstreamRedirectUrl = new URL(interactionResponse.headers.location);

    const upstreamState = upstreamRedirectUrl.searchParams.get('state');

    expect(upstreamState).toEqual(expect.any(String));

    /*
     * Simulate the upstream IdP redirecting back to our federation callback.
     */
    const callbackResponse = await browser
      .get('/oidc/callback')
      .set('host', 'localhost:3000')
      .query({
        code: `mock-auth-code-${randomUUID()}`,
        state: upstreamState,
      })
      .expect((res) => {
        expect([302, 303]).toContain(res.status);
      });

    expect(callbackResponse.headers.location).toEqual(expect.any(String));

    /*
     * The callback should redirect back into oidc-provider. Follow the
     * returned Location headers until the authorization code is delivered
     * to the RP.
     *
     * A 404 is allowed only after we have already observed the RP redirect.
     * A 404 before that point means the authorization flow failed.
     */
    let nextLocation = callbackResponse.headers.location;
    let clientRedirect: URL | undefined;

    for (let hop = 0; hop < 10; hop++) {
      const resolvedLocation = new URL(nextLocation, issuerBase);

      if (resolvedLocation.href.startsWith(redirectUri)) {
        clientRedirect = resolvedLocation;
        break;
      }

      /*
       * oidc-provider interaction URLs are normally relative to the issuer.
       * Strip the external origin so Supertest sends the request to our
       * Nest application.
       */
      const path = `${resolvedLocation.pathname}${resolvedLocation.search}`;

      const hopResponse = await browser.get(path);

      if ([302, 303].includes(hopResponse.status)) {
        expect(hopResponse.headers.location).toEqual(expect.any(String));
        nextLocation = hopResponse.headers.location;
        continue;
      }

      /*
       * Once the interaction has been consumed, some oidc-provider versions
       * can return 404 for a stale interaction URL. That is not itself the
       * success condition; the actual success condition is the RP redirect
       * containing the authorization code.
       */
      if (hopResponse.status === 404) {
        break;
      }

      throw new Error(
        `Unexpected authorization flow response: ${hopResponse.status} ${path}`,
      );
    }

    expect(clientRedirect).toBeDefined();

    const authorizationCode = clientRedirect?.searchParams.get('code');

    expect(authorizationCode).toEqual(expect.any(String));
    expect(clientRedirect?.searchParams.get('state')).toBe(state);

    return {
      code: authorizationCode as string,
      codeVerifier,
      browser,
    };
  };

  /**
   * Token exchange with no Authorization header — the shape a public client
   * has to use, since it holds no credential to present. Returns the raw
   * response so a caller can assert on a rejection as well as a success.
   */
  const exchangeCodeWithoutClientAuth = (
    exchangeClientId: string,
    code: string,
    codeVerifier: string,
  ) => {
    // Returns the supertest request rather than awaiting it, so a caller can
    // chain `.expect(200)` or assert on a rejection.
    return request(app.getHttpServer()).post('/oidc/token').type('form').send({
      grant_type: 'authorization_code',
      client_id: exchangeClientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
  };

  /**
   * Signs the SPA's public client in and returns its token response. The
   * scope and `prompt` are the load-bearing part: `offline_access` is what
   * makes the provider issue a refresh token, `tenant` is what releases
   * tenant_id/tenant_role, and without `prompt=consent` the provider silently
   * drops `offline_access` (check_scope.js) and issues no refresh token.
   */
  const startPublicClientSession = async (options: { scope?: string } = {}) => {
    const { code, codeVerifier } = await completeAuthorizationCodeFlow(
      `rp-state-${randomUUID()}`,
      {
        clientId: publicClientId,
        scope:
          options.scope ?? 'openid offline_access tenant credentials:verify',
        prompt: 'consent',
      },
    );

    const response = await exchangeCodeWithoutClientAuth(
      publicClientId,
      code,
      codeVerifier,
    ).expect(200);

    return response.body as Record<string, unknown>;
  };

  // What the SPA itself requests: any API scope on such a token came from
  // the role.
  const IDENTITY_SCOPES = 'openid offline_access tenant';

  // Changes the federated identity's role, in the client's tenant by default.
  // Every issuance reads the row live; callers restore it in a finally block.
  const setFederatedUserRole = async (
    role: string,
    membershipTenantId: string = tenantId,
  ) => {
    await dataSource.query(
      `UPDATE tenant_user SET role = $1::tenant_user_role
        WHERE tenant_id = $2 AND external_user_id = $3`,
      [role, membershipTenantId, federatedExternalUserId],
    );
  };

  const scopesOf = (claims: { scope?: unknown }): string[] =>
    typeof claims.scope === 'string'
      ? claims.scope.split(/\s+/).filter(Boolean)
      : [];

  const refreshWithoutClientAuth = (
    refreshClientId: string,
    refreshToken: string,
  ) =>
    request(app.getHttpServer()).post('/oidc/token').type('form').send({
      grant_type: 'refresh_token',
      client_id: refreshClientId,
      refresh_token: refreshToken,
    });

  beforeAll(async () => {
    keysDir = mkdtempSync(join(tmpdir(), 'oidc-auth-code-it-'));
    listenPort = await getFreePort();

    process.env.OIDC_KEYS_PATH = join(keysDir, 'oidc-keys.json');
    process.env.APP_PUBLIC_URL = `http://127.0.0.1:${listenPort}`;
    issuer = `${process.env.APP_PUBLIC_URL}/oidc`;
    process.env.JWT_JWKS_URI = `http://127.0.0.1:${listenPort}/oidc/jwks`;
    process.env.OIDC_COOKIE_KEYS = 'authorization-code-cookie-key';
    process.env.OIDC_GRANT_TYPES =
      'client_credentials,authorization_code,refresh_token';
    process.env.JWT_ADDITIONAL_AUDIENCES = logAudience;
    process.env.LOG_GATEWAY_AUDIENCE = logAudience;

    dataSource = new DataSource({
      ...AppDataSource.options,
      entities: [],
      ssl: buildSslConfig(
        process.env.DB_SSL,
        process.env.DB_SSL_REJECT_UNAUTHORIZED,
        process.env.DB_SSL_CA,
      ),
    } as DataSource['options']);

    await dataSource.initialize();
    await dataSource.runMigrations();

    const tenants = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO tenant (name, slug, status)
       VALUES ($1, $2, 'active')
       RETURNING id`,
      ['OIDC Auth Code Tenant', `oidc-auth-code-it-${Date.now()}`],
    );

    tenantId = tenants[0].id;

    federatedExternalUserId = `external-test-user-${randomUUID()}`;
    const externalUserId = federatedExternalUserId;

    await dataSource.query(
      `INSERT INTO tenant_user (
        tenant_id,
        external_user_id,
        email,
        display_name,
        role,
        status,
        created_at,
        updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [
        tenantId,
        externalUserId,
        'federated.user@example.com',
        'Federated User',
        'member',
        'active',
        '2026-01-01T00:00:00.000Z',
      ],
    );

    const secondTenants = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO tenant (name, slug, status)
       VALUES ($1, $2, 'active')
       RETURNING id`,
      ['OIDC Second Tenant', `oidc-auth-code-it-2-${Date.now()}`],
    );
    secondTenantId = secondTenants[0].id;

    await dataSource.query(
      `INSERT INTO tenant_user (
        tenant_id,
        external_user_id,
        email,
        display_name,
        role,
        status,
        created_at,
        updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
      [
        secondTenantId,
        externalUserId,
        'federated.user@example.com',
        'Federated User',
        'admin',
        'active',
        '2026-01-02T00:00:00.000Z',
      ],
    );

    clientId = `oidc-auth-code-client-${randomUUID()}`;

    const clientSecretHash = await hash(clientSecret, {
      type: argon2i,
    });

    await dataSource.query(
      `INSERT INTO oauth_client (
         tenant_id,
         client_id,
         client_secret_hash,
         name,
         scopes,
         redirect_uris,
         grant_types
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        tenantId,
        clientId,
        clientSecretHash,
        'OIDC Authorization Code Integration Client',
        ['openid', 'offline_access', 'credentials:verify'],
        [redirectUri],
        ['authorization_code', 'refresh_token'],
      ],
    );

    /*
     * A browser SPA: no secret at all, authenticating with PKCE alone. Seeded
     * next to the confidential client so one flow can be run through both and
     * the differences are the client's, not the fixture's.
     */
    publicClientId = `oidc-auth-code-public-client-${randomUUID()}`;

    await dataSource.query(
      `INSERT INTO oauth_client (
         tenant_id,
         client_id,
         client_secret_hash,
         is_public,
         name,
         scopes,
         redirect_uris,
         post_logout_redirect_uris,
         grant_types
       ) VALUES ($1, $2, NULL, TRUE, $3, $4, $5, $6, $7)`,
      [
        tenantId,
        publicClientId,
        'OIDC Authorization Code Public Integration Client',
        ['openid', 'offline_access', 'tenant', 'credentials:verify'],
        [redirectUri],
        [postLogoutRedirectUri],
        ['authorization_code', 'refresh_token'],
      ],
    );

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PgBossService)
      .useValue({
        boss: mockBoss,
        initializeBoss: jest.fn().mockResolvedValue(mockBoss),
        stop: jest.fn().mockResolvedValue(undefined),
        isRunning: jest.fn().mockReturnValue(true),
      })
      .overrideProvider(UpstreamOidcService)
      .useValue(mockUpstreamOidcService)
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    OidcMountService.mount(app);

    await app.init();
    await app.listen(listenPort, '127.0.0.1');
  }, 30000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }

    if (dataSource?.isInitialized && invitedFixtureTenantIds.length > 0) {
      // tenant_user cascades on the tenant FK.
      await dataSource.query(`DELETE FROM tenant WHERE id = ANY($1::uuid[])`, [
        invitedFixtureTenantIds,
      ]);
    }

    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }

    delete process.env.OIDC_GRANT_TYPES;
    delete process.env.OIDC_KEYS_PATH;
    delete process.env.APP_PUBLIC_URL;
    delete process.env.JWT_JWKS_URI;
    delete process.env.OIDC_COOKIE_KEYS;
    if (previousAdditionalAudiences === undefined) {
      delete process.env.JWT_ADDITIONAL_AUDIENCES;
    } else {
      process.env.JWT_ADDITIONAL_AUDIENCES = previousAdditionalAudiences;
    }
    if (previousLogGatewayAudience === undefined) {
      delete process.env.LOG_GATEWAY_AUDIENCE;
    } else {
      process.env.LOG_GATEWAY_AUDIENCE = previousLogGatewayAudience;
    }

    rmSync(keysDir, {
      recursive: true,
      force: true,
    });
  });

  afterEach(() => {
    interactionsByState.clear();
    interactionsByUid.clear();

    jest.clearAllMocks();
  });

  it('completes authorization_code flow and filters requested API scopes through the tenant-user role', async () => {
    const { code: authorizationCode, codeVerifier } =
      await completeAuthorizationCodeFlow(`rp-state-${randomUUID()}`);

    const tokenResponse = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('Authorization', buildBasicAuthHeader(clientId, clientSecret))
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      })
      .expect(200);

    const tokenBody = tokenResponse.body as Record<string, unknown>;

    expect(tokenBody.access_token).toEqual(expect.any(String));
    expect(tokenBody.token_type).toBe('Bearer');
    expect(tokenBody.expires_in).toBe(5 * 60);

    // The access token must be a resource-server JWT for the API audience, not
    // an opaque userinfo token: JwtValidationService verifies it with jose, so
    // an opaque string 401s every guarded route. Verified against /oidc/jwks
    // rather than introspected — the provider refuses to introspect structured
    // tokens at all (reject_structured_tokens.js), which is precisely why an
    // introspection-based assertion here could not tell the two apart.
    const accessTokenClaims = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      tokenBody.access_token as string,
    );

    expect(accessTokenClaims.aud).toBe(DEFAULT_JWT_AUDIENCE);
    expect(accessTokenClaims.client_id).toBe(clientId);
    expect(accessTokenClaims.tenant_id).toBe(tenantId);
    expect(accessTokenClaims.tenant_role).toBe('member');

    expect(scopesOf(accessTokenClaims)).toContain('credentials:verify');
  });

  /**
   * The SPA's path, which nothing else here covers: a client with no secret,
   * authenticating with PKCE and a bare `client_id` in the token body. Worth
   * exercising against the real provider rather than a mocked one because the
   * three things that can break it are all provider-side — whether the client
   * metadata we emit for `token_endpoint_auth_method: 'none'` is accepted at
   * all, whether the token endpoint takes an unauthenticated client, and
   * whether the resulting grant resolves to an API-audience JWT rather than an
   * opaque userinfo token.
   */
  it('issues an API-audience JWT to a public client authenticating with PKCE alone', async () => {
    const tokenBody = await startPublicClientSession();

    const claims = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      tokenBody.access_token as string,
    );

    expect(claims.aud).toBe(DEFAULT_JWT_AUDIENCE);
    expect(claims.client_id).toBe(publicClientId);
    expect(claims.tenant_id).toBe(tenantId);
    expect(claims.tenant_role).toBe('member');

    // offline_access is what makes the provider issue a refresh token at all.
    expect(tokenBody.refresh_token).toEqual(expect.any(String));

    // The id_token must carry the identity claims the SPA renders from. They
    // are withheld whenever the access token has no `aud`, so this assertion
    // is the id_token half of the same provider behaviour.
    const idTokenClaims = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      tokenBody.id_token as string,
    );

    expect(idTokenClaims.tenant_id).toBe(tenantId);
    expect(idTokenClaims.tenant_role).toBe('member');
  });

  it('keeps issuing API-audience JWTs to a public client across a refresh', async () => {
    const tokenBody = await startPublicClientSession();

    const refreshResponse = await refreshWithoutClientAuth(
      publicClientId,
      tokenBody.refresh_token as string,
    ).expect(200);

    const refreshed = refreshResponse.body as Record<string, unknown>;

    // The refresh grant resolves the resource independently of the code
    // exchange, so a fix that only covers login regresses here five minutes
    // into a session.
    const claims = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      refreshed.access_token as string,
    );

    expect(claims.aud).toBe(DEFAULT_JWT_AUDIENCE);
    expect(claims.tenant_id).toBe(tenantId);

    // Rotation: the replacement must not be the token that was just spent.
    expect(refreshed.refresh_token).toEqual(expect.any(String));
    expect(refreshed.refresh_token).not.toBe(tokenBody.refresh_token);
  });

  it('rejects a confidential client that presents no credential', async () => {
    const { code, codeVerifier } = await completeAuthorizationCodeFlow(
      `rp-state-${randomUUID()}`,
    );

    // The mirror image of the public-client case: the same unauthenticated
    // request shape must not be a way around client authentication for a
    // client that has a secret.
    const response = await exchangeCodeWithoutClientAuth(
      clientId,
      code,
      codeVerifier,
    );

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect((response.body as { error?: string }).error).toBe('invalid_client');
  });

  it('resolves role scopes through the tenant override, not the global default', async () => {
    // member's platform default includes credentials:verify, which is what the
    // first test relies on. Overriding the role for this tenant alone must
    // take that away, proving overrides reach the grant and therefore the
    // token — so a tenant settings screen actually enforces something.
    await dataSource.query(
      `INSERT INTO tenant_role_scope (tenant_id, role, scopes)
       VALUES ($1, 'member'::tenant_user_role, $2::text[])
       ON CONFLICT (tenant_id, role) DO UPDATE SET scopes = EXCLUDED.scopes`,
      [tenantId, ['credentials:offer']],
    );

    try {
      await expect(
        completeAuthorizationCodeFlow(`rp-state-${randomUUID()}`),
        // 403 at the interaction endpoint is the scope-denial path. The first
        // test in this suite runs the identical flow to completion, so the
        // override is the only difference.
      ).rejects.toThrow(/403 \/oidc\/interaction/);
    } finally {
      await dataSource.query(
        `DELETE FROM tenant_role_scope WHERE tenant_id = $1`,
        [tenantId],
      );
    }
  });

  // The SPA requests identity scopes only, so any API scope came from the
  // role; the token response's own `scope` still reports what was requested.
  it("stamps an owner's role scopes on a token that requested identity scopes only", async () => {
    await setFederatedUserRole('owner');

    try {
      const tokenBody = await startPublicClientSession({
        scope: IDENTITY_SCOPES,
      });

      const claims = await verifyTokenAgainstJwks(
        app.getHttpServer(),
        tokenBody.access_token as string,
      );

      expect(claims.tenant_role).toBe('owner');
      expect(scopesOf(claims)).toEqual(
        expect.arrayContaining(['openid', 'offline_access', 'tenants:admin']),
      );
      expect(scopesOf(tokenBody)).not.toContain('tenants:admin');
      expect(tokenBody.refresh_token).toEqual(expect.any(String));
    } finally {
      await setFederatedUserRole('member');
    }
  });

  // The role with no scopes must still be able to sign in: the derivation
  // adds nothing rather than failing, and the identity scopes stay.
  it('stamps no API scopes for a readonly user', async () => {
    await setFederatedUserRole('readonly');

    try {
      const tokenBody = await startPublicClientSession({
        scope: IDENTITY_SCOPES,
      });

      const claims = await verifyTokenAgainstJwks(
        app.getHttpServer(),
        tokenBody.access_token as string,
      );
      const scopes = scopesOf(claims);

      expect(claims.tenant_role).toBe('readonly');
      expect(scopes).toContain('openid');
      expect(
        scopes.filter((scope) =>
          (ASSIGNABLE_OAUTH_CLIENT_SCOPES as readonly string[]).includes(scope),
        ),
      ).toEqual([]);
    } finally {
      await setFederatedUserRole('member');
    }
  });

  // A refresh re-derives from the row as it is now; the rotated refresh token
  // is spent once more to show the chain is intact.
  it('adds the scopes of a new role on refresh after a promotion', async () => {
    try {
      const tokenBody = await startPublicClientSession({
        scope: IDENTITY_SCOPES,
      });
      const loginScopes = scopesOf(
        await verifyTokenAgainstJwks(
          app.getHttpServer(),
          tokenBody.access_token as string,
        ),
      );

      expect(loginScopes).toEqual(
        expect.arrayContaining(['credentials:offer', 'credentials:verify']),
      );
      expect(loginScopes).not.toContain('tenants:admin');

      await setFederatedUserRole('owner');

      const refreshResponse = await refreshWithoutClientAuth(
        publicClientId,
        tokenBody.refresh_token as string,
      ).expect(200);
      const refreshed = refreshResponse.body as Record<string, unknown>;
      const refreshedClaims = await verifyTokenAgainstJwks(
        app.getHttpServer(),
        refreshed.access_token as string,
      );

      expect(refreshedClaims.tenant_role).toBe('owner');
      expect(scopesOf(refreshedClaims)).toContain('tenants:admin');

      await refreshWithoutClientAuth(
        publicClientId,
        refreshed.refresh_token as string,
      ).expect(200);
    } finally {
      await setFederatedUserRole('member');
    }
  });

  it('resolves role scopes through the tenant override at issuance', async () => {
    await dataSource.query(
      `INSERT INTO tenant_role_scope (tenant_id, role, scopes)
       VALUES ($1, 'member'::tenant_user_role, $2::text[])
       ON CONFLICT (tenant_id, role) DO UPDATE SET scopes = EXCLUDED.scopes`,
      [tenantId, ['credentials:offer']],
    );

    try {
      const tokenBody = await startPublicClientSession({
        scope: IDENTITY_SCOPES,
      });
      const scopes = scopesOf(
        await verifyTokenAgainstJwks(
          app.getHttpServer(),
          tokenBody.access_token as string,
        ),
      );

      expect(scopes).toContain('credentials:offer');
      expect(scopes).not.toContain('credentials:verify');
    } finally {
      await dataSource.query(
        `DELETE FROM tenant_role_scope WHERE tenant_id = $1`,
        [tenantId],
      );
    }
  });

  // The Grant still carries `credentials:verify` from a login that asked for
  // it, and a refresh copies it onto the new token before the hook runs.
  it('drops a granted API scope on refresh after a demotion', async () => {
    try {
      const tokenBody = await startPublicClientSession();
      const loginScopes = scopesOf(
        await verifyTokenAgainstJwks(
          app.getHttpServer(),
          tokenBody.access_token as string,
        ),
      );

      expect(loginScopes).toContain('credentials:verify');

      await setFederatedUserRole('readonly');

      const refreshResponse = await refreshWithoutClientAuth(
        publicClientId,
        tokenBody.refresh_token as string,
      ).expect(200);
      const refreshedClaims = await verifyTokenAgainstJwks(
        app.getHttpServer(),
        (refreshResponse.body as Record<string, unknown>)
          .access_token as string,
      );

      expect(refreshedClaims.tenant_role).toBe('readonly');
      expect(
        scopesOf(refreshedClaims).filter((scope) =>
          (ASSIGNABLE_OAUTH_CLIENT_SCOPES as readonly string[]).includes(scope),
        ),
      ).toEqual([]);
    } finally {
      await setFederatedUserRole('member');
    }
  });

  // A tenant switch mints a Grant holding the role's scopes outright, so a
  // demotion there must reach the next refresh, not the refresh token's expiry.
  it('drops the scopes of a switched tenant on refresh after a demotion there', async () => {
    const { code: authorizationCode, codeVerifier } =
      await completeAuthorizationCodeFlow(`rp-state-${randomUUID()}`);

    const tokenResponse = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('Authorization', buildBasicAuthHeader(clientId, clientSecret))
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      })
      .expect(200);
    const loginToken = (tokenResponse.body as { access_token: string })
      .access_token;

    const switchResponse = await request(app.getHttpServer())
      .post(`${API_BASE_PATH}/auth/switch-tenant`)
      .set('Authorization', `Bearer ${loginToken}`)
      .send({ tenant_id: secondTenantId })
      .expect(200);
    const switched = switchResponse.body as {
      access_token: string;
      refresh_token: string;
    };
    const switchedClaims = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      switched.access_token,
      issuer,
    );

    expect(scopesOf(switchedClaims)).toContain('users:manage');

    try {
      await setFederatedUserRole('readonly', secondTenantId);

      const refreshResponse = await request(app.getHttpServer())
        .post('/oidc/token')
        .set('Authorization', buildBasicAuthHeader(clientId, clientSecret))
        .type('form')
        .send({
          grant_type: 'refresh_token',
          refresh_token: switched.refresh_token,
        })
        .expect(200);
      const refreshedClaims = await verifyTokenAgainstJwks(
        app.getHttpServer(),
        (refreshResponse.body as { access_token: string }).access_token,
        issuer,
      );

      expect(refreshedClaims.tenant_id).toBe(secondTenantId);
      expect(refreshedClaims.tenant_role).toBe('readonly');
      expect(
        scopesOf(refreshedClaims).filter((scope) =>
          (ASSIGNABLE_OAUTH_CLIENT_SCOPES as readonly string[]).includes(scope),
        ),
      ).toEqual([]);
    } finally {
      await setFederatedUserRole('admin', secondTenantId);
    }
  });

  it('rejects token exchange with invalid client secret', async () => {
    const { code: authorizationCode, codeVerifier } =
      await completeAuthorizationCodeFlow(`rp-state-${randomUUID()}`);

    await request(app.getHttpServer())
      .post('/oidc/token')
      .set('Authorization', buildBasicAuthHeader(clientId, 'wrong-secret'))
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      })
      .expect(401);
  });

  it('returns 400 when upstream callback fails', async () => {
    const codeVerifier = generatePkceVerifier();
    const codeChallenge = toS256CodeChallenge(codeVerifier);
    const issuerBase = new URL(issuer);
    const browser = request.agent(app.getHttpServer());

    const authorizeResponse = await browser
      .get('/oidc/auth')
      .query({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid offline_access credentials:verify',
        state: `rp-state-${randomUUID()}`,
        nonce: `nonce-${randomUUID()}`,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      })
      .expect((res) => {
        expect([302, 303]).toContain(res.status);
      });

    expect(authorizeResponse.headers.location).toEqual(expect.any(String));

    const interactionUrl = new URL(
      authorizeResponse.headers.location,
      issuerBase,
    );

    const interactionResponse = await browser
      .get(`${interactionUrl.pathname}${interactionUrl.search}`)
      .expect((res) => {
        expect([302, 303]).toContain(res.status);
      });

    expect(interactionResponse.headers.location).toEqual(expect.any(String));

    const upstreamState = new URL(
      interactionResponse.headers.location,
    ).searchParams.get('state');

    expect(upstreamState).toEqual(expect.any(String));

    const response = await browser
      .get('/oidc/callback')
      .set('host', 'localhost:3000')
      .query({
        code: 'invalid-code',
        state: upstreamState,
      })
      .expect(400);

    expect(response.text).toContain('Error processing callback');
    expect(response.text).toContain('invalid_grant');
  });

  it('issues the first (oldest) membership tenant at login when the user belongs to two tenants', async () => {
    const { code: authorizationCode, codeVerifier } =
      await completeAuthorizationCodeFlow(`rp-state-${randomUUID()}`);

    const tokenResponse = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('Authorization', buildBasicAuthHeader(clientId, clientSecret))
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      })
      .expect(200);

    const tokenBody = tokenResponse.body as { access_token: string };
    const payload = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      tokenBody.access_token,
      issuer,
    );

    expect(payload.tenant_id).toBe(tenantId);
  });

  it('exchanges a user token for a new tenant-scoped token and revokes the previous grant', async () => {
    const { code: authorizationCode, codeVerifier } =
      await completeAuthorizationCodeFlow(`rp-state-${randomUUID()}`);

    const tokenResponse = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('Authorization', buildBasicAuthHeader(clientId, clientSecret))
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      })
      .expect(200);

    const tokenBody = tokenResponse.body as {
      access_token: string;
      refresh_token?: string;
    };

    const switchResponse = await request(app.getHttpServer())
      .post(`${API_BASE_PATH}/auth/switch-tenant`)
      .set('Authorization', `Bearer ${tokenBody.access_token}`)
      .send({ tenant_id: secondTenantId })
      .expect(200);

    const switched = switchResponse.body as {
      access_token: string;
      refresh_token: string;
      token_type: string;
      expires_in: number;
    };

    expect(switched.token_type).toBe('Bearer');
    expect(switched.refresh_token).toEqual(expect.any(String));
    expect(switched.expires_in).toBe(5 * 60);

    const newPayload = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      switched.access_token,
      issuer,
    );

    expect(newPayload.tenant_id).toBe(secondTenantId);
    expect(newPayload.roles).toEqual(['admin']);

    if (tokenBody.refresh_token) {
      await request(app.getHttpServer())
        .post('/oidc/token')
        .set('Authorization', buildBasicAuthHeader(clientId, clientSecret))
        .type('form')
        .send({
          grant_type: 'refresh_token',
          refresh_token: tokenBody.refresh_token,
        })
        .expect(400);
    }

    const memberships = await request(app.getHttpServer())
      .get(`${API_BASE_PATH}/auth/tenants`)
      .set('Authorization', `Bearer ${switched.access_token}`)
      .expect(200);

    const listed = memberships.body as Array<{ id: string; role: string }>;
    expect(listed.map((row) => row.id).sort()).toEqual(
      [tenantId, secondTenantId].sort(),
    );

    const refreshResponse = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('Authorization', buildBasicAuthHeader(clientId, clientSecret))
      .type('form')
      .send({
        grant_type: 'refresh_token',
        refresh_token: switched.refresh_token,
      })
      .expect(200);

    const refreshed = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      (refreshResponse.body as { access_token: string }).access_token,
      issuer,
    );
    expect(refreshed.tenant_id).toBe(secondTenantId);
  });

  it('switches a platform operator to an active tenant without a membership', async () => {
    const [{ id: otherTenant }] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO tenant (name, slug, status)
       VALUES ($1, $2, 'suspended') RETURNING id`,
      ['Platform switch tenant', `platform-switch-${randomUUID()}`],
    );
    await dataSource.query(
      `UPDATE tenant_user SET is_platform_operator = true
       WHERE tenant_id = $1 AND external_user_id = $2`,
      [tenantId, federatedExternalUserId],
    );
    const logClientId = `log-viewer-${randomUUID()}`;
    const firstWallets = [randomUUID(), randomUUID()];
    const secondWallet = randomUUID();
    const connectorIds: string[] = [];
    const encryption = app.get(EncryptionService);
    for (const [connectorTenant, wallets] of [
      [otherTenant, firstWallets],
      [secondTenantId, [secondWallet]],
    ] as const) {
      for (const wallet of wallets) {
        const encrypted = encryption.encrypt({ agentLogId: wallet });
        const [{ id }] = await dataSource.query<Array<{ id: string }>>(
          `INSERT INTO connector_credential (
             tenant_id, connector_type, credentials_encrypted, endpoint_url, key_version
           ) VALUES ($1, 'traction', $2, $3, $4) RETURNING id`,
          [
            connectorTenant,
            encrypted.ciphertext,
            'https://traction.example.test',
            encrypted.keyVersion,
          ],
        );
        connectorIds.push(id);
      }
    }
    await dataSource.query(
      `INSERT INTO oauth_client (
         tenant_id, client_id, client_secret_hash, is_public, name,
         scopes, redirect_uris, grant_types
       ) VALUES ($1, $2, NULL, TRUE, $3, $4, $5, $6)`,
      [
        otherTenant,
        logClientId,
        'Log Viewer',
        ['openid', 'tenant', 'offline_access'],
        [redirectUri],
        ['authorization_code', 'refresh_token'],
      ],
    );

    try {
      const { code, codeVerifier, browser } =
        await completeAuthorizationCodeFlow(`rp-state-${randomUUID()}`, {
          clientId: publicClientId,
          scope: IDENTITY_SCOPES,
          prompt: 'consent',
        });
      const loginResponse = await exchangeCodeWithoutClientAuth(
        publicClientId,
        code,
        codeVerifier,
      ).expect(200);
      const login = loginResponse.body as { access_token: string };
      const loginClaims = await verifyTokenAgainstJwks(
        app.getHttpServer(),
        login.access_token,
      );

      await request(app.getHttpServer())
        .post(`${API_BASE_PATH}/auth/switch-tenant`)
        .set('Authorization', `Bearer ${login.access_token}`)
        .send({ tenant_id: otherTenant })
        .expect(403);
      await dataSource.query(
        `UPDATE tenant SET status = 'active' WHERE id = $1`,
        [otherTenant],
      );
      expect(loginClaims.oidc_session_uid).toEqual(expect.any(String));
      expect(loginClaims.oidc_grant_id).toEqual(expect.any(String));
      const switched = await request(app.getHttpServer())
        .post(`${API_BASE_PATH}/auth/switch-tenant`)
        .set('Authorization', `Bearer ${login.access_token}`)
        .send({ tenant_id: otherTenant })
        .expect(200);
      const tokens = switched.body as {
        access_token: string;
        refresh_token: string;
      };
      const claims = await verifyTokenAgainstJwks(
        app.getHttpServer(),
        tokens.access_token,
      );

      expect(claims.sub).toBe(loginClaims.sub);
      expect(claims.tenant_id).toBe(otherTenant);
      expect(claims.roles).toContain('platform-admin');
      expect(scopesOf(claims)).toContain('logs:read');

      await request(app.getHttpServer())
        .post(`${API_BASE_PATH}/auth/switch-tenant`)
        .set('Authorization', `Bearer ${login.access_token}`)
        .send({ tenant_id: tenantId })
        .expect(403);

      const authorizeLogViewer = async () => {
        const logVerifier = generatePkceVerifier();
        const logState = `log-state-${randomUUID()}`;
        const authorize = await browser
          .get('/oidc/auth')
          .query({
            client_id: logClientId,
            redirect_uri: redirectUri,
            response_type: 'code',
            scope: IDENTITY_SCOPES,
            prompt: 'consent',
            resource: logAudience,
            state: logState,
            nonce: randomUUID(),
            code_challenge: toS256CodeChallenge(logVerifier),
            code_challenge_method: 'S256',
          })
          .expect((response) => {
            expect([302, 303]).toContain(response.status);
          });
        let location = authorize.headers.location;
        let logRedirect: URL | undefined;

        for (let hop = 0; hop < 10; hop++) {
          const url = new URL(location, issuer);
          if (url.href.startsWith(redirectUri)) {
            logRedirect = url;
            break;
          }
          const response = await browser.get(`${url.pathname}${url.search}`);
          expect([302, 303]).toContain(response.status);
          location = response.headers.location;
        }

        expect(logRedirect?.searchParams.get('state')).toBe(logState);
        const logCode = logRedirect?.searchParams.get('code');
        expect(logCode).toEqual(expect.any(String));
        const logResponse = await exchangeCodeWithoutClientAuth(
          logClientId,
          logCode as string,
          logVerifier,
        ).expect(200);
        const accessToken = (logResponse.body as { access_token: string })
          .access_token;
        const claims = await verifyTokenAgainstJwks(
          app.getHttpServer(),
          accessToken,
        );
        return { claims, accessToken };
      };
      const { claims: logClaims, accessToken: logToken } =
        await authorizeLogViewer();
      expect(logClaims.aud).toBe(logAudience);
      expect(logClaims.tenant_id).toBe(otherTenant);
      expect(scopesOf(logClaims)).toContain('logs:read');
      const firstScope = await app
        .get(LogAccessService)
        .resolveScope(`Bearer ${logToken}`);
      expect(firstScope.split('|').sort()).toEqual(
        [
          `t-${otherTenant}`,
          ...firstWallets.map((id) => `a-traction-${id}`),
        ].sort(),
      );

      const refreshed = await refreshWithoutClientAuth(
        publicClientId,
        tokens.refresh_token,
      ).expect(200);
      const refreshedTokens = refreshed.body as {
        access_token: string;
        refresh_token: string;
      };
      const refreshedClaims = await verifyTokenAgainstJwks(
        app.getHttpServer(),
        refreshedTokens.access_token,
      );
      expect(refreshedClaims.tenant_id).toBe(otherTenant);
      expect(refreshedClaims.roles).toContain('platform-admin');

      const switchedAgain = await request(app.getHttpServer())
        .post(`${API_BASE_PATH}/auth/switch-tenant`)
        .set('Authorization', `Bearer ${refreshedTokens.access_token}`)
        .send({ tenant_id: secondTenantId })
        .expect(200);
      const latest = switchedAgain.body as {
        access_token: string;
        refresh_token: string;
      };
      const latestClaims = await verifyTokenAgainstJwks(
        app.getHttpServer(),
        latest.access_token,
      );
      expect(latestClaims.tenant_id).toBe(secondTenantId);
      expect(latestClaims.roles).toContain('platform-admin');
      const { claims: latestLogClaims, accessToken: latestLogToken } =
        await authorizeLogViewer();
      expect(latestLogClaims.tenant_id).toBe(secondTenantId);
      expect(latestLogClaims.aud).toBe(logAudience);
      expect(scopesOf(latestLogClaims)).toContain('logs:read');
      const secondScope = await app
        .get(LogAccessService)
        .resolveScope(`Bearer ${latestLogToken}`);
      expect(secondScope.split('|').sort()).toEqual(
        [`t-${secondTenantId}`, `a-traction-${secondWallet}`].sort(),
      );

      await dataSource.query(
        `UPDATE tenant_user SET is_platform_operator = false
         WHERE tenant_id = $1 AND external_user_id = $2`,
        [tenantId, federatedExternalUserId],
      );
      await refreshWithoutClientAuth(
        publicClientId,
        latest.refresh_token,
      ).expect(400);
    } finally {
      await dataSource.query(
        `UPDATE tenant_user SET is_platform_operator = false
         WHERE tenant_id = $1 AND external_user_id = $2`,
        [tenantId, federatedExternalUserId],
      );
      await dataSource.query(
        `DELETE FROM connector_credential WHERE id = ANY($1::uuid[])`,
        [connectorIds],
      );
      await dataSource.query(`DELETE FROM tenant WHERE id = $1`, [otherTenant]);
    }
  });

  it.each(['expired', 'purged'] as const)(
    'rejects a switched refresh token when its session context is %s',
    async (contextState) => {
      const [{ id: otherTenant }] = await dataSource.query<
        Array<{ id: string }>
      >(
        `INSERT INTO tenant (name, slug, status)
         VALUES ($1, $2, 'active') RETURNING id`,
        ['Platform refresh tenant', `platform-refresh-${randomUUID()}`],
      );
      try {
        await dataSource.query(
          `UPDATE tenant_user SET is_platform_operator = true
           WHERE tenant_id = $1 AND external_user_id = $2`,
          [tenantId, federatedExternalUserId],
        );
        const login = await startPublicClientSession({
          scope: IDENTITY_SCOPES,
        });
        const switched = await request(app.getHttpServer())
          .post(`${API_BASE_PATH}/auth/switch-tenant`)
          .set('Authorization', `Bearer ${login.access_token as string}`)
          .send({ tenant_id: otherTenant })
          .expect(200);
        const tokens = switched.body as {
          access_token: string;
          refresh_token: string;
        };
        const claims = await verifyTokenAgainstJwks(
          app.getHttpServer(),
          tokens.access_token,
        );
        const sessionUid = claims.oidc_session_uid;
        const rotated = await refreshWithoutClientAuth(
          publicClientId,
          tokens.refresh_token,
        ).expect(200);
        const rotatedRefreshToken = (rotated.body as { refresh_token: string })
          .refresh_token;

        await dataSource.query(
          `UPDATE oidc_model SET expires_at = now() - interval '1 minute'
           WHERE model_name = 'PlatformTenantContext' AND oidc_id = $1`,
          [sessionUid],
        );
        if (contextState === 'purged') {
          await dataSource.query(
            `DELETE FROM oidc_model
             WHERE model_name = 'PlatformTenantContext' AND oidc_id = $1`,
            [sessionUid],
          );
        }

        const response = await refreshWithoutClientAuth(
          publicClientId,
          rotatedRefreshToken,
        ).expect(400);
        expect(response.body).toMatchObject({ error: 'invalid_grant' });
      } finally {
        await dataSource.query(
          `UPDATE tenant_user SET is_platform_operator = false
           WHERE tenant_id = $1 AND external_user_id = $2`,
          [tenantId, federatedExternalUserId],
        );
        await dataSource.query(`DELETE FROM tenant WHERE id = $1`, [
          otherTenant,
        ]);
      }
    },
  );

  it.each(['original', 'other'] as const)(
    'switches a demoted operator to an active %s membership',
    async (target) => {
      const [{ id: otherTenant }] = await dataSource.query<
        Array<{ id: string }>
      >(
        `INSERT INTO tenant (name, slug, status)
         VALUES ($1, $2, 'active') RETURNING id`,
        ['Demoted operator tenant', `operator-demotion-${randomUUID()}`],
      );
      try {
        await dataSource.query(
          `UPDATE tenant_user SET is_platform_operator = true
           WHERE tenant_id = $1 AND external_user_id = $2`,
          [tenantId, federatedExternalUserId],
        );
        const otherSession =
          target === 'other'
            ? await startPublicClientSession({ scope: IDENTITY_SCOPES })
            : undefined;
        const login = await startPublicClientSession({
          scope: IDENTITY_SCOPES,
        });
        const switched = await request(app.getHttpServer())
          .post(`${API_BASE_PATH}/auth/switch-tenant`)
          .set('Authorization', `Bearer ${login.access_token as string}`)
          .send({ tenant_id: otherTenant })
          .expect(200);
        const switchedTokens = switched.body as {
          access_token: string;
          refresh_token: string;
        };
        const accessToken = switchedTokens.access_token;
        await dataSource.query(
          `UPDATE tenant_user SET is_platform_operator = false
           WHERE tenant_id = $1 AND external_user_id = $2`,
          [tenantId, federatedExternalUserId],
        );

        const targetId = target === 'original' ? tenantId : secondTenantId;
        const recovered = await request(app.getHttpServer())
          .post(`${API_BASE_PATH}/auth/switch-tenant`)
          .set('Authorization', `Bearer ${accessToken}`)
          .send({ tenant_id: targetId })
          .expect(200);
        const recoveredTokens = recovered.body as {
          access_token: string;
          refresh_token: string;
        };
        const claims = await verifyTokenAgainstJwks(
          app.getHttpServer(),
          recoveredTokens.access_token,
        );
        expect(claims.tenant_id).toBe(targetId);
        expect(claims.roles).not.toContain('platform-admin');
        const refreshed = await refreshWithoutClientAuth(
          publicClientId,
          recoveredTokens.refresh_token,
        ).expect(200);
        const refreshedClaims = await verifyTokenAgainstJwks(
          app.getHttpServer(),
          (refreshed.body as { access_token: string }).access_token,
        );
        expect(refreshedClaims.tenant_id).toBe(targetId);
        expect(refreshedClaims.roles).not.toContain('platform-admin');
        await refreshWithoutClientAuth(
          publicClientId,
          switchedTokens.refresh_token,
        ).expect(400);
        if (otherSession) {
          const otherSessionRefresh = await refreshWithoutClientAuth(
            publicClientId,
            otherSession.refresh_token as string,
          ).expect(200);
          const otherSessionClaims = await verifyTokenAgainstJwks(
            app.getHttpServer(),
            (otherSessionRefresh.body as { access_token: string }).access_token,
          );
          expect(otherSessionClaims.tenant_id).toBe(tenantId);
          expect(otherSessionClaims.roles).not.toContain('platform-admin');
        }
      } finally {
        await dataSource.query(
          `UPDATE tenant_user SET is_platform_operator = false
           WHERE tenant_id = $1 AND external_user_id = $2`,
          [tenantId, federatedExternalUserId],
        );
        await dataSource.query(`DELETE FROM tenant WHERE id = $1`, [
          otherTenant,
        ]);
      }
    },
  );

  it('rejects tenant switching for client_credentials tokens', async () => {
    const machineClientId = `oidc-machine-${randomUUID()}`;
    const machineSecret = 'machine-secret-value';
    const machineHash = await hash(machineSecret, { type: argon2i });

    await dataSource.query(
      `INSERT INTO oauth_client (
         tenant_id,
         client_id,
         client_secret_hash,
         name,
         scopes,
         grant_types
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        tenantId,
        machineClientId,
        machineHash,
        'Machine Client',
        ['credentials:verify'],
        ['client_credentials'],
      ],
    );

    const tokenResponse = await request(app.getHttpServer())
      .post('/oidc/token')
      .set(
        'Authorization',
        buildBasicAuthHeader(machineClientId, machineSecret),
      )
      .type('form')
      .send({
        grant_type: 'client_credentials',
        scope: 'credentials:verify',
      })
      .expect(200);

    const tokenBody = tokenResponse.body as { access_token: string };

    await request(app.getHttpServer())
      .post(`${API_BASE_PATH}/auth/switch-tenant`)
      .set('Authorization', `Bearer ${tokenBody.access_token}`)
      .send({ tenant_id: secondTenantId })
      .expect(403);
  });

  const insertTenantWithMembership = async (
    status: string,
  ): Promise<string> => {
    const rows = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO tenant (name, slug, status)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [
        `Lifecycle ${status} tenant`,
        `oidc-auth-code-it-${status}-${randomUUID()}`,
        status,
      ],
    );
    const lifecycleTenantId = rows[0].id;

    await dataSource.query(
      `INSERT INTO tenant_user (
        tenant_id,
        external_user_id,
        email,
        display_name,
        role,
        status,
        created_at,
        updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, now(), now())`,
      [
        lifecycleTenantId,
        federatedExternalUserId,
        `member@lifecycle-${randomUUID()}.example.test`,
        'Lifecycle Member',
        'member',
        'active',
      ],
    );

    return lifecycleTenantId;
  };

  const obtainUserAccessToken = async (): Promise<string> => {
    const { code: authorizationCode, codeVerifier } =
      await completeAuthorizationCodeFlow(`rp-state-${randomUUID()}`);

    const tokenResponse = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('Authorization', buildBasicAuthHeader(clientId, clientSecret))
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      })
      .expect(200);

    return (tokenResponse.body as { access_token: string }).access_token;
  };

  it('lists membership tenant statuses and refuses switching into a non-active tenant', async () => {
    const suspendedTenantId = await insertTenantWithMembership('suspended');
    const deletedTenantId = await insertTenantWithMembership('active');
    await dataSource.query(
      `UPDATE tenant SET deleted_at = now() WHERE id = $1`,
      [deletedTenantId],
    );

    const accessToken = await obtainUserAccessToken();

    const memberships = await request(app.getHttpServer())
      .get(`${API_BASE_PATH}/auth/tenants`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    const listed = memberships.body as Array<{ id: string; status: string }>;

    expect(listed.find((row) => row.id === tenantId)?.status).toBe('active');
    expect(listed.find((row) => row.id === suspendedTenantId)?.status).toBe(
      'suspended',
    );
    expect(listed.some((row) => row.id === deletedTenantId)).toBe(false);

    const refused = await request(app.getHttpServer())
      .post(`${API_BASE_PATH}/auth/switch-tenant`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ tenant_id: suspendedTenantId })
      .expect(403);

    const body = refused.body as {
      error: { code: string; tenant_status: string };
    };
    expect(body.error.code).toBe('TENANT_NOT_ACTIVE');
    expect(body.error.tenant_status).toBe('suspended');
  });

  const insertInvitedMembership = async (
    email: string,
    role: string,
    options: { softDelete?: boolean } = {},
  ): Promise<string> => {
    const rows = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO tenant (name, slug, status)
       VALUES ($1, $2, 'active')
       RETURNING id`,
      ['Invite tenant', `oidc-auth-code-it-invite-${randomUUID()}`],
    );
    const inviteTenantId = rows[0].id;
    invitedFixtureTenantIds.push(inviteTenantId);

    await dataSource.query(
      `INSERT INTO tenant_user (
        tenant_id,
        external_user_id,
        email,
        display_name,
        role,
        status,
        created_at,
        updated_at
      ) VALUES ($1, NULL, $2, $3, $4, 'invited', now(), now())`,
      [inviteTenantId, email, 'Invited Federated User', role],
    );

    if (options.softDelete) {
      await dataSource.query(
        `UPDATE tenant SET deleted_at = now() WHERE id = $1`,
        [inviteTenantId],
      );
    }

    return inviteTenantId;
  };

  const membershipsOf = async (
    membershipTenantId: string,
  ): Promise<
    Array<{ external_user_id: string | null; status: string; role: string }>
  > =>
    await dataSource.query(
      `SELECT external_user_id, status, role
       FROM tenant_user
       WHERE tenant_id = $1
       ORDER BY created_at, id`,
      [membershipTenantId],
    );

  it('claims an invitation into a second tenant at login and makes it switchable', async () => {
    // Cased differently on purpose: invite() stores the address verbatim, so
    // the claim has to match on LOWER(email) or a real invitation is missed.
    const invitedTenantId = await insertInvitedMembership(
      'Federated.User@Example.com',
      'owner',
    );

    const accessToken = await obtainUserAccessToken();

    expect(await membershipsOf(invitedTenantId)).toEqual([
      {
        external_user_id: federatedExternalUserId,
        status: 'active',
        role: 'owner',
      },
    ]);

    // The session still binds the membership held before the sweep.
    const claims = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      accessToken,
    );
    expect(claims.tenant_id).toBe(tenantId);

    const memberships = await request(app.getHttpServer())
      .get(`${API_BASE_PATH}/auth/tenants`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    const listed = memberships.body as Array<{ id: string; role: string }>;
    expect(listed.find((row) => row.id === invitedTenantId)?.role).toBe(
      'owner',
    );

    const switched = await request(app.getHttpServer())
      .post(`${API_BASE_PATH}/auth/switch-tenant`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ tenant_id: invitedTenantId })
      .expect(200);

    const switchedClaims = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      (switched.body as { access_token: string }).access_token,
    );
    expect(switchedClaims.tenant_id).toBe(invitedTenantId);
    expect(switchedClaims.tenant_role).toBe('owner');
  });

  it('leaves invitations a claim cannot safely take', async () => {
    const deletedTenantId = await insertInvitedMembership(
      'federated.user@example.com',
      'admin',
      { softDelete: true },
    );

    // Two invitations in one tenant differing only in case — legal, because
    // uq_tenant_user_tenant_email is case-sensitive. Claiming both would put
    // one external_user_id on two rows of the same tenant.
    const duplicateTenantId = await insertInvitedMembership(
      'federated.user@example.com',
      'member',
    );
    await dataSource.query(
      `INSERT INTO tenant_user (
        tenant_id,
        external_user_id,
        email,
        display_name,
        role,
        status,
        created_at,
        updated_at
      ) VALUES ($1, NULL, $2, $3, 'admin', 'invited', now(), now())`,
      [duplicateTenantId, 'FEDERATED.USER@EXAMPLE.COM', 'Duplicate Invite'],
    );

    // Sign-in succeeds rather than failing on the uniqueness constraint.
    await obtainUserAccessToken();

    expect(await membershipsOf(deletedTenantId)).toEqual([
      { external_user_id: null, status: 'invited', role: 'admin' },
    ]);

    const duplicates = await membershipsOf(duplicateTenantId);
    expect(duplicates).toEqual([
      {
        external_user_id: federatedExternalUserId,
        status: 'active',
        role: 'member',
      },
      { external_user_id: null, status: 'invited', role: 'admin' },
    ]);
  });

  it('recovers memberships and switches after the token subject membership is deleted', async () => {
    const accessToken = await obtainUserAccessToken();
    const claims = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      accessToken,
    );

    expect(claims.external_user_id).toBe(federatedExternalUserId);

    await dataSource.query('DELETE FROM tenant_user WHERE id = $1', [
      claims.sub,
    ]);

    const membershipsResponse = await request(app.getHttpServer())
      .get(`${API_BASE_PATH}/auth/tenants`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    const memberships = membershipsResponse.body as Array<{ id: string }>;
    expect(memberships.map((membership) => membership.id)).toContain(
      secondTenantId,
    );

    const switchResponse = await request(app.getHttpServer())
      .post(`${API_BASE_PATH}/auth/switch-tenant`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ tenant_id: secondTenantId })
      .expect(200);

    const switchedClaims = await verifyTokenAgainstJwks(
      app.getHttpServer(),
      (switchResponse.body as { access_token: string }).access_token,
    );
    expect(switchedClaims.tenant_id).toBe(secondTenantId);
    expect(switchedClaims.external_user_id).toBe(federatedExternalUserId);
  });
});
