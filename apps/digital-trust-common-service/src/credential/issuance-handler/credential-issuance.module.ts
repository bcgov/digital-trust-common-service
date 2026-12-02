import { Module } from '@nestjs/common';

import { AdapterRegistryModule } from '../../adapter-registry/adapter-registry.module';
import { TractionConnectorModule } from '../../connector/connectors/traction/traction-connector.module';
import { CredentialModule } from '../credential.module';

import { AnonCredsCredentialIssuanceHandler } from './anoncreds-credential-issuance.handler';
import {
  CREDENTIAL_ISSUANCE_HANDLERS,
  CredentialIssuanceWorker,
} from './credential-issuance.worker';

@Module({
  imports: [AdapterRegistryModule, CredentialModule, TractionConnectorModule],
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
  ],
})
export class CredentialIssuanceModule {}
