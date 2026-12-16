import { OidcConfigService } from '@app/oidc';
import { Injectable } from '@nestjs/common';
import { importJWK, jwtVerify, type JWTPayload } from 'jose';

import { AuthenticationRequiredException } from '../exceptions/authentication-required.exception';
import type { AuthContext } from '../interfaces/auth-context.interface';

import { JwksCacheService, JwksKeyNotFoundError } from './jwks-cache.service';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLIENT_SUB_PREFIX = 'client:';

export interface VerifyJwtOptions {
  issuer: string;
  audience: string;
}

/**
 * Shared JWT verification used by {@link JwtValidationService} and tests.
 * Validates RS256 signature, expiration, issuer, and audience against a
 * caller-supplied JWKS key resolver.
 *
 * Audience is checked twice on purpose. `jwtVerify` tests audience
 * *membership*, so a token whose `aud` listed both this API and a downstream
 * gateway would satisfy this validator and the gateway's alike, collapsing
 * the separation between them. Exactly one audience per token is therefore
 * enforced here as well (Rule T12 of `docs/tenant-log-access-contract.md`).
 */
export async function verifyAccessToken(
  token: string,
  resolveKey: (kid: string) => Promise<Record<string, unknown>>,
  options: VerifyJwtOptions,
): Promise<JWTPayload> {
  const { payload } = await jwtVerify(
    token,
    async (protectedHeader) => {
      if (protectedHeader.alg !== 'RS256') {
        throw new AuthenticationRequiredException(
          'invalid_token',
          'Unsupported signing algorithm',
        );
      }

      const kid = protectedHeader.kid;

      if (!kid) {
        throw new AuthenticationRequiredException(
          'invalid_token',
          'Token header missing kid',
        );
      }

      const jwk = await resolveKey(kid);

      return importJWK(jwk, 'RS256');
    },
    {
      issuer: options.issuer,
      audience: options.audience,
    },
  );

  if (Array.isArray(payload.aud) && payload.aud.length !== 1) {
    throw new AuthenticationRequiredException(
      'invalid_token',
      'Token must carry exactly one audience',
    );
  }

  return payload;
}

export function normalizeAuthPayload(payload: JWTPayload): AuthContext {
  const sub = String(payload.sub ?? '');

  if (!sub) {
    throw new AuthenticationRequiredException(
      'invalid_token',
      'Token is missing sub claim',
    );
  }

  const explicitClientId = readOptionalString(payload.client_id);
  const tokenType = resolveTokenType(sub, explicitClientId);
  const clientId =
    explicitClientId ??
    (tokenType === 'client' ? deriveClientIdFromSub(sub) : null);
  const scope = readScope(payload.scope);
  const roles = readRoles(payload.roles);
  const externalUserId = readOptionalString(payload.external_user_id);
  const oidcSessionUid = readOptionalString(payload.oidc_session_uid);
  const oidcGrantId = readOptionalString(payload.oidc_grant_id);

  return {
    sub,
    ...(externalUserId ? { externalUserId } : {}),
    ...(oidcSessionUid ? { oidcSessionUid } : {}),
    ...(oidcGrantId ? { oidcGrantId } : {}),
    tokenType,
    clientId,
    tenantId: readOptionalString(payload.tenant_id),
    roles,
    scope,
    scopes: scope.length > 0 ? scope.split(/\s+/).filter(Boolean) : [],
    iss: String(payload.iss ?? ''),
    aud: payload.aud ?? '',
    exp: Number(payload.exp ?? 0),
    iat: Number(payload.iat ?? 0),
    jti: readOptionalString(payload.jti),
  };
}

function resolveTokenType(
  sub: string,
  explicitClientId: string | null,
): AuthContext['tokenType'] {
  if (sub.startsWith(CLIENT_SUB_PREFIX)) {
    return 'client';
  }

  if (UUID_PATTERN.test(sub)) {
    return 'user';
  }

  if (explicitClientId) {
    return 'client';
  }

  return 'client';
}

