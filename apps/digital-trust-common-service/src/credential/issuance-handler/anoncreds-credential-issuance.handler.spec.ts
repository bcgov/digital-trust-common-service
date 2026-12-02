import { CredentialFormat } from '@app/credential-ports';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';

import { AdapterRegistry } from '../../adapter-registry/adapter-registry.service';
import { ConnectorType } from '../../connection/connection.entity';
import { TractionHttpClient } from '../../connector/connectors/traction/traction-http-client.service';
import { TractionTokenManager } from '../../connector/connectors/traction/traction-token-manager.service';
import { CredentialDefinitionFormat } from '../../credential-definition/credential-definition.entity';
import { CredentialExchangeRepository } from '../../credential-exchange/credential-exchange.repository';
import { SafeJobFailure } from '../../jobs/jobs.service';
import { Credential, CredentialState } from '../credential.entity';
import { CredentialRepository } from '../credential.repository';

import { AnonCredsCredentialIssuanceHandler } from './anoncreds-credential-issuance.handler';

describe('AnonCredsCredentialIssuanceHandler', () => {
  const context = {
    tenantId: 'tenant',
    connectorId: 'connector',
    endpointUrl: 'https://traction.example.test',
    credentials: {},
  };
  const manager = {};
  const resolve = jest.fn();
  const request = jest.fn();
  const getToken = jest.fn();
  const findByIdForTenant = jest.fn();
  const save = jest.fn();
  const observe = jest.fn();
  const transaction = jest.fn();
  const identifiers = {
    connector_id: 'connector',
    external_id: 'external/id',
    rev_reg_id: 'registry',
    cred_rev_id: '12',
  };
  let handler: AnonCredsCredentialIssuanceHandler;
  let credential: Credential;
  let remote: Record<string, unknown>;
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
      cred_ex_record: {
        cred_ex_id: credential.externalId,
        role: 'issuer',
        state: 'done',
      },
      anoncreds: {
        cred_ex_id: credential.externalId,
        rev_reg_id: 'registry',
        cred_rev_id: '12',
      },
    };
    persisted = undefined;
    resolve.mockResolvedValue({
      connector: { connectorType: ConnectorType.TRACTION },
      context,
    });
    getToken.mockResolvedValue('ephemeral-test-value');
    request.mockImplementation((config: { method: string }) =>
      Promise.resolve({ data: config.method === 'GET' ? remote : {} }),
    );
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
        { provide: TractionHttpClient, useValue: { request } },
        { provide: TractionTokenManager, useValue: { getToken } },
        {
          provide: CredentialRepository,
          useValue: { findByIdForTenant, save },
        },
        { provide: CredentialExchangeRepository, useValue: { observe } },
        { provide: DataSource, useValue: { transaction } },
      ],
    }).compile();
    handler = module.get(AnonCredsCredentialIssuanceHandler);
  });

  it('durably saves identifiers before remote deletion and preserves local records and metadata', async () => {
    request.mockImplementation((config: { method: string }) => {
      if (config.method === 'DELETE') {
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
      }
      return Promise.resolve({ data: config.method === 'GET' ? remote : {} });
    });

    await handler.handle(credential);

    expect(resolve).toHaveBeenCalledWith('tenant', CredentialFormat.AnonCreds, {
      connectorId: 'connector',
    });
    expect(findByIdForTenant).toHaveBeenCalledWith(
      credential.id,
      credential.tenantId,
      manager,
    );
    expect(request).toHaveBeenLastCalledWith({
      method: 'DELETE',
      url: 'https://traction.example.test/issue-credential-2.0/records/external%2Fid',
      headers: { Authorization: 'Bearer ephemeral-test-value' },
      maxRedirects: 0,
    });
    expect(persisted?._issuance).toEqual({
      ...identifiers,
      exchange_deleted: true,
    });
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
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('saves identifiers but retains the exchange until the holder acknowledges', async () => {
    remote.cred_ex_record = {
      cred_ex_id: credential.externalId,
      role: 'issuer',
      state: 'credential-issued',
    };
    await expect(handler.handle(credential)).rejects.toThrow(
      'awaiting exchange completion',
    );
    expect(persisted?._issuance).toEqual(identifiers);
    expect(request).toHaveBeenCalledTimes(1);
    expect(observe).not.toHaveBeenCalled();
  });

  it.each([
    { cred_ex_id: 'different', rev_reg_id: 'registry', cred_rev_id: '12' },
    { cred_ex_id: 'external/id', rev_reg_id: 'registry' },
    { cred_ex_id: 'external/id', cred_rev_id: '12' },
    { cred_ex_id: 'external/id', rev_reg_id: '', cred_rev_id: '12' },
  ])(
    'retains the exchange for missing or uncorrelated details: %j',
    async (details) => {
      remote.anoncreds = details;
      await expect(handler.handle(credential)).rejects.toBeInstanceOf(
        SafeJobFailure,
      );
      expect(save).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it('cleans up an explicitly non-revocable issued credential without inventing identifiers', async () => {
    remote.anoncreds = { cred_ex_id: credential.externalId };
    remote.cred_ex_record = {
      cred_ex_id: credential.externalId,
      role: 'issuer',
      state: 'done',
      by_format: { cred_issue: { anoncreds: { rev_reg_id: null } } },
    };

    await handler.handle(credential);

    expect(persisted?._issuance).toEqual({
      ...identifiers,
      rev_reg_id: null,
      cred_rev_id: null,
      exchange_deleted: true,
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not delete a holder exchange', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    remote.cred_ex_record = {
      cred_ex_id: credential.externalId,
      role: 'holder',
      state: 'done',
    };
    try {
      await handler.handle(credential);
      expect(warn).toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('retries deletion using saved identifiers even when the response no longer includes details', async () => {
    credential.metadata._issuance = identifiers;
    delete remote.anoncreds;

    await handler.handle(credential);

    expect(request).toHaveBeenCalledTimes(2);
    expect(persisted?._issuance).toEqual({
      ...identifiers,
      exchange_deleted: true,
    });
  });

  it.each(['GET', 'DELETE'])(
    'accepts remote absence during %s only after identifiers are saved',
    async (method) => {
      credential.metadata._issuance = identifiers;
      request.mockImplementation((config: { method: string }) =>
        config.method === method
          ? Promise.reject(
              Object.assign(new Error('not found'), {
                isAxiosError: true,
                response: { status: 404 },
              }),
            )
          : Promise.resolve({ data: remote }),
      );

      await handler.handle(credential);

      expect(persisted?._issuance).toEqual({
        ...identifiers,
        exchange_deleted: true,
      });
    },
  );

  it('fails explicitly when the exchange disappeared before identifiers were saved', async () => {
    request.mockRejectedValue({
      isAxiosError: true,
      response: { status: 404 },
    });
    await expect(handler.handle(credential)).rejects.toThrow(
      'Traction exchange was not found',
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('retries safely after DELETE fails and never exposes connector error bodies', async () => {
    request.mockImplementation((config: { method: string }) =>
      config.method === 'DELETE'
        ? Promise.reject(
            Object.assign(new Error('request failed'), {
              isAxiosError: true,
              response: { status: 503, data: 'private backend response' },
            }),
          )
        : Promise.resolve({ data: remote }),
    );
    await expect(handler.handle(credential)).rejects.toThrow(
      new SafeJobFailure('Traction exchange DELETE failed'),
    );
    expect(persisted?._issuance).toEqual(identifiers);
  });

  it('does not repeat connector calls after successful cleanup', async () => {
    credential.metadata._issuance = {
      ...identifiers,
      exchange_deleted: true,
    };
    await handler.handle(credential);
    expect(resolve).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('does not save or delete if the tenant-scoped credential disappeared', async () => {
    findByIdForTenant.mockResolvedValue(null);
    await expect(handler.handle(credential)).rejects.toThrow(
      'Credential issuance correlation changed',
    );
    expect(save).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('retains records on unsupported connectors', async () => {
    resolve.mockResolvedValue({
      connector: { connectorType: ConnectorType.CREDO },
      context,
    });
    await expect(handler.handle(credential)).rejects.toThrow(
      'not implemented for this connector',
    );
    expect(request).not.toHaveBeenCalled();
  });
});
