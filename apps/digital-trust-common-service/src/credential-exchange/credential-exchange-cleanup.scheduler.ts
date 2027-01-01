import {
  CredentialExchangeState,
  parseAgentState,
} from '@app/credential-ports';
import { JOB_QUEUES } from '@app/pg-boss';
import { Inject, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';

import { CredentialIssuanceHandler } from '../credential/issuance-handler/credential-issuance-handler';
import { CREDENTIAL_ISSUANCE_HANDLERS } from '../credential/issuance-handler/credential-issuance.worker';
import { JobsService } from '../jobs/jobs.service';

import { ExchangeCleanupState } from './credential-exchange.entity';
import { CredentialExchangeRepository } from './credential-exchange.repository';

@Injectable()
export class CredentialExchangeCleanupScheduler {
  public constructor(
    private readonly exchanges: CredentialExchangeRepository,
    private readonly jobs: JobsService,
    @Inject(CREDENTIAL_ISSUANCE_HANDLERS)
    private readonly handlers: CredentialIssuanceHandler[],
  ) {}

  public async schedule(
    tenantId: string,
    connectorId: string,
    externalId: string,
    state: string,
    manager: EntityManager,
    exchangeId?: string,
  ): Promise<void> {
    const normalized = parseAgentState(CredentialExchangeState, state);
    if (
      normalized !== CredentialExchangeState.Done &&
      normalized !== CredentialExchangeState.Abandoned
    ) {
      return;
    }

    const exchange = await this.exchanges.findForCleanup(
      tenantId,
      connectorId,
      externalId,
      manager,
      exchangeId,
    );
    if (
      !exchange ||
      !this.handlers.some(
        (handler) =>
          handler.format === exchange.format &&
          handler.protocol === exchange.protocol,
      ) ||
      exchange.cleanupState === ExchangeCleanupState.COMPLETED ||
      exchange.cleanupState === ExchangeCleanupState.ATTENTION_REQUIRED
    ) {
      return;
    }
    if (exchange.cleanupState !== ExchangeCleanupState.PENDING) {
      exchange.cleanupState = ExchangeCleanupState.PENDING;
      await this.exchanges.save(exchange, manager);
    }
    await this.jobs.sendInTransaction(
      manager,
      JOB_QUEUES.CREDENTIAL_EXCHANGE_CLEANUP,
      {
        tenantId,
        connectorId,
        exchangeId: exchange.id,
        externalId,
        state: normalized,
      },
      { singletonKey: exchange.id },
    );
  }
}
