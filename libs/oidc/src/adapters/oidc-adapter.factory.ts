import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { errors, type Adapter } from 'oidc-provider';
import type { Repository } from 'typeorm';

import { OidcModel } from '../entities/oidc-model.entity';
import {
  PLATFORM_TENANT_CONTEXT_MODEL,
  PLATFORM_TENANT_GRANT_MODEL,
  SESSION_MODEL,
} from '../oidc-account-session.repository';
import { OIDC_CLIENT_LOOKUP_PORT } from '../ports/oidc-client-lookup.port';
import type { OidcClientLookupPort } from '../ports/oidc-client-lookup.port';
import { OIDC_UPSTREAM_FEDERATION_PORT } from '../ports/oidc-upstream-federation.port';
import type { OidcUpstreamFederationPort } from '../ports/oidc-upstream-federation.port';

import { OidcClientAdapter } from './oidc-client.adapter';
import { OidcModelAdapter } from './oidc-model.adapter';

const CLIENT_MODEL_NAME = 'Client';

@Injectable()
export class OidcAdapterFactory {
  public constructor(
    @InjectRepository(OidcModel)
    private readonly oidcModelRepository: Repository<OidcModel>,
    @Inject(OIDC_CLIENT_LOOKUP_PORT)
    private readonly clientLookup: OidcClientLookupPort,
    @Inject(OIDC_UPSTREAM_FEDERATION_PORT)
    private readonly upstreamFederation: OidcUpstreamFederationPort,
  ) {}

  /**
   * Matches oidc-provider's `AdapterFactory` signature: `(name: string) => Adapter`.
   * Declared as an arrow class field so `this` stays bound when this method
   * is passed by reference into `Configuration.adapter`.
   */
  public forModel = (name: string): Adapter => {
    if (name === CLIENT_MODEL_NAME) {
      return new OidcClientAdapter(this.clientLookup);
    }

    return new OidcModelAdapter(
      name,
      this.oidcModelRepository,
    ).setUpstreamFederation(this.upstreamFederation);
  };

  public async findPlatformTenant(
    sessionUid: string,
    accountId: string,
    grantId?: string,
  ): Promise<string | undefined> {
    const binding = grantId
      ? await this.oidcModelRepository.findOne({
          where: { modelName: PLATFORM_TENANT_GRANT_MODEL, oidcId: grantId },
        })
      : undefined;
    const context = await this.oidcModelRepository.findOne({
      where: {
        modelName: PLATFORM_TENANT_CONTEXT_MODEL,
        oidcId: sessionUid,
      },
    });

    if (grantId && !binding) {
      const grant = await this.oidcModelRepository.findOne({
        where: { modelName: 'Grant', oidcId: grantId, accountId },
      });
      if (
        !grant ||
        (grant.expiresAt && grant.expiresAt.getTime() <= Date.now())
      ) {
        throw new errors.InvalidGrant('Invalid grant');
      }
    }

    if (!context) {
      if (binding) {
        throw new errors.InvalidGrant('Invalid platform tenant session');
      }
      return undefined;
    }

    const session = await this.oidcModelRepository.findOne({
      where: { modelName: SESSION_MODEL, uid: sessionUid, accountId },
    });
    const tenantId = context.payload.tenantId;

    if (
      context.accountId !== accountId ||
      !session ||
      (session.expiresAt && session.expiresAt.getTime() <= Date.now()) ||
      (context.expiresAt && context.expiresAt.getTime() <= Date.now()) ||
      typeof tenantId !== 'string' ||
      (binding &&
        ((binding.expiresAt && binding.expiresAt.getTime() <= Date.now()) ||
          binding.accountId !== accountId ||
          binding.payload.sessionUid !== sessionUid ||
          binding.payload.tenantId !== tenantId))
    ) {
      throw new errors.InvalidGrant('Invalid platform tenant session');
    }

    return tenantId;
  }
}
