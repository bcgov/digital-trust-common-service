import { JOB_QUEUES } from '@app/pg-boss';
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';

import { JobsService, SafeJobFailure } from '../../jobs/jobs.service';
import { CredentialState } from '../credential.entity';
import { CredentialRepository } from '../credential.repository';

import { CredentialIssuanceHandler } from './credential-issuance-handler';

export const CREDENTIAL_ISSUANCE_HANDLERS = Symbol(
  'CREDENTIAL_ISSUANCE_HANDLERS',
);

export interface CredentialIssuanceJobData {
  tenantId: string;
  credentialId: string;
}

@Injectable()
export class CredentialIssuanceWorker implements OnModuleInit {
  private readonly logger = new Logger(CredentialIssuanceWorker.name);

  public constructor(
    private readonly jobs: JobsService,
    private readonly config: ConfigService,
    private readonly credentials: CredentialRepository,
    @Inject(CREDENTIAL_ISSUANCE_HANDLERS)
    private readonly handlers: CredentialIssuanceHandler[],
  ) {}

  public async onModuleInit(): Promise<void> {
    await this.jobs.registerWorker<CredentialIssuanceJobData>(
      JOB_QUEUES.CREDENTIAL_ISSUANCE,
      async (job) => this.process(job.data),
      {
        enabled:
          this.config.get<string>('PG_BOSS_WORKERS_ENABLED', 'true') !==
          'false',
      },
    );
  }

  public async process(data: CredentialIssuanceJobData): Promise<void> {
    if (!isUUID(data?.tenantId) || !isUUID(data?.credentialId)) {
      throw new SafeJobFailure('Invalid credential issuance job');
    }
    const credential = await this.credentials.findByIdForTenant(
      data.credentialId,
      data.tenantId,
    );
    if (!credential) {
      throw new SafeJobFailure('Issued credential was not found for tenant');
    }
    if (
      credential.state !== CredentialState.ISSUED &&
      credential.state !== CredentialState.REVOKED
    ) {
      throw new SafeJobFailure('Credential is not issued');
    }
    const handler = this.handlers.find(
      (candidate) => candidate.format === credential.format,
    );
    if (!handler) {
      this.logger.debug(
        { credential_id: credential.id, format: credential.format },
        'No issuance handler is registered; exchange retained',
      );
      return;
    }
    await handler.handle(credential);
  }
}
