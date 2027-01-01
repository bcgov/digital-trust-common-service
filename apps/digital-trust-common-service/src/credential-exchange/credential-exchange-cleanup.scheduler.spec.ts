import { CredentialExchangeState } from '@app/credential-ports';
import { JOB_QUEUES } from '@app/pg-boss';
import { EntityManager } from 'typeorm';

import { CredentialIssuanceHandler } from '../credential/issuance-handler/credential-issuance-handler';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { JobsService } from '../jobs/jobs.service';

import { CredentialExchangeCleanupScheduler } from './credential-exchange-cleanup.scheduler';
import {
  CredentialExchange,
  ExchangeCleanupState,
} from './credential-exchange.entity';
import { CredentialExchangeRepository } from './credential-exchange.repository';

describe('CredentialExchangeCleanupScheduler', () => {
  const tenantId = 'tenant';
  const connectorId = 'connector';
  const externalId = 'remote';
  const exchangeId = 'local';
  const manager = {} as EntityManager;
  const findForCleanup = jest.fn();
  const save = jest.fn();
  const sendInTransaction = jest.fn();
  let scheduler: CredentialExchangeCleanupScheduler;

  beforeEach(() => {
    jest.clearAllMocks();
    findForCleanup.mockResolvedValue(
      Object.assign(new CredentialExchange(), {
        id: exchangeId,
        format: CredentialDefinitionFormat.ANONCREDS,
        protocol: 'didcomm-v1',
        cleanupState: null,
      }),
    );
    save.mockResolvedValue(undefined);
    sendInTransaction.mockResolvedValue('job-id');
    scheduler = new CredentialExchangeCleanupScheduler(
      { findForCleanup, save } as unknown as CredentialExchangeRepository,
      { sendInTransaction } as unknown as JobsService,
      [
        {
          format: CredentialDefinitionFormat.ANONCREDS,
          protocol: 'didcomm-v1',
        },
      ] as unknown as CredentialIssuanceHandler[],
    );
  });

  it.each([CredentialExchangeState.Done, CredentialExchangeState.Abandoned])(
    'queues terminal state %s within the caller transaction',
    async (state) => {
      await scheduler.schedule(
        tenantId,
        connectorId,
        externalId,
        state,
        manager,
        exchangeId,
      );

      expect(findForCleanup).toHaveBeenCalledWith(
        tenantId,
        connectorId,
        externalId,
        manager,
        exchangeId,
      );
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ cleanupState: ExchangeCleanupState.PENDING }),
        manager,
      );
      expect(sendInTransaction).toHaveBeenCalledWith(
        manager,
        JOB_QUEUES.CREDENTIAL_EXCHANGE_CLEANUP,
        {
          tenantId,
          connectorId,
          exchangeId,
          externalId,
          state,
        },
        { singletonKey: exchangeId },
      );
    },
  );

  it('does not queue nonterminal states', async () => {
    await scheduler.schedule(
      tenantId,
      connectorId,
      externalId,
      CredentialExchangeState.CredentialIssued,
      manager,
      exchangeId,
    );

    expect(findForCleanup).not.toHaveBeenCalled();
    expect(sendInTransaction).not.toHaveBeenCalled();
  });

  it('does not automatically retry an exchange requiring attention', async () => {
    findForCleanup.mockResolvedValue(
      Object.assign(new CredentialExchange(), {
        id: exchangeId,
        cleanupState: ExchangeCleanupState.ATTENTION_REQUIRED,
      }),
    );

    await scheduler.schedule(
      tenantId,
      connectorId,
      externalId,
      CredentialExchangeState.Abandoned,
      manager,
      exchangeId,
    );

    expect(save).not.toHaveBeenCalled();
    expect(sendInTransaction).not.toHaveBeenCalled();
  });

  it('does not queue an exchange without a matching cleanup handler', async () => {
    findForCleanup.mockResolvedValue(
      Object.assign(new CredentialExchange(), {
        id: exchangeId,
        format: CredentialDefinitionFormat.SD_JWT,
        protocol: 'didcomm-v1',
        cleanupState: null,
      }),
    );

    await scheduler.schedule(
      tenantId,
      connectorId,
      externalId,
      CredentialExchangeState.Abandoned,
      manager,
      exchangeId,
    );

    expect(save).not.toHaveBeenCalled();
    expect(sendInTransaction).not.toHaveBeenCalled();
  });
});
