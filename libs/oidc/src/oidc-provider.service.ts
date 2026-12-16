import { PLATFORM_ADMIN_ROLE } from '@app/auth/constants/scopes.constants';
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { verify } from 'argon2';
import Provider, { errors } from 'oidc-provider';
import type { Configuration } from 'oidc-provider';
import { Repository } from 'typeorm';

import { OidcAdapterFactory } from './adapters/oidc-adapter.factory';
import { OidcModel } from './entities/oidc-model.entity';
import type { OidcConfig } from './oidc-config.service';
import { OidcConfigService, OIDC_PROTOCOL_SCOPES } from './oidc-config.service';
import type { OidcJwks } from './oidc-keys.service';
import { OidcKeysService } from './oidc-keys.service';
import { GRAFANA_CLIENT_ID } from './oidc.constants';
import { OIDC_ROLE_SCOPE_PORT } from './ports/oidc-role-scope.port';
import type { OidcRoleScopePort } from './ports/oidc-role-scope.port';
import { OIDC_TENANT_USER_PORT } from './ports/oidc-tenant-user.port';
import type {
  OidcTenantUserPort,
  OidcTenantUserRole,
} from './ports/oidc-tenant-user.port';
import { OIDC_UPSTREAM_FEDERATION_PORT } from './ports/oidc-upstream-federation.port';

type SavedOidcSession = {
  uid?: string;
  accountId?: string;
};

type UpstreamSessionFinalizer = {
  finalizeUpstreamSessionForOidcSession(input: {
    oidcModelId: string;
    oidcSessionUid: string;
    tenantUserId: string;
  }): Promise<unknown>;
};

/**
 * Custom metadata `OidcClientAdapter` attaches to each `Client` instance.
 * oidc-provider does not camelCase properties outside its recognized
 * metadata list, so these remain accessible under their snake_case keys
 * (see `node_modules/oidc-provider/lib/models/client.js`, `Client`
 * constructor: `mapKeys(schema, (v, key) => RECOGNIZED_METADATA.includes(key)
 * ? camelCase(key) : key)`).
 */
export interface ClientExtraMetadata {
  client_secret_hash?: string;
  tenant_id?: string;
  roles?: string[];
  refresh_token_ttl_seconds?: number;
}

/**
 * The slice of an oidc-provider `Client` the refresh TTL depends on: our own
 * extra metadata plus `clientAuthMethod`, the accessor oidc-provider itself
 * reads to tell a public client apart from a confidential one.
 */
export type RefreshTokenTtlClient = ClientExtraMetadata & {
  clientAuthMethod?: string;
};

/**
 * Context oidc-provider hands `ttl.RefreshToken` on a rotation. Only the one
 * entity this function reads is modelled; the real `ctx` is far larger.
 */
export interface RefreshTokenTtlContext {
  oidc?: {
    entities?: {
      RotatedRefreshToken?: { remainingTTL: number };
    };
  };
}

/**
 * Resolves the refresh token lifetime for a given client.
 *
 * AU-08 (#41) requires the refresh TTL to be configurable per client, so
 * `ttl.RefreshToken` is a function rather than a scalar. A client without an
 * explicit `refresh_token_ttl_seconds` inherits the server-wide default.
 *
 * Public clients keep the cap oidc-provider applies by default: a rotated
 * refresh token expires no later than the token it replaced. The SPA
 * holds its refresh token in browser storage where it cannot be
 * sender-constrained, so without the cap rotation would roll a stolen token
 * forward indefinitely — up to the Grant TTL (14 days) rather than the 8
 * hours the refresh TTL advertises. Confidential clients are unaffected and
 * still get the flat per-client window AU-08 asked for.
 */
export function resolveRefreshTokenTtl(
  defaultTtlSeconds: number,
  client: RefreshTokenTtlClient | undefined,
  ctx?: RefreshTokenTtlContext,
): number {
  const configured = client?.refresh_token_ttl_seconds;
  const ttlSeconds =
    typeof configured === 'number' && configured > 0
      ? configured
      : defaultTtlSeconds;

  const rotated = ctx?.oidc?.entities?.RotatedRefreshToken;

  if (rotated && client?.clientAuthMethod === 'none') {
    return Math.min(ttlSeconds, rotated.remainingTTL);
  }

  return ttlSeconds;
}

