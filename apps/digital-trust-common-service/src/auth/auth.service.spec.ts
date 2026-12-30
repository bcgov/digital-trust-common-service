jest.mock('argon2', () => ({
  hash: jest.fn(),
  verify: jest.fn(),
  argon2i: 'argon2i',
}));
jest.mock('jose', () => ({}));
jest.mock('oidc-provider', () => ({ default: class FakeProvider {} }));

import { TenantAccessDeniedException, type AuthContext } from '@app/auth';
import { OidcConfigService, OidcProviderService } from '@app/oidc';
import { OidcAccountSessionRepository } from '@app/oidc/sessions';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import { DomainAuditService } from '../audit-log/domain-audit.service';
import { RoleScopeRepository } from '../role-scope/role-scope.repository';
import { TenantNotActiveException } from '../tenant/tenant-not-active.exception';
import { TenantStatus } from '../tenant/tenant.entity';
import { TenantRepository } from '../tenant/tenant.repository';
import {
  TenantUser,
  TenantUserRole,
  TenantUserStatus,
} from '../tenant-user/tenant-user.entity';
import { TenantUserService } from '../tenant-user/tenant-user.service';

import { AuthService } from './auth.service';

describe('AuthService', () => {
  let service: AuthService;
  let tenantUsers: {
    findById: jest.Mock;
    findByTenantAndExternalUserId: jest.Mock;
    findActiveByExternalUserId: jest.Mock;
  };
  let roleScopes: { findScopesForRole: jest.Mock };
  let accountSessions: {
    rebindSessionsToAccount: jest.Mock;
    deleteAllForAccount: jest.Mock;
    bindMembershipTenant: jest.Mock;
    deletePlatformGrant: jest.Mock;
  };
  let domainAudit: { emit: jest.Mock };
  let tenantRepo: { findById: jest.Mock };
  let accessTokenFind: jest.Mock;
  let grantFind: jest.Mock;
  let grantSave: jest.Mock;
  let accessTokenSave: jest.Mock;
  let refreshTokenSave: jest.Mock;
  let revokeAccessByGrantId: jest.Mock;
  let revokeRefreshByGrantId: jest.Mock;
  let grantDestroy: jest.Mock;
  let grantAddOidcScope: jest.Mock;
  let grantAddResourceScope: jest.Mock;
  let resourceServer: jest.Mock;
  let clientFind: jest.Mock;

  const currentUser: TenantUser = {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    externalUserId: 'keycloak-sub',
    email: 'user@example.com',
    displayName: 'User',
    role: TenantUserRole.MEMBER,
    status: TenantUserStatus.ACTIVE,
    tenant: undefined as unknown as TenantUser['tenant'],
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };

  const targetUser: TenantUser = {
    ...currentUser,
    id: '22222222-2222-4222-8222-222222222222',
    tenantId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    role: TenantUserRole.ADMIN,
    tenant: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      name: 'Target Org',
      slug: 'target-org',
      status: TenantStatus.ACTIVE,
    } as TenantUser['tenant'],
  };

  const userAuth: AuthContext = {
    sub: currentUser.id,
    tokenType: 'user',
    clientId: 'spa-client',
    tenantId: currentUser.tenantId,
    roles: ['member'],
    scope: 'openid',
    scopes: ['openid'],
    iss: 'http://localhost:3000/oidc',
    aud: 'http://localhost:3000/oidc',
    exp: 9_999_999_999,
    iat: 1,
    jti: 'old-jti',
  };

  beforeEach(async () => {
    grantAddOidcScope = jest.fn();
    grantAddResourceScope = jest.fn();
    resourceServer = jest.fn();
    grantSave = jest.fn().mockResolvedValue('new-grant');
    grantDestroy = jest.fn().mockResolvedValue(undefined);
    accessTokenSave = jest.fn().mockResolvedValue('new-access-token');
    refreshTokenSave = jest.fn().mockResolvedValue('new-refresh-token');
    accessTokenFind = jest.fn().mockResolvedValue({ grantId: 'old-grant' });
    grantFind = jest.fn().mockResolvedValue({ destroy: grantDestroy });
    revokeAccessByGrantId = jest.fn().mockResolvedValue(undefined);
    revokeRefreshByGrantId = jest.fn().mockResolvedValue(undefined);
    clientFind = jest.fn().mockResolvedValue({ clientId: 'spa-client' });

    class FakeGrant {
      public addOIDCScope = grantAddOidcScope;
      public addResourceScope = grantAddResourceScope;
      public save = grantSave;
      public static find = grantFind;
    }

    class FakeAccessToken {
      public save = accessTokenSave;
      public static find = accessTokenFind;
      public static revokeByGrantId = revokeAccessByGrantId;
    }

    class FakeRefreshToken {
      public save = refreshTokenSave;
      public static revokeByGrantId = revokeRefreshByGrantId;
    }

    tenantUsers = {
      findById: jest.fn().mockResolvedValue(currentUser),
      findByTenantAndExternalUserId: jest.fn().mockResolvedValue(targetUser),
      findActiveByExternalUserId: jest.fn().mockResolvedValue([
        {
          ...currentUser,
          tenant: {
            id: currentUser.tenantId,
            name: 'A',
            slug: 'a',
            status: TenantStatus.ACTIVE,
          },
        },
        targetUser,
      ]),
    };
    roleScopes = {
      findScopesForRole: jest.fn().mockResolvedValue(['credentials:offer']),
    };
    accountSessions = {
      rebindSessionsToAccount: jest.fn().mockResolvedValue(undefined),
      deleteAllForAccount: jest.fn().mockResolvedValue([]),
      bindMembershipTenant: jest.fn().mockResolvedValue(true),
      deletePlatformGrant: jest.fn().mockResolvedValue(undefined),
    };
    domainAudit = { emit: jest.fn().mockResolvedValue(undefined) };
    tenantRepo = {
      findById: jest.fn().mockResolvedValue({
        id: targetUser.tenantId,
        status: TenantStatus.ACTIVE,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: TenantUserService, useValue: tenantUsers },
        { provide: RoleScopeRepository, useValue: roleScopes },
        {
          provide: OidcProviderService,
          useValue: {
            getProvider: () => ({
              Grant: FakeGrant,
              AccessToken: FakeAccessToken,
              ResourceServer: resourceServer,
              RefreshToken: FakeRefreshToken,
              Client: { find: clientFind },
            }),
          },
        },
        {
          provide: OidcConfigService,
          useValue: {
            getConfig: () => ({
              issuer: 'http://localhost:3000/oidc',
              audience: 'https://digital-trust-common-service',
              accessTokenTtlSeconds: 300,
            }),
          },
        },
        { provide: OidcAccountSessionRepository, useValue: accountSessions },
        { provide: DomainAuditService, useValue: domainAudit },
        { provide: TenantRepository, useValue: tenantRepo },
      ],
    }).compile();

    service = module.get(AuthService);
  });

  it('lists active memberships for the current user', async () => {
    const result = await service.listTenants(userAuth);

    expect(tenantUsers.findActiveByExternalUserId).toHaveBeenCalledWith(
      'keycloak-sub',
    );
    expect(result).toEqual([
      {
        id: currentUser.tenantId,
        name: 'A',
        slug: 'a',
        status: TenantStatus.ACTIVE,
        role: TenantUserRole.MEMBER,
      },
      {
        id: targetUser.tenantId,
        name: 'Target Org',
        slug: 'target-org',
        status: TenantStatus.ACTIVE,
        role: TenantUserRole.ADMIN,
      },
    ]);
  });

  it('lists memberships from the signed identity after the current row is deleted', async () => {
    tenantUsers.findById.mockRejectedValue(new NotFoundException());

    const result = await service.listTenants({
      ...userAuth,
      externalUserId: 'keycloak-sub',
    });

    expect(tenantUsers.findActiveByExternalUserId).toHaveBeenCalledWith(
      'keycloak-sub',
    );
    expect(result).toHaveLength(2);
  });

  it('rejects listTenants when the subject has no external identity', async () => {
    tenantUsers.findById.mockResolvedValue({
      ...currentUser,
      externalUserId: null,
    });

    await expect(service.listTenants(userAuth)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('rejects machine clients', async () => {
    await expect(
      service.listTenants({ ...userAuth, tokenType: 'client' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects switch when the token has no client_id', async () => {
    await expect(
      service.switchTenant(
        { ...userAuth, clientId: null },
        targetUser.tenantId,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects switch when the subject has no external identity', async () => {
    tenantUsers.findById.mockResolvedValue({
      ...currentUser,
      externalUserId: null,
    });

    await expect(
      service.switchTenant(userAuth, targetUser.tenantId),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects switch when the oauth client is unknown', async () => {
    clientFind.mockResolvedValue(undefined);

    await expect(
      service.switchTenant(userAuth, targetUser.tenantId),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects switch when the user is not an active member of the target', async () => {
    tenantUsers.findByTenantAndExternalUserId.mockResolvedValue(null);

    await expect(
      service.switchTenant(userAuth, targetUser.tenantId),
    ).rejects.toThrow(TenantAccessDeniedException);
  });

  it('rejects disabled memberships', async () => {
    tenantUsers.findByTenantAndExternalUserId.mockResolvedValue({
      ...targetUser,
      status: TenantUserStatus.DISABLED,
    });

    await expect(
      service.switchTenant(userAuth, targetUser.tenantId),
    ).rejects.toThrow(TenantAccessDeniedException);
  });

  it('rejects switch when the target tenant is not active', async () => {
    tenantRepo.findById.mockResolvedValue({
      id: targetUser.tenantId,
      status: TenantStatus.SUSPENDED,
    });

    await expect(
      service.switchTenant(userAuth, targetUser.tenantId),
    ).rejects.toThrow(TenantNotActiveException);
  });

  it('rejects switch when the target tenant is soft-deleted or missing', async () => {
    tenantRepo.findById.mockResolvedValue(null);

    await expect(
      service.switchTenant(userAuth, targetUser.tenantId),
    ).rejects.toThrow(TenantNotActiveException);
  });

  it('issues a new grant, revokes the previous one, and rebinds the session', async () => {
    const result = await service.switchTenant(userAuth, targetUser.tenantId);

    expect(result).toEqual({
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
      tokenType: 'Bearer',
      expiresIn: 300,
    });
    expect(roleScopes.findScopesForRole).toHaveBeenCalledWith(
      targetUser.role,
      targetUser.tenantId,
    );
    expect(accessTokenFind).toHaveBeenCalledWith('old-jti');
    expect(resourceServer).toHaveBeenCalledWith(
      'https://digital-trust-common-service',
      {
        audience: 'https://digital-trust-common-service',
        accessTokenFormat: 'jwt',
        jwt: { sign: { alg: 'RS256' } },
        scope: 'credentials:offer',
      },
    );
    expect(grantSave).toHaveBeenCalled();
    expect(grantDestroy).toHaveBeenCalled();
    expect(revokeAccessByGrantId).toHaveBeenCalledWith('old-grant');
    expect(accountSessions.rebindSessionsToAccount).toHaveBeenCalledWith(
      currentUser.id,
      targetUser.id,
      'spa-client',
      'new-grant',
    );
    expect(accountSessions.deleteAllForAccount).toHaveBeenCalledWith(
      currentUser.id,
    );
    expect(domainAudit.emit).toHaveBeenCalled();
  });

  it('switches from a deleted membership using the signed identity claim', async () => {
    tenantUsers.findById.mockRejectedValue(new NotFoundException());

    await service.switchTenant(
      { ...userAuth, externalUserId: 'keycloak-sub' },
      targetUser.tenantId,
    );

    expect(tenantUsers.findByTenantAndExternalUserId).toHaveBeenCalledWith(
      targetUser.tenantId,
      'keycloak-sub',
    );
    expect(accountSessions.rebindSessionsToAccount).toHaveBeenCalledWith(
      userAuth.sub,
      targetUser.id,
      'spa-client',
      'new-grant',
    );
    expect(accountSessions.deleteAllForAccount).toHaveBeenCalledWith(
      userAuth.sub,
    );
  });

  it('does not wipe the account when rotating within the same tenant', async () => {
    tenantUsers.findByTenantAndExternalUserId.mockResolvedValue(currentUser);

    await service.switchTenant(userAuth, currentUser.tenantId);

    expect(accountSessions.deleteAllForAccount).not.toHaveBeenCalled();
    expect(accountSessions.rebindSessionsToAccount).toHaveBeenCalledWith(
      currentUser.id,
      currentUser.id,
      'spa-client',
      'new-grant',
    );
  });

  it.each([false, 'error'] as const)(
    'revokes only the new grant when demoted session rebinding fails: %s',
    async (failure) => {
      if (failure === 'error') {
        accountSessions.bindMembershipTenant.mockRejectedValue(
          new Error('transaction failed'),
        );
      } else {
        accountSessions.bindMembershipTenant.mockResolvedValue(false);
      }

      await expect(
        service.switchTenant(
          {
            ...userAuth,
            roles: ['member', 'platform-admin'],
            oidcSessionUid: 'session-1',
          },
          targetUser.tenantId,
        ),
      ).rejects.toThrow();

      expect(grantFind).toHaveBeenCalledWith('new-grant');
      expect(grantFind).not.toHaveBeenCalledWith('old-grant');
      expect(revokeAccessByGrantId).toHaveBeenCalledWith('new-grant');
      expect(revokeRefreshByGrantId).toHaveBeenCalledWith('new-grant');
      expect(accountSessions.deleteAllForAccount).not.toHaveBeenCalled();
    },
  );

  it.each(['access', 'refresh'] as const)(
    'revokes the new grant when %s token issuance fails',
    async (tokenType) => {
      const failingSave =
        tokenType === 'access' ? accessTokenSave : refreshTokenSave;
      failingSave.mockRejectedValue(new Error('issuance failed'));

      await expect(
        service.switchTenant(userAuth, targetUser.tenantId),
      ).rejects.toThrow('issuance failed');

      expect(grantFind).toHaveBeenCalledWith('new-grant');
      expect(grantFind).not.toHaveBeenCalledWith('old-grant');
      expect(revokeAccessByGrantId).toHaveBeenCalledWith('new-grant');
      expect(revokeRefreshByGrantId).toHaveBeenCalledWith('new-grant');
      expect(accountSessions.rebindSessionsToAccount).not.toHaveBeenCalled();
    },
  );
});
