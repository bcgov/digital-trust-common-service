import { AuthModule } from '@app/auth';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdapterRegistryModule } from '../adapter-registry/adapter-registry.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { JobsModule } from '../jobs/jobs.module';
import { OperationModule } from '../operation/operation.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { TenantStatusModule } from '../tenant/tenant-status.module';

import { ConnectionController } from './connection.controller';
import { Connection } from './connection.entity';
import { ConnectionRepository } from './connection.repository';
import { ConnectionService } from './connection.service';
import { OobInvitationDecoder } from './invitation/decoders/oob-invitation.decoder';
import { INVITATION_DECODERS } from './invitation/invitation-decoder';
import { InvitationDecoderRegistry } from './invitation/invitation-decoder.registry';
import { ShortInvitationController } from './invitation/short-invitation.controller';
import { ShortInvitationService } from './invitation/short-invitation.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Connection]),
    AdapterRegistryModule,
    AuditLogModule,
    AuthModule,
    OperationModule,
    JobsModule,
    TenantStatusModule,
    RateLimitModule,
  ],
  controllers: [ConnectionController, ShortInvitationController],
  providers: [
    ConnectionService,
    ConnectionRepository,
    ShortInvitationService,
    InvitationDecoderRegistry,
    OobInvitationDecoder,
    {
      provide: INVITATION_DECODERS,
      useFactory: (oob: OobInvitationDecoder) => [oob],
      inject: [OobInvitationDecoder],
    },
  ],
  exports: [ConnectionService, ConnectionRepository],
})
export class ConnectionModule {}
