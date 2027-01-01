import { CredentialExchangeState } from '@app/credential-ports';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';

import { CredentialRepository } from '../credential/credential.repository';
import {
  AbandonedCleanupResult,
  CredentialIssuanceHandler,
} from '../credential/issuance-handler/credential-issuance-handler';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { JobsService, SafeJobFailure } from '../jobs/jobs.service';

import { CredentialExchangeCleanupWorker } from './credential-exchange-cleanup.worker';
import {
  CredentialExchange,
  ExchangeCleanupState,
} from './credential-exchange.entity';
import { CredentialExchangeRepository } from './credential-exchange.repository';

describe('CredentialExchangeCleanupWorker', () => {
  const tenantId = '123e4567-e89b-12d3-a456-426614174001';
  const connectorId = '123e4567-e89b-12d3-a456-426614174002';
  const exchangeId = '123e4567-e89b-12d3-a456-426614174003';
  const externalId = 'remote-exchange';
  const exchange = Object.assign(new CredentialExchange(), {
    id: exchangeId,
    tenantId,
    connectorId,
    externalId,
    role: 'issuer',
    protocol: 'didcomm-v1',
    format: CredentialDefinitionFormat.ANONCREDS,
    cleanupState: ExchangeCleanupState.PENDING,
  });
  const credential = {
    id: 'credential',
    connectorId,
    externalId,
    exchangeId,
    state: 'issued',
    format: CredentialDefinitionFormat.ANONCREDS,
  };
  const job = {
    tenantId,
    connectorId,
    exchangeId,
    externalId,
    state: CredentialExchangeState.Done,
  };
  const findForTenant = jest.fn();
  const setCleanupState = jest.fn();
  const findByExchangeId = jest.fn();
  const handle = jest.fn();
  const cleanupAbandoned = jest.fn();
  const transaction = jest.fn();
  let worker: CredentialExchangeCleanupWorker;

  beforeEach(() => {
    jest.clearAllMocks();
    findForTenant.mockResolvedValue(exchange);
    findByExchangeId.mockResolvedValue(credential);
    handle.mockResolvedValue(undefined);
    cleanupAbandoned.mockResolvedValue(AbandonedCleanupResult.COMPLETED);
    transaction.mockImplementation(
      async (callback: (manager: object) => Promise<void>) =>
        callback({ manager: true }),
    );
    worker = new CredentialExchangeCleanupWorker(
      {} as JobsService,
      {} as ConfigService,
      {
        findForTenant,
        setCleanupState,
      } as unknown as CredentialExchangeRepository,
      { findByExchangeId } as unknown as CredentialRepository,
      [
        {
          format: CredentialDefinitionFormat.ANONCREDS,
          protocol: 'didcomm-v1',
          handle,
          cleanupAbandoned,
        },
      ],
      { transaction } as unknown as DataSource,
    );
  });

  it('validates identifiers before querying', async () => {
    await expect(
      worker.process({ ...job, tenantId: 'not-a-uuid' }),
    ).rejects.toBeInstanceOf(SafeJobFailure);
    expect(findForTenant).not.toHaveBeenCalled();
  });

  it('does nothing after cleanup has completed', async () => {
    findForTenant.mockResolvedValue({
      ...exchange,
      cleanupState: ExchangeCleanupState.COMPLETED,
    });

    await worker.process(job);

    expect(findByExchangeId).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
  });

  it('marks a pending exchange for attention when no correlated credential exists', async () => {
    findByExchangeId.mockResolvedValue(null);

    await worker.process(job);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(setCleanupState).toHaveBeenCalledWith(
      tenantId,
      connectorId,
      exchangeId,
      externalId,
      ExchangeCleanupState.ATTENTION_REQUIRED,
      { manager: true },
    );
    expect(handle).not.toHaveBeenCalled();
  });

  it('lets the abandoned handler safely clean up an exchange without a credential', async () => {
    findByExchangeId.mockResolvedValue(null);

    await worker.process({ ...job, state: CredentialExchangeState.Abandoned });

    expect(cleanupAbandoned).toHaveBeenCalledWith(exchange, null);
    expect(setCleanupState).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
  });

  it('marks ambiguous abandoned cleanup for attention', async () => {
    cleanupAbandoned.mockResolvedValue(
      AbandonedCleanupResult.ATTENTION_REQUIRED,
    );

    await worker.process({ ...job, state: CredentialExchangeState.Abandoned });

    expect(setCleanupState).toHaveBeenCalledWith(
      tenantId,
      connectorId,
      exchangeId,
      externalId,
      ExchangeCleanupState.ATTENTION_REQUIRED,
      { manager: true },
    );
    expect(handle).not.toHaveBeenCalled();
  });

  it('leaves a deferred abandoned exchange pending for a later observation', async () => {
    cleanupAbandoned.mockResolvedValue(AbandonedCleanupResult.DEFERRED);

    await worker.process({ ...job, state: CredentialExchangeState.Abandoned });

    expect(setCleanupState).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
  });

  it('delegates done cleanup to the matching format handler', async () => {
    await worker.process(job);

    expect(findByExchangeId).toHaveBeenCalledWith(tenantId, exchangeId);
    expect(handle).toHaveBeenCalledWith(credential);
  });

  it('dispatches cleanup by the registered exchange format and protocol', async () => {
    const alternateExchange = Object.assign(new CredentialExchange(), {
      ...exchange,
      format: CredentialDefinitionFormat.SD_JWT,
      protocol: 'oid4vci',
    });
    const alternateCredential = {
      ...credential,
      format: CredentialDefinitionFormat.SD_JWT,
    };
    findForTenant.mockResolvedValue(alternateExchange);
    findByExchangeId.mockResolvedValue(alternateCredential);
    worker = new CredentialExchangeCleanupWorker(
      {} as JobsService,
      {} as ConfigService,
      {
        findForTenant,
        setCleanupState,
      } as unknown as CredentialExchangeRepository,
      { findByExchangeId } as unknown as CredentialRepository,
      [
        {
          format: CredentialDefinitionFormat.SD_JWT,
          protocol: 'oid4vci',
          handle,
          cleanupAbandoned,
        },
      ],
      { transaction } as unknown as DataSource,
    );

    await worker.process(job);

    expect(handle).toHaveBeenCalledWith(alternateCredential);
  });

  it('refuses a credential with changed exchange correlation', async () => {
    findByExchangeId.mockResolvedValue({
      ...credential,
      externalId: 'different-remote-exchange',
    });

    await expect(worker.process(job)).rejects.toBeInstanceOf(SafeJobFailure);
    expect(handle).not.toHaveBeenCalled();
  });

  it('marks a cleanup job for attention when no strategy is registered', async () => {
    worker = new CredentialExchangeCleanupWorker(
      {} as JobsService,
      {} as ConfigService,
      {
        findForTenant,
        setCleanupState,
      } as unknown as CredentialExchangeRepository,
      { findByExchangeId } as unknown as CredentialRepository,
      [] as CredentialIssuanceHandler[],
      { transaction } as unknown as DataSource,
    );

    await worker.process(job);

    expect(setCleanupState).toHaveBeenCalledWith(
      tenantId,
      connectorId,
      exchangeId,
      externalId,
      ExchangeCleanupState.ATTENTION_REQUIRED,
      { manager: true },
    );
    expect(handle).not.toHaveBeenCalled();
  });
});