/** The slice of an oidc-provider AccessToken the role-scope hook reads. */
export interface UserScopeToken {
  accountId?: string;
}

/** What the hook keeps from the grant, and what it may add from the role. */
export interface UserScopeRules {
  /** OIDC protocol and claims scopes, kept on the token as granted. */
  identityScopes: readonly string[];
  /** The server-wide allowlist role scopes are filtered through. */
  allowedScopes: readonly string[];
}

/**
 * The `scope` claim for a JWT access token about to be signed: the identity
 * scopes oidc-provider granted plus the allowlisted scopes of the current
 * role, plus logs:read for platform operators when enabled. Other granted
 * scopes are dropped and a demotion reaches the token at the next refresh.
 *
 * A JWT customizer rather than the Grant because oidc-provider intersects the
 * Grant with the requested scopes at every step, and the SPA never requests
 * API scopes. `tenant_role` / `tenant_id` come from the payload, where
 * extraTokenClaims just stamped them from the same tenant_user row; a user
 * token without them keeps no API scope. Machine tokens (no accountId) are
 * left alone. Returns undefined when unchanged, '' when nothing remains.
 */
export async function resolveUserAccessTokenScope(
  token: UserScopeToken,
  payload: Record<string, unknown>,
  roleScopeService: OidcRoleScopePort,
  rules: UserScopeRules,
): Promise<string | undefined> {
  const { accountId } = token;
  const role = payload.tenant_role;
  const tenantId = payload.tenant_id;

  if (typeof accountId !== 'string' || accountId.length === 0) {
    return undefined;
  }

  // No membership claims stamped: trust nothing the grant carried.
  const roleScopes =
    typeof role === 'string' && typeof tenantId === 'string'
      ? await roleScopeService.findScopesForRole(
          role as OidcTenantUserRole,
          tenantId,
        )
      : [];

  // Role scopes are validated against the catalog only, hence the allowlist.
  const identity = new Set(rules.identityScopes);
  const allowed = new Set(rules.allowedScopes);
  const granted =
    typeof payload.scope === 'string'
      ? payload.scope.split(/\s+/).filter(Boolean)
      : [];
  const scopes = new Set([
    ...granted.filter((scope) => identity.has(scope)),
    ...roleScopes.filter((scope) => allowed.has(scope)),
    ...(Array.isArray(payload.roles) &&
    payload.roles.includes(PLATFORM_ADMIN_ROLE) &&
    allowed.has('logs:read')
      ? ['logs:read']
      : []),
  ]);
  const unchanged =
    scopes.size === granted.length &&
    granted.every((scope) => scopes.has(scope));

  return unchanged ? undefined : [...scopes].join(' ');
}

/**
 * The interstitial oidc-provider renders mid-logout, replacing a default that
 * is neither ours nor safe to leave in place.
 *
 * Everything an RP-initiated logout actually does — destroying the session,
 * clearing the cookie, revoking grants — happens at `end_session_confirm`,
 * which is reached only by submitting this form. The stock page asks
 * "Do you want to sign-out from <host>?" and waits, so a user who closes the
 * tab or goes Back stays signed in at the provider while the SPA believes it
 * signed them out. Submitting on load removes that gap.
 *
 * `logout=yes` is what tells `end_session_confirm` to end the whole session
 * rather than only this client's authorization; it rides along on the form
 * through the `form` attribute rather than by splicing provider-built HTML.
 *
 * The button is rendered unconditionally and the script is pure enhancement,
 * so the page still works when the script does not run. `<noscript>` would not
 * cover that: the case worth surviving is a Content-Security-Policy blocking
 * the inline script, and `<noscript>` does not render when scripting is
 * enabled — only when it is switched off. An always-present button covers both.
 */
