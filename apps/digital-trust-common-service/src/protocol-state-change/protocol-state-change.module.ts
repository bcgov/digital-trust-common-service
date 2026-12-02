import { Module } from '@nestjs/common';

import { AuditLogModule } from '../audit-log/audit-log.module';
import { ConnectionModule } from '../connection/connection.module';
import { CredentialModule } from '../credential/credential.module';
import { CredentialIssuanceModule } from '../credential/issuance-handler/credential-issuance.module';
import { OperationModule } from '../operation/operation.module';

import { ProtocolStateChangeService } from './protocol-state-change.service';
import { ProtocolStateChangeWorker } from './protocol-state-change.worker';

@Module({
  imports: [
    AuditLogModule,
    ConnectionModule,
    CredentialModule,
    CredentialIssuanceModule,
    OperationModule,
  ],
  providers: [ProtocolStateChangeWorker, ProtocolStateChangeService],
  exports: [ProtocolStateChangeWorker, ProtocolStateChangeService],
})
export class ProtocolStateChangeModule {}
