import { DataSource } from 'typeorm';

import { parseDbLogging } from './logging.util';
import { InitialExtensions1783630501649 } from './migrations/000001_initial-extensions';
import { CreateTenantEntity1784231917556 } from './migrations/000002_create-tenant-entity';
import { CreateTenantUserEntity1784241747468 } from './migrations/000003_create-tenant-user-entity';
import { CreateCredentialDefinitionRegistry1784316680145 } from './migrations/000004_create-credential-definition-registry';
import { CreateConnectionState1784732194397 } from './migrations/000005_create-connection-state';
import { CreateOperationEntity1784242000000 } from './migrations/000006_create-operation-entity';
import { CreateAuditLogSchema1784901000002 } from './migrations/000007_create-audit-log-schema';
import { CreateOauthClient1785262142662 } from './migrations/000008_create-oauth-client';
import { CreateConnectorCredential1785262250704 } from './migrations/000009_create-connector-credential';
import { CreateIssuanceVerificationProfiles1785360000010 } from './migrations/000010_create-issuance-verification-profiles';
import { CreateCredentialRecord1785460000011 } from './migrations/000011_create-credential-record';
import { CreateOidcModel1785431598677 } from './migrations/000012_create-oidc-model';
import { CreateRoleScopes1785560000013 } from './migrations/000013_create-role-scopes';
import { CreateOidcUpstreamInteraction1786386020201 } from './migrations/000014_create-oidc-upstream-interactions';
import { AddOidcModelAccountId1786486033339 } from './migrations/000015_add-oidc-model-account-id';
import { AddOauthClientRefreshTokenTtl1786567439996 } from './migrations/000016_add-oauth-client-refresh-token-ttl';
import { BackfillOidcModelAccountId1786600000000 } from './migrations/000017_backfill-oidc-model-account-id';
import { CreateOidcUpstreamSession1786995277657 } from './migrations/000018_create-oidc-upstream-session';
import { CreateTenantRoleScope1787614243192 } from './migrations/000019_create-tenant-role-scope';
import { AddTenantApprovalStatus1787255721437 } from './migrations/000020_add-tenant-approval-status';
import { AllowInvitedTenantUser1787341200000 } from './migrations/000021_allow-invited-tenant-user';
import { AddTenantStatusLifecycleColumns1787700000000 } from './migrations/000022_add-tenant-status-lifecycle-columns';
import { AddOauthClientPublic1787900000000 } from './migrations/000023_add-oauth-client-public';
import { AddCredentialDefinitionActive1788353244312 } from './migrations/000024_add-credential-definition-active';
import { AddCredentialDefinitionActiveUniqueIndex1788885810789 } from './migrations/000025_add-credential-definition-active-unique-index';
import { CreateRateLimitHitsTable1788897010000 } from './migrations/000026_create-rate-limit-hits-table';
import { AddCredentialStateFailed1789510285355 } from './migrations/000027_add-credential-state-failed';
import { AddOperationInflightHolderActionUniqueIndex1789677721725 } from './migrations/000028_add-operation-inflight-holder-action-unique-index';
import { AddOperationInflightRevokeUniqueIndex1789751397831 } from './migrations/000029_add-operation-inflight-revoke-unique-index';
import { RemoveVerificationProfileIssuanceProfileLink1790623456139 } from './migrations/000030_remove-verification-profile-issuance-profile-link';
import { AllowNullableConnectionExternalId1790703557000 } from './migrations/000031_allow-nullable-connection-external-id';
import { AddTenantUserPlatformOperator1790900000000 } from './migrations/000032_add-tenant-user-platform-operator';
import { ExtendCredentialDefinitionRegistration1792018018010 } from './migrations/000033_extend-credential-definition-registration';
import { AddCredentialDefinitionLifecycle1792713600000 } from './migrations/000034_add-credential-definition-lifecycle';
import { BindConnectionsToConnectors1792502783893 } from './migrations/000035_bind-connections-to-connectors';
import { RemoveIssuanceProfileDerivedFields1793377253689 } from './migrations/000036_remove-issuance-profile-derived-fields';
import { ConsolidateCredentialDefinitionConnector1793383965371 } from './migrations/000037_consolidate-credential-definition-connector';
import { AddConnectorAgentLogIdHash1793385084139 } from './migrations/000038_add-connector-agent-log-id-hash';
import { AddAuditReadAction1793733978162 } from './migrations/000039_add-audit-read-action';
import { CreateAnoncredsPublicationIntent1793375200834 } from './migrations/000040_create-anoncreds-publication-intent';
import { CreateCredentialExchanges1792506949095 } from './migrations/000041_create-credential-exchanges';
import { IndexExchangeIssueOperation1792543244948 } from './migrations/000042_index-exchange-issue-operation';
import { DropRedundantExchangeIssueIndex1793375254070 } from './migrations/000043_drop-redundant-exchange-issue-index';
import { ConfigureIssuanceProfileClaims1794328787660 } from './migrations/000044_configure-issuance-profile-claims';
import { PersistOperationSteps1794928308442 } from './migrations/000045_persist-operation-steps';
import { RestoreIssuanceDeliveryDefault1795099078637 } from './migrations/000046_restore-issuance-delivery-default';
import { CreateEmailSendQuotaTable1795195920000 } from './migrations/000047_create-email-send-quota-table';
import { AddCredentialTenantCreatedIndex1796152524112 } from './migrations/000048_add-credential-tenant-created-index';
import { AddCredentialStateTimestampsCheck1796416335422 } from './migrations/000049_add-credential-state-timestamps-check';
import { AddConnectorName1796318684205 } from './migrations/000050_add-connector-name';
import { CreateCredentialRevokeIdempotency1795820001815 } from './migrations/000051_create-credential-revoke-idempotency';
import { AddCredentialRevocationRequest1796840527471 } from './migrations/000052_add-credential-revocation-request';
import { AddCredentialDefinitionIdentityColumns1797287408482 } from './migrations/000053_add-credential-definition-identity-columns';
import { CreateShortLink1797374794725 } from './migrations/000054_create-short-link';
import { CutOverCredentialDefinitionIdentities1797456127811 } from './migrations/000055_cut-over-credential-definition-identities';
import { AddCredentialExchangeCleanupState1798062588657 } from './migrations/000056_add-credential-exchange-cleanup-state';
import { buildSslConfig } from './ssl.util';

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  // The migration Job runs through this DataSource, not DatabaseModule, so it
  // needs its own wiring for DB_LOGGING — otherwise asking for `migration`
  // logging would silently do nothing where migrations actually run.
  logging: parseDbLogging(process.env.DB_LOGGING),
  entities: ['dist/**/*.entity.js'],
  migrations: [
    InitialExtensions1783630501649,
    CreateTenantEntity1784231917556,
    CreateTenantUserEntity1784241747468,
    CreateCredentialDefinitionRegistry1784316680145,
    CreateConnectionState1784732194397,
    CreateOperationEntity1784242000000,
    CreateAuditLogSchema1784901000002,
    CreateOauthClient1785262142662,
    CreateConnectorCredential1785262250704,
    CreateIssuanceVerificationProfiles1785360000010,
    CreateCredentialRecord1785460000011,
    CreateOidcModel1785431598677,
    CreateRoleScopes1785560000013,
    CreateOidcUpstreamInteraction1786386020201,
    AddOidcModelAccountId1786486033339,
    AddOauthClientRefreshTokenTtl1786567439996,
    BackfillOidcModelAccountId1786600000000,
    CreateOidcUpstreamSession1786995277657,
    CreateTenantRoleScope1787614243192,
    AddTenantApprovalStatus1787255721437,
    AllowInvitedTenantUser1787341200000,
    AddTenantStatusLifecycleColumns1787700000000,
    AddOauthClientPublic1787900000000,
    AddCredentialDefinitionActive1788353244312,
    AddCredentialDefinitionActiveUniqueIndex1788885810789,
    CreateRateLimitHitsTable1788897010000,
    AddCredentialStateFailed1789510285355,
    AddOperationInflightHolderActionUniqueIndex1789677721725,
    AddOperationInflightRevokeUniqueIndex1789751397831,
    RemoveVerificationProfileIssuanceProfileLink1790623456139,
    AllowNullableConnectionExternalId1790703557000,
    AddTenantUserPlatformOperator1790900000000,
    ExtendCredentialDefinitionRegistration1792018018010,
    AddCredentialDefinitionLifecycle1792713600000,
    CreateAnoncredsPublicationIntent1793375200834,
    RemoveIssuanceProfileDerivedFields1793377253689,
    ConsolidateCredentialDefinitionConnector1793383965371,
    AddConnectorAgentLogIdHash1793385084139,
    AddAuditReadAction1793733978162,
    BindConnectionsToConnectors1792502783893,
    CreateCredentialExchanges1792506949095,
    IndexExchangeIssueOperation1792543244948,
    ConfigureIssuanceProfileClaims1794328787660,
    PersistOperationSteps1794928308442,
    RestoreIssuanceDeliveryDefault1795099078637,
    DropRedundantExchangeIssueIndex1793375254070,
    CreateEmailSendQuotaTable1795195920000,
    AddCredentialTenantCreatedIndex1796152524112,
    AddCredentialStateTimestampsCheck1796416335422,
    AddConnectorName1796318684205,
    CreateCredentialRevokeIdempotency1795820001815,
    AddCredentialRevocationRequest1796840527471,
    AddCredentialDefinitionIdentityColumns1797287408482,
    CreateShortLink1797374794725,
    CutOverCredentialDefinitionIdentities1797456127811,
    AddCredentialExchangeCleanupState1798062588657,
  ],
  ssl: buildSslConfig(
    process.env.DB_SSL,
    process.env.DB_SSL_REJECT_UNAUTHORIZED,
    process.env.DB_SSL_CA,
  ),
});
