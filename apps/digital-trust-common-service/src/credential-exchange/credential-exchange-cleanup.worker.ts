import {
  CredentialExchangeState,
  parseAgentState,
} from '@app/credential-ports';
import { JOB_QUEUES } from '@app/pg-boss';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { DataSource } from 'typeorm';

import { CredentialState } from '../credential/credential.entity';
import { CredentialRepository } from '../credential/credential.repository';
import {
  AbandonedCleanupResult,
  CredentialIssuanceHandler,
} from '../credential/issuance-handler/credential-issuance-handler';
import { CREDENTIAL_ISSUANCE_HANDLERS } from '../credential/issuance-handler/credential-issuance.worker';
import { JobsService, SafeJobFailure } from '../jobs/jobs.service';

import { ExchangeCleanupState } from './credential-exchange.entity';
import { CredentialExchangeRepository } from './credential-exchange.repository';

export interface CredentialExchangeCleanupJobData {
  tenantId: string;
  connectorId: string;
  exchangeId: string;
  externalId: string;
  state: CredentialExchangeState.Done | CredentialExchangeState.Abandoned;
}

@Injectable()
export class CredentialExchangeCleanupWorker implements OnModuleInit {
  public constructor(
    private readonly jobs: JobsService,
    private readonly config: ConfigService,
    private readonly exchanges: CredentialExchangeRepository,
    private readonly credentials: CredentialRepository,
    @Inject(CREDENTIAL_ISSUANCE_HANDLERS)
    private readonly handlers: CredentialIssuanceHandler[],
    private readonly dataSource: DataSource,
  ) {}

  public async onModuleInit(): Promise<void> {
    await this.jobs.registerWorker<CredentialExchangeCleanupJobData>(
      JOB_QUEUES.CREDENTIAL_EXCHANGE_CLEANUP,
      async (job) => this.process(job.data),
      {
        enabled:
          this.config.get<string>('PG_BOSS_WORKERS_ENABLED', 'true') !==
          'false',
      },
    );
  }

  public async process(data: CredentialExchangeCleanupJobData): Promise<void> {
    const state =
      typeof data?.state === 'string'
        ? parseAgentState(CredentialExchangeState, data.state)
        : undefined;
    if (
      !isUUID(data?.tenantId) ||
      !isUUID(data?.connectorId) ||
      !isUUID(data?.exchangeId) ||
      typeof data?.externalId !== 'string' ||
      data.externalId.length === 0 ||
      (state !== CredentialExchangeState.Done &&
        state !== CredentialExchangeState.Abandoned)
    ) {
      throw new SafeJobFailure('Invalid credential exchange cleanup job');
    }

    const exchange = await this.exchanges.findForTenant(
      data.tenantId,
      data.exchangeId,
    );
    if (
      !exchange ||
      exchange.connectorId !== data.connectorId ||
      exchange.externalId !== data.externalId ||
      exchange.role !== 'issuer'
    ) {
      throw new SafeJobFailure(
        'Credential exchange cleanup correlation changed',
      );
    }
    if (exchange.cleanupState === ExchangeCleanupState.COMPLETED) return;
    if (exchange.cleanupState !== ExchangeCleanupState.PENDING) return;
    const handler = this.handlers.find(
      (candidate) =>
        candidate.format === exchange.format &&
        candidate.protocol === exchange.protocol,
    );
    if (!handler) {
      await this.markAttentionRequired(data);
      return;
    }

    const credential = await this.credentials.findByExchangeId(
      data.tenantId,
      data.exchangeId,
    );
    if (state === CredentialExchangeState.Abandoned) {
      if (
        credential &&
        (credential.connectorId !== data.connectorId ||
          credential.externalId !== data.externalId ||
          credential.exchangeId !== data.exchangeId ||
          credential.format !== exchange.format)
      ) {
        throw new SafeJobFailure(
          'Credential exchange cleanup correlation changed',
        );
      }
      const cleanupResult = await handler.cleanupAbandoned(
        exchange,
        credential,
      );
      if (cleanupResult === AbandonedCleanupResult.ATTENTION_REQUIRED) {
        await this.markAttentionRequired(data);
      }
      return;
    }

    if (!credential) {
      await this.markAttentionRequired(data);
      return;
    }
    if (
      credential.connectorId !== data.connectorId ||
      credential.externalId !== data.externalId ||
      credential.exchangeId !== data.exchangeId ||
      credential.format !== exchange.format
    ) {
      throw new SafeJobFailure(
        'Credential exchange cleanup correlation changed',
      );
    }

    if (
      credential.state !== CredentialState.ISSUED &&
      credential.state !== CredentialState.REVOKED
    ) {
      throw new SafeJobFailure('Credential is not issued');
    }
    await handler.handle(credential);
  }

  private async markAttentionRequired(
    data: CredentialExchangeCleanupJobData,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.exchanges.setCleanupState(
        data.tenantId,
        data.connectorId,
        data.exchangeId,
        data.externalId,
        ExchangeCleanupState.ATTENTION_REQUIRED,
        manager,
      );
    });
  }
}
