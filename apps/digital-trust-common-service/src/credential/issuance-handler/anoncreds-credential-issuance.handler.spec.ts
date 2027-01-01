import {
  BackendNotFoundError,
  CredentialExchangeState,
  CredentialFormat,
  ConnectorUnavailableError,
} from '@app/credential-ports';
import type { AnonCredsIssuanceExchange } from '@app/credential-ports';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';

import { AdapterRegistry } from '../../adapter-registry/adapter-registry.service';
import { CredentialDefinitionFormat } from '../../credential-definition/credential-definition.entity';
import {
  CredentialExchange,
  ExchangeCleanupState,
} from '../../credential-exchange/credential-exchange.entity';
import { CredentialExchangeRepository } from '../../credential-exchange/credential-exchange.repository';
import { SafeJobFailure } from '../../jobs/jobs.service';
import { Credential, CredentialState } from '../credential.entity';
import { CredentialRepository } from '../credential.repository';

import { AnonCredsCredentialIssuanceHandler } from './anoncreds-credential-issuance.handler';
import { AbandonedCleanupResult } from './credential-issuance-handler';

describe('AnonCredsCredentialIssuanceHandler', () => {
  const context = {
    tenantId: 'tenant',
    connectorId: 'connector',
    endpointUrl: 'https://traction.example.test',
    credentials: {},
  };
  const manager = {};
  const resolve = jest.fn();
  const getIssuanceExchange = jest.fn();
  const deleteExchange = jest.fn();
  const findByIdForTenant = jest.fn();
  const save = jest.fn();
  const observe = jest.fn();
  const setCleanupState = jest.fn();
  const transaction = jest.fn();
  const identifiers = {
    connector_id: 'connector',
    external_id: 'external/id',
    rev_reg_id: 'registry',
    cred_rev_id: '12',
  };
  const localExchange = (
    overrides: Partial<CredentialExchange> = {},
  ): CredentialExchange =>
    Object.assign(new CredentialExchange(), {
      id: 'local-exchange',
      tenantId: 'tenant',
      connectorId: 'connector',
      externalId: 'external/id',
      role: 'issuer',
      protocol: 'didcomm-v1',
      format: CredentialDefinitionFormat.ANONCREDS,
      state: 'abandoned',
      issueSubmission: 'not-submitted',
      cleanupState: ExchangeCleanupState.PENDING,
      ...overrides,
    });
  let handler: AnonCredsCredentialIssuanceHandler;
  let credential: Credential;
  let remote: AnonCredsIssuanceExchange;
  let persisted: Record<string, unknown> | undefined;

  beforeEach(async () => {
    jest.resetAllMocks();
    credential = Object.assign(new Credential(), {
      id: 'credential',
      tenantId: 'tenant',
      connectorId: 'connector',
      exchangeId: 'local-exchange',
      externalId: 'external/id',
      format: CredentialDefinitionFormat.ANONCREDS,
      state: CredentialState.ISSUED,
      metadata: { retained: true, revocation_request: { status: 'pending' } },
    });
    remote = {
      exchangeId: credential.externalId,
      role: 'issuer',
      state: CredentialExchangeState.Done,
      evidence: {
        kind: 'revocable',
        revRegId: 'registry',
        credRevId: '12',
      },
    };
    persisted = undefined;
    resolve.mockResolvedValue({
      adapter: {
        anonCredsIssuance: { getIssuanceExchange },
        deleteExchange,
      },
      context,
    });
    getIssuanceExchange.mockImplementation(() => Promise.resolve(remote));
    deleteExchange.mockResolvedValue(undefined);
    findByIdForTenant.mockResolvedValue(credential);
    save.mockImplementation((current: Credential) => {
      persisted = structuredClone(current.metadata);
      return Promise.resolve(current);
    });
    transaction.mockImplementation(
      async (callback: (value: object) => Promise<void>) => callback(manager),
    );
    const module = await Test.createTestingModule({
      providers: [
        AnonCredsCredentialIssuanceHandler,
        { provide: AdapterRegistry, useValue: { resolve } },
        {
          provide: CredentialRepository,
          useValue: { findByIdForTenant, save },
        },
        {
          provide: CredentialExchangeRepository,
          useValue: { observe, setCleanupState },
        },
        { provide: DataSource, useValue: { transaction } },
      ],
    }).compile();
    handler = module.get(AnonCredsCredentialIssuanceHandler);
  });

  it('durably saves identifiers before remote deletion and preserves local records and metadata', async () => {
    deleteExchange.mockImplementation(() => {
      expect(persisted).toEqual({
        retained: true,
        revocation_request: { status: 'pending' },
        _issuance: identifiers,
      });
      expect(observe).toHaveBeenCalledWith(
        'tenant',
        'connector',
        'external/id',
        'done',
        manager,
        'local-exchange',
      );
      expect(setCleanupState).toHaveBeenCalledWith(
        'tenant',
        'connector',
        'local-exchange',
        'external/id',
        ExchangeCleanupState.PENDING,
        manager,
      );
      return Promise.resolve();
    });

    await handler.handle(credential);

    expect(resolve).toHaveBeenCalledWith('tenant', CredentialFormat.AnonCreds, {
      connectorId: 'connector',
    });
    expect(getIssuanceExchange).toHaveBeenCalledWith(
      context,
      credential.externalId,
    );
    expect(findByIdForTenant).toHaveBeenCalledWith(
      credential.id,
      credential.tenantId,
      manager,
    );
    expect(deleteExchange).toHaveBeenCalledWith(context, credential.externalId);
    expect(persisted?._issuance).toEqual({
      ...identifiers,
      exchange_deleted: true,
    });
    expect(setCleanupState).toHaveBeenLastCalledWith(
      'tenant',
      'connector',
      'local-exchange',
      'external/id',
      ExchangeCleanupState.COMPLETED,
      manager,
    );
  });

  it('never deletes when the identifier save cannot commit', async () => {
    transaction.mockImplementationOnce(
      async (callback: (value: object) => Promise<void>) => {
        await callback(manager);
        throw new Error('database unavailable');
      },
    );
    await expect(handler.handle(credential)).rejects.toThrow(
      'database unavailable',
    );
    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(deleteExchange).not.toHaveBeenCalled();
  });

  it('saves identifiers but retains the exchange until the holder acknowledges', async () => {
    remote = {
      ...remote,
      state: CredentialExchangeState.CredentialIssued,
    };
    await expect(handler.handle(credential)).rejects.toThrow(
      'awaiting exchange completion',
    );
    expect(persisted?._issuance).toEqual(identifiers);
    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(deleteExchange).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled();
    expect(setCleanupState).not.toHaveBeenCalled();
  });

  it('retains an issuer exchange in a non-issued state', async () => {
    remote = { ...remote, state: CredentialExchangeState.Abandoned };

    await expect(handler.handle(credential)).rejects.toThrow(
      'Issuer exchange is not issued',
    );
    expect(save).not.toHaveBeenCalled();
    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
  });

  it('deletes an abandoned exchange when the receiver rejected it before issuance', async () => {
    remote = {
      ...remote,
      state: CredentialExchangeState.Abandoned,
      evidence: { kind: 'not-issued' },
    };

    await expect(handler.cleanupAbandoned(localExchange(), null)).resolves.toBe(
      AbandonedCleanupResult.COMPLETED,
    );

    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(deleteExchange).toHaveBeenCalledWith(context, 'external/id');
    expect(setCleanupState).toHaveBeenCalledWith(
      'tenant',
      'connector',
      'local-exchange',
      'external/id',
      ExchangeCleanupState.COMPLETED,
      manager,
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('cleans an abandoned failed local credential when no issue was submitted', async () => {
    credential.state = CredentialState.FAILED;
    remote = {
      ...remote,
      state: CredentialExchangeState.Abandoned,
      evidence: { kind: 'not-issued' },
    };

    await expect(
      handler.cleanupAbandoned(localExchange(), credential),
    ).resolves.toBe(AbandonedCleanupResult.COMPLETED);

    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(deleteExchange).toHaveBeenCalledTimes(1);
    expect(setCleanupState).toHaveBeenLastCalledWith(
      'tenant',
      'connector',
      'local-exchange',
      'external/id',
      ExchangeCleanupState.COMPLETED,
      manager,
    );
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['no credential', 'a failed credential'])(
    'completes on retry when recording a no-issuance delete failed with %s',
    async (scenario) => {
      credential.state = CredentialState.FAILED;
      const local = scenario === 'no credential' ? null : credential;
      remote = {
        ...remote,
        state: CredentialExchangeState.Abandoned,
        evidence: { kind: 'not-issued' },
      };
      setCleanupState.mockRejectedValueOnce(new Error('database unavailable'));

      await expect(
        handler.cleanupAbandoned(localExchange(), local),
      ).rejects.toThrow('database unavailable');
      getIssuanceExchange.mockRejectedValue(
        new BackendNotFoundError('missing'),
      );

      await expect(
        handler.cleanupAbandoned(localExchange(), local),
      ).resolves.toBe(AbandonedCleanupResult.COMPLETED);

      expect(deleteExchange).toHaveBeenCalledTimes(1);
      expect(setCleanupState).toHaveBeenLastCalledWith(
        'tenant',
        'connector',
        'local-exchange',
        'external/id',
        ExchangeCleanupState.COMPLETED,
        manager,
      );
      expect(save).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['issuance may have been submitted', 'uncertain', CredentialState.FAILED],
    ['the credential was issued', 'not-submitted', CredentialState.ISSUED],
  ] as const)(
    'requires attention for a missing abandoned exchange when %s',
    async (_reason, issueSubmission, state) => {
      credential.state = state;
      getIssuanceExchange.mockRejectedValue(
        new BackendNotFoundError('missing'),
      );

      await expect(
        handler.cleanupAbandoned(
          localExchange({ issueSubmission }),
          credential,
        ),
      ).resolves.toBe(AbandonedCleanupResult.ATTENTION_REQUIRED);

      expect(setCleanupState).not.toHaveBeenCalled();
    },
  );

  it('defers abandoned cleanup while the remote exchange is still active', async () => {
    remote = { ...remote, state: CredentialExchangeState.RequestReceived };

    await expect(
      handler.cleanupAbandoned(localExchange(), credential),
    ).resolves.toBe(AbandonedCleanupResult.DEFERRED);

    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(setCleanupState).not.toHaveBeenCalled();
  });

  it('persists revocation identifiers before deleting an abandoned issued credential', async () => {
    remote = { ...remote, state: CredentialExchangeState.Abandoned };
    deleteExchange.mockImplementation(() => {
      expect(persisted?._issuance).toEqual(identifiers);
      expect(setCleanupState).toHaveBeenCalledWith(
        'tenant',
        'connector',
        'local-exchange',
        'external/id',
        ExchangeCleanupState.PENDING,
        manager,
      );
      return Promise.resolve();
    });

    await expect(
      handler.cleanupAbandoned(localExchange(), credential),
    ).resolves.toBe(AbandonedCleanupResult.COMPLETED);

    expect(persisted?._issuance).toEqual({
      ...identifiers,
      exchange_deleted: true,
    });
    expect(setCleanupState).toHaveBeenLastCalledWith(
      'tenant',
      'connector',
      'local-exchange',
      'external/id',
      ExchangeCleanupState.COMPLETED,
      manager,
    );
  });

  it.each(['remote evidence', 'saved identifiers'])(
    'reconciles an abandoned-first credential before deletion using %s',
    async (source) => {
      credential.state = CredentialState.FAILED;
      credential.issuedAt = null;
      if (source === 'saved identifiers') {
        credential.metadata._issuance = identifiers;
      }
      remote = { ...remote, state: CredentialExchangeState.Abandoned };
      deleteExchange.mockImplementation(() => {
        expect(save).toHaveBeenCalledWith(
          expect.objectContaining({
            state: CredentialState.ISSUED,
            issuedAt: expect.any(Date),
            metadata: expect.objectContaining({
              _issuance: expect.objectContaining(identifiers),
            }),
          }),
          manager,
        );
        return Promise.resolve();
      });

      await expect(
        handler.cleanupAbandoned(localExchange(), credential),
      ).resolves.toBe(AbandonedCleanupResult.COMPLETED);

      expect(deleteExchange).toHaveBeenCalledTimes(1);
      expect(credential.state).toBe(CredentialState.ISSUED);
      expect(credential.issuedAt).toBeInstanceOf(Date);
    },
  );

  it.each([CredentialState.OFFERED, CredentialState.EXPIRED])(
    'reconciles an %s credential when issuance is confirmed',
    async (state) => {
      credential.state = state;
      credential.issuedAt = null;
      remote = { ...remote, state: CredentialExchangeState.Abandoned };

      await expect(
        handler.cleanupAbandoned(localExchange(), credential),
      ).resolves.toBe(AbandonedCleanupResult.COMPLETED);

      expect(credential.state).toBe(CredentialState.ISSUED);
      expect(credential.issuedAt).toBeInstanceOf(Date);
      expect(deleteExchange).toHaveBeenCalledTimes(1);
    },
  );

  it('preserves an existing issuance timestamp during reconciliation', async () => {
    const issuedAt = new Date('2026-01-01T00:00:00Z');
    credential.state = CredentialState.FAILED;
    credential.issuedAt = issuedAt;
    remote = { ...remote, state: CredentialExchangeState.Abandoned };

    await handler.cleanupAbandoned(localExchange(), credential);

    expect(credential.state).toBe(CredentialState.ISSUED);
    expect(credential.issuedAt).toEqual(issuedAt);
  });

  it('retains the abandoned exchange when reconciliation cannot commit', async () => {
    credential.state = CredentialState.FAILED;
    remote = { ...remote, state: CredentialExchangeState.Abandoned };
    transaction.mockImplementationOnce(
      async (callback: (value: object) => Promise<void>) => {
        await callback(manager);
        throw new Error('database unavailable');
      },
    );

    await expect(
      handler.cleanupAbandoned(localExchange(), credential),
    ).rejects.toThrow('database unavailable');
    expect(deleteExchange).not.toHaveBeenCalled();
  });

  it('does not regress a concurrently revoked credential during reconciliation', async () => {
    credential.state = CredentialState.FAILED;
    const issuedAt = new Date('2026-01-01T00:00:00Z');
    const current = Object.assign(new Credential(), credential, {
      state: CredentialState.REVOKED,
      issuedAt,
      revokedAt: new Date('2026-01-02T00:00:00Z'),
    });
    findByIdForTenant.mockResolvedValue(current);
    remote = { ...remote, state: CredentialExchangeState.Abandoned };

    await expect(
      handler.cleanupAbandoned(localExchange(), credential),
    ).resolves.toBe(AbandonedCleanupResult.COMPLETED);

    expect(current.state).toBe(CredentialState.REVOKED);
    expect(current.issuedAt).toEqual(issuedAt);
    expect(deleteExchange).toHaveBeenCalledTimes(1);
  });

  it('retains abandoned exchanges when no-issuance evidence is ambiguous', async () => {
    remote = {
      ...remote,
      state: CredentialExchangeState.Abandoned,
      evidence: { kind: 'not-issued' },
    };

    await expect(
      handler.cleanupAbandoned(
        localExchange({ issueSubmission: 'uncertain' }),
        null,
      ),
    ).resolves.toBe(AbandonedCleanupResult.ATTENTION_REQUIRED);

    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(setCleanupState).not.toHaveBeenCalled();
  });

  it('retains an abandoned issued exchange when revocation identifiers are incomplete', async () => {
    remote = {
      ...remote,
      state: CredentialExchangeState.Abandoned,
      evidence: { kind: 'incomplete' },
    };

    await expect(
      handler.cleanupAbandoned(localExchange(), credential),
    ).resolves.toBe(AbandonedCleanupResult.ATTENTION_REQUIRED);

    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    expect(setCleanupState).not.toHaveBeenCalled();
  });

  it('retains the exchange when issuance evidence is ambiguous', async () => {
    remote = { ...remote, evidence: { kind: 'ambiguous' } };

    await expect(handler.handle(credential)).rejects.toBeInstanceOf(
      SafeJobFailure,
    );
    expect(save).not.toHaveBeenCalled();
    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
  });

  it('cleans up an explicitly non-revocable issued credential without inventing identifiers', async () => {
    remote = {
      ...remote,
      evidence: { kind: 'non-revocable' },
    };

    await handler.handle(credential);

    expect(persisted?._issuance).toEqual({
      ...identifiers,
      rev_reg_id: null,
      cred_rev_id: null,
      exchange_deleted: true,
    });
    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(deleteExchange).toHaveBeenCalledTimes(1);
  });

  it('does not delete a holder exchange', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    remote = { ...remote, role: 'holder' };
    try {
      await handler.handle(credential);
      expect(warn).toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
      expect(deleteExchange).not.toHaveBeenCalled();
      expect(setCleanupState).toHaveBeenCalledWith(
        'tenant',
        'connector',
        'local-exchange',
        'external/id',
        ExchangeCleanupState.ATTENTION_REQUIRED,
        manager,
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('retries deletion using saved identifiers even when the response no longer includes details', async () => {
    credential.metadata._issuance = identifiers;

    await handler.handle(credential);

    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(deleteExchange).toHaveBeenCalledTimes(1);
    expect(persisted?._issuance).toEqual({
      ...identifiers,
      exchange_deleted: true,
    });
  });

  it('accepts remote absence during retrieval only after identifiers are saved', async () => {
    credential.metadata._issuance = identifiers;
    getIssuanceExchange.mockRejectedValue(new BackendNotFoundError('missing'));

    await handler.handle(credential);

    expect(persisted?._issuance).toEqual({
      ...identifiers,
      exchange_deleted: true,
    });
  });

  it('fails explicitly when the exchange disappeared before identifiers were saved', async () => {
    getIssuanceExchange.mockRejectedValue(new BackendNotFoundError('missing'));
    await expect(handler.handle(credential)).rejects.toBeInstanceOf(
      BackendNotFoundError,
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('retains saved metadata when adapter deletion fails', async () => {
    deleteExchange.mockRejectedValue(
      new ConnectorUnavailableError('Connector is unavailable'),
    );
    await expect(handler.handle(credential)).rejects.toBeInstanceOf(
      ConnectorUnavailableError,
    );
    expect(persisted?._issuance).toEqual(identifiers);
    expect(setCleanupState).toHaveBeenCalledTimes(1);
    expect(setCleanupState).toHaveBeenCalledWith(
      'tenant',
      'connector',
      'local-exchange',
      'external/id',
      ExchangeCleanupState.PENDING,
      manager,
    );
  });

  it('preserves cleanup of legacy credentials without a linked exchange', async () => {
    credential.exchangeId = null;

    await handler.handle(credential);

    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(deleteExchange).toHaveBeenCalledTimes(1);
    expect(setCleanupState).not.toHaveBeenCalled();
    expect(persisted?._issuance).toEqual({
      ...identifiers,
      exchange_deleted: true,
    });
  });

  it('does not delete if the credential exchange correlation changed', async () => {
    findByIdForTenant.mockResolvedValue(
      Object.assign(new Credential(), credential, {
        exchangeId: 'other-exchange',
      }),
    );

    await expect(handler.handle(credential)).rejects.toThrow(
      'Credential issuance correlation changed',
    );
    expect(save).not.toHaveBeenCalled();
    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
    expect(deleteExchange).not.toHaveBeenCalled();
  });

  it('does not repeat connector calls after successful cleanup', async () => {
    credential.metadata._issuance = {
      ...identifiers,
      exchange_deleted: true,
    };
    await handler.handle(credential);
    expect(resolve).not.toHaveBeenCalled();
    expect(getIssuanceExchange).not.toHaveBeenCalled();
    expect(setCleanupState).toHaveBeenCalledWith(
      'tenant',
      'connector',
      'local-exchange',
      'external/id',
      ExchangeCleanupState.COMPLETED,
      manager,
    );
  });

  it('does not save or delete if the tenant-scoped credential disappeared', async () => {
    findByIdForTenant.mockResolvedValue(null);
    await expect(handler.handle(credential)).rejects.toThrow(
      'Credential issuance correlation changed',
    );
    expect(save).not.toHaveBeenCalled();
    expect(getIssuanceExchange).toHaveBeenCalledTimes(1);
  });

  it('fails explicitly when the resolved adapter lacks AnonCreds issuance evidence', async () => {
    resolve.mockResolvedValue({
      adapter: { deleteExchange },
      context,
    });
    await expect(handler.handle(credential)).rejects.toThrow(
      'does not provide AnonCreds issuance evidence',
    );
    expect(getIssuanceExchange).not.toHaveBeenCalled();
  });
});
