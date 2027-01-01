import { Module } from '@nestjs/common';

import { AdapterRegistryModule } from '../../adapter-registry/adapter-registry.module';
import { CredentialExchangeCleanupScheduler } from '../../credential-exchange/credential-exchange-cleanup.scheduler';
import { CredentialExchangeCleanupWorker } from '../../credential-exchange/credential-exchange-cleanup.worker';
import { CredentialModule } from '../credential.module';

import { AnonCredsCredentialIssuanceHandler } from './anoncreds-credential-issuance.handler';
import {
  CREDENTIAL_ISSUANCE_HANDLERS,
  CredentialIssuanceWorker,
} from './credential-issuance.worker';

@Module({
  imports: [AdapterRegistryModule, CredentialModule],
  providers: [
    AnonCredsCredentialIssuanceHandler,
    {
      provide: CREDENTIAL_ISSUANCE_HANDLERS,
      useFactory: (anonCreds: AnonCredsCredentialIssuanceHandler) => [
        anonCreds,
      ],
      inject: [AnonCredsCredentialIssuanceHandler],
    },
    CredentialIssuanceWorker,
    CredentialExchangeCleanupScheduler,
    CredentialExchangeCleanupWorker,
  ],
  exports: [CredentialExchangeCleanupScheduler],
})
export class CredentialIssuanceModule {}