export function buildLogoutSource(form: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Signing you out…</title>
</head>
<body>
${form}
<input type="hidden" name="logout" value="yes" form="op.logoutForm">
<p>Signing you out.</p>
<button autofocus type="submit" form="op.logoutForm">Continue</button>
<script>document.getElementById('op.logoutForm').submit();</script>
</body>
</html>`;
}

/**
 * Builds the `oidc-provider` `Configuration` used by `OidcProviderService`.
 * Exported as a standalone pure function so the resulting shape (TTLs,
 * feature flags, PKCE policy, etc) can be unit-tested without constructing a
 * real `Provider` instance.
 */
export function buildOidcConfiguration(
  config: OidcConfig,
  jwks: OidcJwks,
  adapterFactory: OidcAdapterFactory,
  tenantUserService: OidcTenantUserPort,
  roleScopeService: OidcRoleScopePort,
): Configuration {
  const claims = {
    openid: ['sub'],
    profile: ['name'],
    email: ['email'],
    tenant: ['tenant_id', 'tenant_role'],
  };
  const scopeRules: UserScopeRules = {
    identityScopes: [...OIDC_PROTOCOL_SCOPES, ...Object.keys(claims)],
    allowedScopes: config.scopes,
  };

  return {
    adapter: adapterFactory.forModel,
    jwks,
    clients: [],
    pkce: {
      // Required for every client, confidential or not. Stricter than RFC
      // 7636 but aligns with the OAuth 2.1 direction and is harmless for
      // client_credentials (PKCE is not part of that grant). Intentional;
      // will also apply to AU-02's (#35) authorization_code clients.
      required: () => true,
    },
    claims,
    scopes: config.scopes,
    extraClientMetadata: {
      properties: [
        'client_secret_hash',
        'tenant_id',
        'roles',
        'refresh_token_ttl_seconds',
      ],
    },
    extraTokenClaims: async (_ctx, token) => {
      const tokenMetadata = token as {
        client?: ClientExtraMetadata;
        accountId?: string;
        sessionUid?: string;
        grantId?: string;
        aud?: string;
        platformTenantId?: string;
        ignorePlatformTenant?: boolean;
      };
      const client = tokenMetadata.client;
      const accountId = tokenMetadata.accountId;

      if (accountId) {
        const user = await tenantUserService.findById(accountId);

        if (!user || user.status !== 'active') {
          return undefined;
        }

        const selectedTenant = tokenMetadata.ignorePlatformTenant
          ? undefined
          : (tokenMetadata.platformTenantId ??
            (tokenMetadata.sessionUid
              ? await adapterFactory.findPlatformTenant(
                  tokenMetadata.sessionUid,
                  accountId,
                  tokenMetadata.grantId,
                )
              : undefined));

        if (selectedTenant && !user.isPlatformOperator) {
          throw new errors.InvalidGrant('Platform operator access was revoked');
        }

        return {
          tenant_id: selectedTenant ?? user.tenantId,
          tenant_role: user.role,
          ...(user.externalUserId
            ? { external_user_id: user.externalUserId }
            : {}),
          ...(tokenMetadata.aud === config.audience &&
          tokenMetadata.sessionUid &&
          tokenMetadata.grantId
            ? {
                oidc_session_uid: tokenMetadata.sessionUid,
                oidc_grant_id: tokenMetadata.grantId,
              }
            : {}),
          roles: user.isPlatformOperator
            ? [user.role, PLATFORM_ADMIN_ROLE]
            : [user.role],
        };
      }

      if (!client?.tenant_id) {
        return undefined;
      }

      const claims: Record<string, unknown> = {
        tenant_id: client.tenant_id,
      };

      if (client.roles && client.roles.length > 0) {
        claims.roles = client.roles;
      }

      return claims;
    },
    formats: {
      // Deep-merged with the defaults. `ctx` is absent on the tenant-switch
      // path, so the hook never reads it. Only the signed JWT carries the
      // derived scopes; the stored row and token response keep the granted set.
      customizers: {
        jwt: async (_ctx, token, jwt) => {
          const scope = await resolveUserAccessTokenScope(
            token as UserScopeToken,
            jwt.payload,
            roleScopeService,
            scopeRules,
          );

          if (scope !== undefined) {
            // Empty means every API scope was dropped: no claim, as the
            // provider itself does.
            jwt.payload.scope = scope.length > 0 ? scope : undefined;
          }

          return jwt;
        },
      },
    },
    features: {
      clientCredentials: { enabled: true },
      introspection: { enabled: true },
      revocation: { enabled: true },
      devInteractions: { enabled: false },
      // Issue #34's AC requires validating the issued token via JWKS, which
      // means access tokens must be structured (signed) JWTs, not opaque
      // strings. oidc-provider only issues JWT access tokens for a
      // Resource Server resolved via Resource Indicators (RFC 8707).
      // `defaultResource` is the API audience (`JWT_AUDIENCE`), not the
      // issuer URL (AU-01 interim). Clients may pass `resource` for a
      // downstream gateway listed in `JWT_ADDITIONAL_AUDIENCES`; JwtGuard
      // still accepts only the API audience.
      resourceIndicators: {
        enabled: true,
        defaultResource: (_ctx, _client, oneOf) => {
          if (!oneOf) {
            return config.audience;
          }

          return oneOf.includes(config.audience) ? config.audience : oneOf[0];
        },
        // Without this, any grant carrying `openid` resolves to no resource at
        // the token endpoint and gets a userinfo-scoped opaque token instead of
        // an API JWT — and, having no `aud`, an id_token masked down to `sub`
        // (see conformIdTokenClaims). Browser clients cannot avoid it by
        // sending `resource` on the token request: oidc-client-ts only ever
        // appends it to the authorize URL. The resolved value is still checked
        // against the grant's own resource indicators, and
        // `getResourceServerInfo` below still rejects anything unlisted.
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, resourceIndicator) => {
          const allowed = new Set([
            config.audience,
            ...config.additionalAudiences,
          ]);

          if (!allowed.has(resourceIndicator)) {
            throw new errors.InvalidTarget(
              `unsupported resource indicator: ${resourceIndicator}`,
            );
          }

          return {
            scope: config.scopes.join(' '),
            accessTokenFormat: 'jwt',
            jwt: { sign: { alg: 'RS256' } },
          };
        },
      },
      rpInitiatedLogout: {
        enabled: true,
        logoutSource: (ctx, form) => {
          ctx.type = 'html';
          ctx.body = buildLogoutSource(form);
        },
      },
    },
    ttl: {
      AccessToken: config.accessTokenTtlSeconds,
      ClientCredentials: config.accessTokenTtlSeconds,
      RefreshToken: (ctx, _token, client) =>
        resolveRefreshTokenTtl(config.refreshTokenTtlSeconds, client, ctx),
      // Set explicitly rather than left to oidc-provider's 14-day defaults.
      // An unset Session TTL would let a login outlive its refresh token by
      // nearly two weeks, which would make AU-08's concurrent-session limit
      // count sessions that are effectively dead.
      Session: config.sessionTtlSeconds,
      Grant: config.grantTtlSeconds,
    },
    rotateRefreshToken: config.refreshTokenRotationEnabled,
    // oidc-provider's default keeps an offline_access grant past sign-out.
    // The tenant Grafana's ends with the session instead, so signing out of
    // the service revokes it and Grafana stops reading that tenant's logs,
    // rather than refreshing for hours on a shared machine.
    expiresWithSession: (_ctx, code) =>
      code.clientId === GRAFANA_CLIENT_ID || !code.scopes.has('offline_access'),
    cookies: {
      keys: config.cookieKeys,
    },
    findAccount: async (_ctx, accountId) => {
      const user = await tenantUserService.findById(accountId);

      if (!user || user.status !== 'active') {
        return undefined;
      }
      return {
        accountId: user.id,
        claims: () => ({
          sub: user.id,
          email: user.email,
          name: user.displayName,
          tenant_id: user.tenantId,
          tenant_role: user.role,
        }),
      };
    },
    interactions: {
      url: (_ctx, interaction) => {
        return `/oidc/interaction/${interaction.uid}`;
      },
    },
  };
}

/**
 * oidc-provider's default `Client.prototype.compareClientSecret` does a
 * plaintext constant-time comparison against `client.clientSecret`. Our
 * `oauth_client` table only ever stores an argon2 hash
 * (`client_secret_hash`, exposed via `extraClientMetadata`); plaintext
 * secrets are shown once at creation and never persisted. This is the
 * documented workaround: monkey-patch the prototype after construction to
 * verify against the hash instead.
 */
export function applyClientSecretHashComparator(provider: Provider): void {
  provider.Client.prototype.compareClientSecret =
    async function compareClientSecret(actual: string): Promise<boolean> {
      const hash = (this as unknown as ClientExtraMetadata).client_secret_hash;

      if (!hash) {
        return false;
      }

      return verify(hash, actual);
    };
}

/**
 * Builds and owns the singleton `oidc-provider` `Provider` instance:
 * TypeORM-backed adapters, RS256 signing keys, grant/TTL/PKCE configuration,
 * and the argon2 `compareClientSecret` override required because our
 * `oauth_client` table only ever stores a hashed secret (see
 * `OidcClientAdapter` for the full rationale).
 */
@Injectable()
export class OidcProviderService implements OnModuleInit {
  private readonly logger = new Logger(OidcProviderService.name);

  private provider: Provider | undefined;

  public constructor(
    private readonly oidcConfigService: OidcConfigService,
    private readonly oidcKeysService: OidcKeysService,
    private readonly adapterFactory: OidcAdapterFactory,
    @InjectRepository(OidcModel)
    private readonly oidcModelRepository: Repository<OidcModel>,
    @Inject(OIDC_UPSTREAM_FEDERATION_PORT)
    private readonly upstreamFederation: UpstreamSessionFinalizer,
    @Inject(OIDC_TENANT_USER_PORT)
    private readonly tenantUserService: OidcTenantUserPort,
    @Inject(OIDC_ROLE_SCOPE_PORT)
    private readonly roleScopeService: OidcRoleScopePort,
  ) {}

  private async finalizePendingUpstreamSession(
    session: SavedOidcSession,
  ): Promise<void> {
    if (
      typeof session.uid !== 'string' ||
      session.uid.length === 0 ||
      typeof session.accountId !== 'string' ||
      session.accountId.length === 0
    ) {
      return;
    }

    const sessionModel = await this.oidcModelRepository.findOne({
      where: {
        modelName: 'Session',
        uid: session.uid,
      },
      order: {
        createdAt: 'DESC',
      },
    });

    if (!sessionModel) {
      this.logger.warn(`OIDC session model not found for uid ${session.uid}`);
      return;
    }

    await this.upstreamFederation.finalizeUpstreamSessionForOidcSession({
      oidcModelId: sessionModel.id,
      oidcSessionUid: session.uid,
      tenantUserId: session.accountId,
    });
  }

  public async onModuleInit(): Promise<void> {
    const config = this.oidcConfigService.getConfig();
    // Nest does not guarantee `onModuleInit()` ordering across providers, so
    // explicitly await key loading rather than relying on
    // `OidcKeysService.onModuleInit()` having already run.
    const jwks = await this.oidcKeysService.ensureLoaded();

    const provider = new Provider(
      config.issuer,
      buildOidcConfiguration(
        config,
        jwks,
        this.adapterFactory,
        this.tenantUserService,
        this.roleScopeService,
      ),
    );

    provider.on('session.saved', (session) => {
      this.logger.debug(
        `OIDC session saved: ${session?.accountId} / ${session?.uid}`,
      );

      void this.finalizePendingUpstreamSession(session).catch(
        (error: unknown) => {
          this.logger.error(
            'Failed to finalize the pending upstream OIDC session',
            error instanceof Error ? error.stack : String(error),
          );
        },
      );
    });

    applyClientSecretHashComparator(provider);
    // Koa-level counterpart to `expressInstance.set('trust proxy', true)`
    // (Express-level, see oidc-mount.service.ts); both are required so
    // oidc-provider trusts X-Forwarded-* and emits https:// discovery/token
    // URLs behind the OpenShift TLS-terminating router.
    provider.proxy = true;

    this.provider = provider;
    this.logger.log(`OIDC provider initialized at issuer "${config.issuer}"`);
  }

  /**
   * Returns the initialized `Provider` instance. Only valid after
   * `onModuleInit()` has run (i.e. once the owning module has bootstrapped).
   */
  public getProvider(): Provider {
    if (!this.provider) {
      throw new Error('OIDC provider has not been initialized yet.');
    }

    return this.provider;
  }

  public getAdapterFactory(): OidcAdapterFactory {
    return this.adapterFactory;
  }
}