function deriveClientIdFromSub(sub: string): string {
  if (sub.startsWith(CLIENT_SUB_PREFIX)) {
    return sub.slice(CLIENT_SUB_PREFIX.length);
  }

  return sub;
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readScope(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value)) {
    return value
      .filter((entry): entry is string => typeof entry === 'string')
      .join(' ');
  }

  return '';
}

function readRoles(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((entry): entry is string => typeof entry === 'string');
}

export function extractBearerToken(
  authorizationHeader: string | undefined,
): string {
  if (!authorizationHeader) {
    throw new AuthenticationRequiredException(
      'invalid_request',
      'Authorization header is required',
    );
  }

  const [scheme, token, ...rest] = authorizationHeader.trim().split(/\s+/);

  if (scheme?.toLowerCase() !== 'bearer' || !token || rest.length > 0) {
    throw new AuthenticationRequiredException(
      'invalid_request',
      'Authorization header must use Bearer scheme',
    );
  }

  return token;
}

function mapJoseError(error: unknown): AuthenticationRequiredException {
  if (error instanceof AuthenticationRequiredException) {
    return error;
  }

  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'ERR_JWT_EXPIRED'
  ) {
    return new AuthenticationRequiredException(
      'invalid_token',
      'Token has expired',
    );
  }

  const message =
    error instanceof Error ? error.message : 'Token validation failed';
  const lowerMessage = message.toLowerCase();

  if (
    lowerMessage.includes('signature') ||
    lowerMessage.includes('invalid') ||
    lowerMessage.includes('jws')
  ) {
    return new AuthenticationRequiredException('invalid_token', message);
  }

  return new AuthenticationRequiredException(
    'invalid_token',
    'Token validation failed',
  );
}

@Injectable()
export class JwtValidationService {
  public constructor(
    private readonly jwksCacheService: JwksCacheService,
    private readonly oidcConfigService: OidcConfigService,
  ) {}

  public async validateAuthorizationHeader(
    authorizationHeader: string | undefined,
  ): Promise<AuthContext> {
    const { issuer, audience } = this.oidcConfigService.getConfig();
    const payload = await this.verifyBearer(
      authorizationHeader,
      issuer,
      audience,
    );

    return normalizeAuthPayload(payload);
  }

  /**
   * Verifies a bearer token against this service's issuer and JWKS for an
   * explicitly supplied audience, returning the raw claims. Used by
   * downstream gateways that accept a different resource audience than the
   * API, and that must inspect claim cardinality themselves.
   */
  public async verifyBearerForAudience(
    authorizationHeader: string | undefined,
    audience: string,
  ): Promise<JWTPayload> {
    const { issuer } = this.oidcConfigService.getConfig();

    return this.verifyBearer(authorizationHeader, issuer, audience);
  }

  private async verifyBearer(
    authorizationHeader: string | undefined,
    issuer: string,
    audience: string,
  ): Promise<JWTPayload> {
    const token = extractBearerToken(authorizationHeader);

    try {
      return await verifyAccessToken(
        token,
        async (kid) => this.resolveKeyWithRefresh(kid),
        { issuer, audience },
      );
    } catch (error) {
      throw mapJoseError(error);
    }
  }

  /**
   * Retries JWKS resolution once for transient fetch/parse failures.
   * Does not re-refresh when the key is confirmed missing from JWKS —
   * {@link JwksCacheService.resolveKey} already refreshes on cache miss.
   */
  private async resolveKeyWithRefresh(
    kid: string,
  ): Promise<Record<string, unknown>> {
    try {
      return await this.jwksCacheService.resolveKey(kid);
    } catch (error) {
      if (error instanceof JwksKeyNotFoundError) {
        throw error;
      }

      await this.jwksCacheService.refresh();
      return this.jwksCacheService.resolveKey(kid);
    }
  }
}
