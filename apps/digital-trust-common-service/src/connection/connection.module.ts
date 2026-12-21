import { AuthModule } from '@app/auth';
import { OidcConfigModule } from '@app/oidc/config';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdapterRegistryModule } from '../adapter-registry/adapter-registry.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { DecoderModule } from '../common/decoder/decoder.module';
import { ShortLinkModule } from '../common/short-link/short-link.module';
import { JobsModule } from '../jobs/jobs.module';
import { OperationModule } from '../operation/operation.module';
import { RateLimitModule } from '../rate-limit/rate-limit.module';
import { TenantStatusModule } from '../tenant/tenant-status.module';

import { ConnectionController } from './connection.controller';
import { Connection } from './connection.entity';
import { ConnectionRepository } from './connection.repository';
import { ConnectionService } from './connection.service';
import { ShortInvitationController } from './invitation/short-invitation.controller';
import { ShortInvitationService } from './invitation/short-invitation.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Connection]),
    AdapterRegistryModule,
    AuditLogModule,
    AuthModule,
    DecoderModule,
    ShortLinkModule,
    OidcConfigModule,
    OperationModule,
    JobsModule,
    TenantStatusModule,
    RateLimitModule,
  ],
  controllers: [ConnectionController, ShortInvitationController],
  providers: [ConnectionService, ConnectionRepository, ShortInvitationService],
  exports: [ConnectionService, ConnectionRepository],
})
export class ConnectionModule {}
