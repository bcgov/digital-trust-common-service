import { TenantAccessDeniedException, type AuthContext } from '@app/auth';
import { PLATFORM_ADMIN_ROLE } from '@app/auth/constants/scopes.constants';
import { OidcConfigService, OidcProviderService } from '@app/oidc';
import { OidcAccountSessionRepository } from '@app/oidc/sessions';
import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import { AuditAction } from '../audit-log/audit-log.entity';
import { DomainAuditService } from '../audit-log/domain-audit.service';
import { RoleScopeRepository } from '../role-scope/role-scope.repository';
import { assertTenantActive } from '../tenant/assert-tenant-active';
import { TenantRepository } from '../tenant/tenant.repository';
import {
  TenantUser,
  TenantUserStatus,
} from '../tenant-user/tenant-user.entity';
import { TenantUserService } from '../tenant-user/tenant-user.service';

import { AuthTenantDto } from './dto/auth-tenant.dto';
import { SwitchTenantResponseDto } from './dto/switch-tenant-response.dto';

const STANDARD_OIDC_SCOPES = [
  'openid',
  'profile',
  'email',
  'tenant',
  'offline_access',
];

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  public constructor(
    private readonly tenantUsers: TenantUserService,
    private readonly tenants: TenantRepository,
    private readonly roleScopes: RoleScopeRepository,
    private readonly oidcProvider: OidcProviderService,
    private readonly oidcConfig: OidcConfigService,
    private readonly accountSessions: OidcAccountSessionRepository,
    private readonly domainAudit: DomainAuditService,
  ) {}

  public async listTenants(auth: AuthContext): Promise<AuthTenantDto[]> {
    this.assertUserToken(auth);

    const { externalUserId } = await this.resolveExternalIdentity(auth);

    const memberships =
      await this.tenantUsers.findActiveByExternalUserId(externalUserId);

    // The membership query inner-joins non-deleted tenants, so `tenant` is
    // always present here.
    return memberships.map((membership) => ({
      id: membership.tenant.id,
      name: membership.tenant.name,
      slug: membership.tenant.slug,
      status: membership.tenant.status,
      role: membership.role,
    }));
  }

  public async switchTenant(
    auth: AuthContext,
    targetTenantId: string,
  ): Promise<SwitchTenantResponseDto> {
    this.assertUserToken(auth);

    if (!auth.clientId) {
      throw new ForbiddenException(
        'Token is missing client_id; cannot switch tenant',
      );
    }

    const { current, externalUserId } =
      await this.resolveExternalIdentity(auth);

    const platformOperator =
      current?.status === TenantUserStatus.ACTIVE &&
      current.isPlatformOperator &&
      auth.roles.includes(PLATFORM_ADMIN_ROLE);

    const target = await this.tenantUsers.findByTenantAndExternalUserId(
      targetTenantId,
      externalUserId,
    );

    if (
      !platformOperator &&
      (!target || target.status !== TenantUserStatus.ACTIVE)
    ) {
      throw new TenantAccessDeniedException(
        'User is not an active member of the target tenant',
        {
          requiredTenantId: targetTenantId,
          tokenTenantId: current?.tenantId ?? auth.tenantId,
        },
      );
    }

    // Membership alone is not enough: every request scoped to a suspended or
    // deactivated tenant is rejected by the status guard, so minting a token
    // for one would strand the caller in a context where nothing works.
    // Same shared policy the guard enforces, applied up front.
    assertTenantActive(await this.tenants.findById(targetTenantId));

    // oidc-provider adapters key AccessToken by model id (`jti`), not the
    // raw JWT string returned to clients.
    const provider = this.oidcProvider.getProvider();
    const existingAccessToken = auth.jti
      ? await provider.AccessToken.find(auth.jti)
      : undefined;
    const previousGrantId = existingAccessToken?.grantId ?? auth.oidcGrantId;

    if (platformOperator && current) {
      const sessionUid = auth.oidcSessionUid;

      if (!sessionUid || !previousGrantId) {
        throw new ForbiddenException('An active browser session is required');
      }

      const issued = await this.issueTokensForMembership(
        auth.clientId,
        { ...current, tenantId: targetTenantId },
        { sessionUid, platformTenantId: targetTenantId },
      );
      let bound: boolean;

      try {
        bound = await this.accountSessions.bindPlatformTenant(
          sessionUid,
          current.id,
          auth.clientId,
          previousGrantId,
          issued.grantId,
          targetTenantId,
        );
      } catch (error) {
        await this.revokeGrant(issued.grantId);
        throw error;
      }

      if (!bound) {
        await this.revokeGrant(issued.grantId);
        throw new ForbiddenException('The browser session has changed');
      }

      await this.revokeGrant(previousGrantId);
      await this.domainAudit.emit({
        tenantId: targetTenantId,
        action: AuditAction.TOKEN_GRANT,
        resourceType: 'oidc_grant',
        resourceId: issued.grantId,
        metadata: {
          from_tenant_id: auth.tenantId,
          to_tenant_id: targetTenantId,
        },
      });

      return SwitchTenantResponseDto.from(
        issued.accessToken,
        issued.refreshToken,
        'Bearer',
        this.oidcConfig.getConfig().accessTokenTtlSeconds,
      );
    }

    if (!target) {
      throw new ForbiddenException('Target membership is missing');
    }

    const recoverPlatformSession =
      auth.roles.includes(PLATFORM_ADMIN_ROLE) &&
      auth.oidcSessionUid &&
      previousGrantId;
    const issued = await this.issueTokensForMembership(auth.clientId, target, {
      sessionUid: auth.oidcSessionUid,
      ignorePlatformTenant: Boolean(recoverPlatformSession),
    });

    if (recoverPlatformSession && auth.oidcSessionUid && previousGrantId) {
      let bound: boolean;
      try {
        bound = await this.accountSessions.bindMembershipTenant(
          auth.oidcSessionUid,
          auth.sub,
          target.id,
          auth.clientId,
          previousGrantId,
          issued.grantId,
        );
      } catch (error) {
        await this.revokeGrant(issued.grantId);
        throw error;
      }
      if (!bound) {
        await this.revokeGrant(issued.grantId);
        throw new ForbiddenException('The browser session has changed');
      }
    } else {
      if (previousGrantId && previousGrantId !== issued.grantId) {
        await this.revokeGrant(previousGrantId);
      }
      await this.accountSessions.rebindSessionsToAccount(
        auth.sub,
        target.id,
        auth.clientId,
        issued.grantId,
      );
      if (auth.sub !== target.id) {
        await this.accountSessions.deleteAllForAccount(auth.sub);
      }
    }

    await this.domainAudit.emit({
      tenantId: target.tenantId,
      action: AuditAction.TOKEN_GRANT,
      resourceType: 'oidc_grant',
      resourceId: issued.grantId,
      metadata: {
        from_tenant_id: current?.tenantId ?? auth.tenantId,
        to_tenant_id: target.tenantId,
      },
    });

    this.logger.log(
      `Switched tenant context for ${externalUserId} from ${current?.tenantId ?? auth.tenantId ?? 'unknown'} to ${target.tenantId}`,
    );

    return SwitchTenantResponseDto.from(
      issued.accessToken,
      issued.refreshToken,
      'Bearer',
      this.oidcConfig.getConfig().accessTokenTtlSeconds,
    );
  }

  private assertUserToken(auth: AuthContext): void {
    if (auth.tokenType !== 'user') {
      throw new ForbiddenException(
        'Machine clients cannot switch tenants; each client_id is bound to one tenant',
      );
    }
  }

  private async resolveExternalIdentity(
    auth: AuthContext,
  ): Promise<{ current?: TenantUser; externalUserId: string }> {
    let current: TenantUser | undefined;

    try {
      current = await this.tenantUsers.findById(auth.sub);
    } catch (error) {
      if (!(error instanceof NotFoundException)) {
        throw error;
      }
    }

    if (current) {
      if (!current.externalUserId) {
        throw new ForbiddenException(
          'Token subject is not linked to an external identity',
        );
      }

      return { current, externalUserId: current.externalUserId };
    }

    if (auth.externalUserId) {
      return { externalUserId: auth.externalUserId };
    }

    throw new ForbiddenException(
      'Token subject is not linked to an external identity',
    );
  }

  private async issueTokensForMembership(
    clientId: string,
    membership: TenantUser,
    options: {
      sessionUid?: string;
      platformTenantId?: string;
      ignorePlatformTenant?: boolean;
    } = {},
  ): Promise<{ accessToken: string; refreshToken: string; grantId: string }> {
    const provider = this.oidcProvider.getProvider();
    const { audience } = this.oidcConfig.getConfig();
    const client = await provider.Client.find(clientId);

    if (!client) {
      throw new ForbiddenException(`OAuth client not found: ${clientId}`);
    }

    // Pass tenantId so tenant_role_scope overrides apply on switch.
    const roleScopes = await this.roleScopes.findScopesForRole(
      membership.role,
      membership.tenantId,
    );
    const resourceScope = roleScopes.join(' ');
    const oidcScope = [...STANDARD_OIDC_SCOPES, ...roleScopes].join(' ');

    const grant = new provider.Grant({
      clientId,
      accountId: membership.id,
    });
    grant.addOIDCScope(oidcScope);

    if (resourceScope.length > 0) {
      grant.addResourceScope(audience, resourceScope);
    }

    const grantId = await grant.save();

    try {
      const accessTokenModel = new provider.AccessToken({
        accountId: membership.id,
        client,
        grantId,
        gty: 'authorization_code',
        scope: resourceScope.length > 0 ? resourceScope : oidcScope,
        expiresWithSession: false,
        resource: audience,
        sessionUid: options.sessionUid,
        resourceServer: new provider.ResourceServer(audience, {
          audience,
          accessTokenFormat: 'jwt',
          jwt: { sign: { alg: 'RS256' } },
          scope: resourceScope.length > 0 ? resourceScope : oidcScope,
        }),
      });
      if (options.platformTenantId) {
        (
          accessTokenModel as typeof accessTokenModel & {
            platformTenantId: string;
          }
        ).platformTenantId = options.platformTenantId;
      }
      if (options.ignorePlatformTenant) {
        (
          accessTokenModel as typeof accessTokenModel & {
            ignorePlatformTenant: boolean;
          }
        ).ignorePlatformTenant = true;
      }
      const accessToken = await accessTokenModel.save();

      const refreshTokenModel = new provider.RefreshToken({
        client,
        accountId: membership.id,
        grantId,
        gty: 'authorization_code',
        scope: oidcScope,
        expiresWithSession: false,
        rotations: 0,
        resource: audience,
        sessionUid: options.sessionUid,
      });
      const refreshToken = await refreshTokenModel.save();

      return { accessToken, refreshToken, grantId };
    } catch (error) {
      await this.revokeGrant(grantId);
      throw error;
    }
  }

  private async revokeGrant(grantId: string): Promise<void> {
    const provider = this.oidcProvider.getProvider();
    const grant = await provider.Grant.find(grantId);

    await grant?.destroy();
    await provider.AccessToken.revokeByGrantId(grantId);
    await provider.RefreshToken.revokeByGrantId(grantId);
    await this.accountSessions.deletePlatformGrant(grantId);
  }
}
