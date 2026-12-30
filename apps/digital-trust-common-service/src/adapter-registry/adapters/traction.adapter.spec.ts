import {
  BackendNotFoundError,
  CredentialFormat,
  CredentialExchangeState,
  ConnectionState,
  ConnectorUnavailableError,
  EntryOutcome,
  SubmissionRejectedError,
  TimeoutError,
  ValidationError,
} from '@app/credential-ports';
import { Logger, NotImplementedException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import { TractionDefinitionRegistration } from '../../connector/connectors/traction/traction-definition-registration.service';
import { TractionHttpClient } from '../../connector/connectors/traction/traction-http-client.service';
import { TractionTokenManager } from '../../connector/connectors/traction/traction-token-manager.service';
import { AdapterRegistry } from '../adapter-registry.service';

import { TractionAdapter } from './traction.adapter';

function makeInvitationUrl(invitation: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(invitation)).toString('base64url');

  return `https://traction.example.com?oob=${encoded}`;
}

describe('TractionAdapter', () => {
  let adapter: TractionAdapter;
  let mockRegister: jest.Mock;
  let mockRequest: jest.Mock;
  let mockGetToken: jest.Mock;

  beforeEach(async () => {
    mockRegister = jest.fn();
    mockRequest = jest.fn();
    mockGetToken = jest.fn().mockResolvedValue('token-1');

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TractionAdapter,
        { provide: TractionDefinitionRegistration, useValue: {} },
        {
          provide: AdapterRegistry,
          useValue: { register: mockRegister },
        },
        {
          provide: TractionHttpClient,
          useValue: { request: mockRequest },
        },
        {
          provide: TractionTokenManager,
          useValue: { getToken: mockGetToken },
        },
      ],
    }).compile();

    adapter = module.get(TractionAdapter);
  });

  it('advertises the traction connector type and AnonCreds as its supported format', () => {
    expect(adapter.connectorType).toBe('traction');
    expect(adapter.supportedFormats).toEqual(['anoncreds']);
  });

  it('registers itself with the AdapterRegistry on module init', () => {
    adapter.onModuleInit();

    expect(mockRegister).toHaveBeenCalledWith(adapter);
  });

  it('sends a native AnonCreds v2 offer with auto issuance and retained records', async () => {
    mockRequest.mockResolvedValue({
      data: {
        cred_ex_id: 'exchange',
        state: 'offer_sent',
        connection_id: 'connection',
        created_at: 'created',
        updated_at: 'updated',
      },
    });
    const exchange = await adapter.offerCredential(
      {
        tenantId: 'tenant',
        connectorId: 'connector',
        endpointUrl: 'https://traction.example.com',
        credentials: {},
      },
      {
        format: CredentialFormat.AnonCreds,
        connectionId: 'connection',
        credentialDefinitionId: 'external-definition',
        claims: { name: 'Alice' },
        schemaDefinition: {
          properties: { name: { type: 'string' } },
        },
      },
    );
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://traction.example.com/issue-credential-2.0/send-offer',
        data: expect.objectContaining({
          auto_issue: true,
          auto_remove: false,
          filter: { anoncreds: { cred_def_id: 'external-definition' } },
          credential_preview: expect.objectContaining({
            attributes: [{ name: 'name', value: 'Alice' }],
          }),
        }),
      }),
      false,
    );
    expect(exchange.state).toBe('offer-sent');
    expect(exchange.externalId).toBe('exchange');
  });

  it('reads and maps a retained credential exchange', async () => {
    mockRequest.mockResolvedValue({
      data: {
        cred_ex_record: {
          cred_ex_id: 'exchange',
          state: 'credential_issued',
          created_at: 'created',
          updated_at: 'updated',
        },
        anoncreds: null,
      },
    });
    await expect(
      adapter.getExchange(
        {
          tenantId: 'tenant',
          connectorId: 'connector',
          endpointUrl: 'https://traction.example.com',
          credentials: {},
        },
        'exchange',
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        state: 'credential-issued',
        id: 'exchange',
      }),
    );
  });

  it('maps AnonCreds issuance evidence at the adapter boundary', async () => {
    const context = {
      tenantId: 'tenant',
      connectorId: 'connector',
      endpointUrl: 'https://traction.example.com',
      credentials: {},
    };
    mockRequest.mockResolvedValue({
      data: {
        cred_ex_record: {
          cred_ex_id: 'exchange',
          role: 'issuer',
          state: 'credential_issued',
          by_format: {
            cred_issue: { anoncreds: { rev_reg_id: 'registry' } },
          },
        },
        anoncreds: {
          cred_ex_id: 'exchange',
          rev_reg_id: 'registry',
          cred_rev_id: '12',
        },
      },
    });

    await expect(
      adapter.anonCredsIssuance.getIssuanceExchange(context, 'exchange'),
    ).resolves.toEqual({
      exchangeId: 'exchange',
      role: 'issuer',
      state: CredentialExchangeState.CredentialIssued,
      evidence: {
        kind: 'revocable',
        revRegId: 'registry',
        credRevId: '12',
      },
    });
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        url: 'https://traction.example.com/issue-credential-2.0/records/exchange',
        maxRedirects: 0,
      }),
    );
  });

  it.each([
    {
      name: 'absence of cred_issue as not-issued',
      body: {
        cred_ex_record: {
          cred_ex_id: 'exchange',
          role: 'issuer',
          state: 'abandoned',
          by_format: {},
        },
      },
      evidence: { kind: 'not-issued' },
    },
    {
      name: 'missing by_format as ambiguous',
      body: {
        cred_ex_record: {
          cred_ex_id: 'exchange',
          role: 'issuer',
          state: 'abandoned',
        },
        anoncreds: null,
      },
      evidence: { kind: 'ambiguous' },
    },
    {
      name: 'mismatched detail correlation as ambiguous',
      body: {
        cred_ex_record: {
          cred_ex_id: 'exchange',
          role: 'issuer',
          state: 'abandoned',
          by_format: {
            cred_issue: { anoncreds: { rev_reg_id: 'registry' } },
          },
        },
        anoncreds: {
          cred_ex_id: 'different-exchange',
          rev_reg_id: 'registry',
          cred_rev_id: '12',
        },
      },
      evidence: { kind: 'ambiguous' },
    },
    {
      name: 'explicitly non-revocable issuance',
      body: {
        cred_ex_record: {
          cred_ex_id: 'exchange',
          role: 'issuer',
          state: 'abandoned',
          by_format: {
            cred_issue: { anoncreds: { rev_reg_id: null } },
          },
        },
        anoncreds: {
          cred_ex_id: 'exchange',
          rev_reg_id: null,
          cred_rev_id: null,
        },
      },
      evidence: { kind: 'non-revocable' },
    },
    {
      name: 'missing revocation identifiers as incomplete',
      body: {
        cred_ex_record: {
          cred_ex_id: 'exchange',
          role: 'issuer',
          state: 'abandoned',
          by_format: {
            cred_issue: { anoncreds: { rev_reg_id: 'registry' } },
          },
        },
        anoncreds: {
          cred_ex_id: 'exchange',
          rev_reg_id: 'registry',
        },
      },
      evidence: { kind: 'incomplete' },
    },
  ])('maps $name at the adapter boundary', async ({ body, evidence }) => {
    mockRequest.mockResolvedValue({ data: body });

    await expect(
      adapter.anonCredsIssuance.getIssuanceExchange(
        {
          tenantId: 'tenant',
          connectorId: 'connector',
          endpointUrl: 'https://traction.example.com',
          credentials: {},
        },
        'exchange',
      ),
    ).resolves.toEqual({
      exchangeId: 'exchange',
      role: 'issuer',
      state: CredentialExchangeState.Abandoned,
      evidence,
    });
  });

  it('deletes a credential exchange idempotently through the issuer port', async () => {
    const context = {
      tenantId: 'tenant',
      connectorId: 'connector',
      endpointUrl: 'https://traction.example.com',
      credentials: {},
    };
    mockRequest.mockRejectedValue({
      isAxiosError: true,
      message: 'Missing record',
      response: { status: 404 },
    });

    await expect(
      adapter.deleteExchange(context, 'exchange/id'),
    ).resolves.toBeUndefined();
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'DELETE',
        url: 'https://traction.example.com/issue-credential-2.0/records/exchange%2Fid',
        maxRedirects: 0,
      }),
    );
  });

  it('honors explicitly disabled automatic issuance while retaining records', async () => {
    mockRequest.mockResolvedValue({
      data: { cred_ex_id: 'exchange', state: 'offer_sent' },
    });
    await adapter.offerCredential(
      {
        tenantId: 'tenant',
        connectorId: 'connector',
        endpointUrl: 'https://traction.example.com',
        credentials: {},
      },
      {
        format: CredentialFormat.AnonCreds,
        connectionId: 'connection',
        credentialDefinitionId: 'external-definition',
        claims: { name: 'Alice' },
        schemaDefinition: {
          properties: { name: { type: 'string' } },
        },
        autoIssue: false,
      },
    );
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          auto_issue: false,
          auto_remove: false,
          auto_remove_on_failure: false,
        }),
      }),
      false,
    );
  });

  it('issues the retained exchange once with redirects and HTTP retries disabled', async () => {
    mockRequest.mockResolvedValue({
      data: {
        cred_ex_record: {
          cred_ex_id: 'exchange',
          connection_id: 'connection',
          state: 'credential_issued',
        },
      },
    });
    const context = {
      tenantId: 'tenant',
      connectorId: 'connector',
      endpointUrl: 'https://traction.example.com',
      credentials: {},
    };
    const issued = await adapter.issueCredential(context, 'exchange');
    expect(mockGetToken).toHaveBeenCalledWith(context);
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        url: 'https://traction.example.com/issue-credential-2.0/records/exchange/issue',
        data: {},
        maxRedirects: 0,
        headers: expect.objectContaining({ Authorization: 'Bearer token-1' }),
      }),
      false,
    );
    expect(issued).toMatchObject({
      id: 'exchange',
      connectionId: 'connection',
      state: 'credential-issued',
    });
  });

  it('propagates uncertain issue errors without replaying the request', async () => {
    mockRequest.mockRejectedValue(new TimeoutError('Response unavailable'));
    await expect(
      adapter.issueCredential(
        {
          tenantId: 'tenant',
          connectorId: 'connector',
          endpointUrl: 'https://traction.example.com',
          credentials: {},
        },
        'exchange',
      ),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  describe('definitive versus ambiguous issue failures', () => {
    const context = {
      tenantId: 'tenant',
      connectorId: 'connector',
      endpointUrl: 'https://traction.example.com',
      credentials: {},
    };

    it('identifies token failure as non-submission without exposing the cause', async () => {
      mockGetToken.mockRejectedValue(new Error('Authentication unavailable'));
      await expect(
        adapter.issueCredential(context, 'exchange'),
      ).rejects.toEqual(new SubmissionRejectedError('authentication'));
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it.each([
      [400, 'validation'],
      [401, 'validation'],
      [404, 'not-found'],
    ] as const)(
      'identifies HTTP %s as a definitive rejection',
      async (status, reason) => {
        mockRequest.mockRejectedValue({
          isAxiosError: true,
          message: 'Rejected',
          response: { status },
        });
        await expect(
          adapter.issueCredential(context, 'exchange'),
        ).rejects.toMatchObject({
          code: 'SUBMISSION_REJECTED',
          reason,
        });
        expect(mockRequest).toHaveBeenCalledTimes(1);
      },
    );

    it.each([408, 429, 500])(
      'does not release an HTTP %s write as definitely rejected',
      async (status) => {
        mockRequest.mockRejectedValue({
          isAxiosError: true,
          message: 'Response unavailable',
          response: { status },
        });
        await expect(
          adapter.issueCredential(context, 'exchange'),
        ).rejects.toBeInstanceOf(
          status === 408 ? TimeoutError : ConnectorUnavailableError,
        );
        expect(mockRequest).toHaveBeenCalledTimes(1);
      },
    );

    it('does not classify a malformed successful write response as a rejection', async () => {
      mockRequest.mockResolvedValue({
        data: { cred_ex_record: { state: 'unknown' } },
      });
      await expect(
        adapter.issueCredential(context, 'exchange'),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(mockRequest).toHaveBeenCalledTimes(1);
    });
  });

  describe('offer and exchange validation', () => {
    const context = {
      tenantId: 'tenant',
      connectorId: 'connector',
      endpointUrl: 'https://traction.example.com',
      credentials: {},
    };
    const offer = {
      format: CredentialFormat.AnonCreds,
      connectionId: 'connection',
      credentialDefinitionId: 'external-definition',
      claims: { name: 'Alice' },
      schemaDefinition: {
        properties: { name: { type: 'string' } },
      },
    };

    it.each(['getExchange', 'getById'] as const)(
      'preserves a backend 404 as distinguishable from an outage for %s',
      async (method) => {
        mockRequest.mockRejectedValue({
          isAxiosError: true,
          message: 'Missing record',
          response: { status: 404 },
        });
        await expect(adapter[method](context, 'missing')).rejects.toMatchObject(
          {
            code: 'BACKEND_NOT_FOUND',
            context: { connectorId: context.connectorId },
          },
        );
      },
    );

    it.each([
      { format: CredentialFormat.JsonLd },
      { connectionId: undefined },
      { credentialDefinitionId: undefined },
    ])(
      'rejects unsupported or incomplete offers before authentication: %p',
      async (change) => {
        await expect(
          adapter.offerCredential(context, { ...offer, ...change }),
        ).rejects.toBeInstanceOf(ValidationError);
        expect(mockGetToken).not.toHaveBeenCalled();
        expect(mockRequest).not.toHaveBeenCalled();
      },
    );

    it('preserves a supplied offer comment and the native preview attributes', async () => {
      const attributes = [{ name: 'name', value: 'Alice' }];
      mockRequest.mockResolvedValue({
        data: {
          cred_ex_id: 'exchange',
          state: 'offer_sent',
          connection_id: 'connection',
          cred_preview: { attributes },
          created_at: 'created',
          updated_at: 'updated',
        },
      });
      const exchange = await adapter.offerCredential(context, {
        ...offer,
        comment: 'Employee credential',
      });
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ comment: 'Employee credential' }),
          maxRedirects: 0,
        }),
        false,
      );
      expect(exchange).toEqual({
        id: 'exchange',
        externalId: 'exchange',
        connectionId: 'connection',
        state: 'offer-sent',
        format: CredentialFormat.AnonCreds,
        attributes,
        createdAt: 'created',
        updatedAt: 'updated',
        error: undefined,
      });
    });

    it('encodes semantic scalar types and fills omitted optional attributes with empty strings', async () => {
      mockRequest.mockResolvedValue({
        data: { cred_ex_id: 'exchange', state: 'offer_sent' },
      });
      await adapter.offerCredential(context, {
        ...offer,
        claims: { name: 'Alice', age: 42, active: false },
        schemaDefinition: {
          properties: {
            name: { type: 'string' },
            age: { type: 'integer' },
            active: { type: 'boolean' },
            nickname: { type: 'string' },
          },
        },
      });
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            credential_preview: expect.objectContaining({
              attributes: [
                { name: 'name', value: 'Alice' },
                { name: 'age', value: '42' },
                { name: 'active', value: 'false' },
                { name: 'nickname', value: '' },
              ],
            }),
          }),
        }),
        false,
      );
    });

    it('supports existing definitions with legacy attr_names metadata', async () => {
      mockRequest.mockResolvedValue({
        data: { cred_ex_id: 'exchange', state: 'offer_sent' },
      });
      await adapter.offerCredential(context, {
        ...offer,
        claims: { name: 'Alice' },
        schemaDefinition: {
          schema_name: 'Employee',
          schema_version: '1.0',
          attr_names: ['name', 'nickname'],
        },
      });
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            credential_preview: expect.objectContaining({
              attributes: [
                { name: 'name', value: 'Alice' },
                { name: 'nickname', value: '' },
              ],
            }),
          }),
        }),
        false,
      );
    });

    it.each([
      undefined,
      {},
      { cred_ex_id: 'exchange', state: null },
      { state: 'offer_sent' },
      { cred_ex_id: 'exchange', state: 'unrecognized-state' },
    ])('rejects malformed retained exchange records: %p', async (record) => {
      mockRequest.mockResolvedValue({ data: { cred_ex_record: record } });
      await expect(
        adapter.getExchange(context, 'exchange'),
      ).rejects.toBeInstanceOf(ValidationError);
    });

    it('encodes the retained exchange ID and returns backend failure details', async () => {
      mockRequest.mockResolvedValue({
        data: {
          cred_ex_record: {
            cred_ex_id: 'exchange/id',
            state: 'abandoned',
            error_msg: 'Holder declined',
          },
        },
      });
      const exchange = await adapter.getExchange(context, 'exchange/id');
      expect(mockGetToken).toHaveBeenCalledWith(context);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://traction.example.com/issue-credential-2.0/records/exchange%2Fid',
        headers: { Authorization: 'Bearer token-1' },
        maxRedirects: 0,
      });
      expect(exchange).toMatchObject({
        id: 'exchange/id',
        state: 'abandoned',
        attributes: [],
        error: 'Holder declined',
      });
    });

    it('propagates an uncertain offer failure without replaying submission', async () => {
      const error = new TimeoutError('Offer response unavailable');
      mockRequest.mockRejectedValue(error);
      await expect(adapter.offerCredential(context, offer)).rejects.toBe(error);
      expect(mockRequest).toHaveBeenCalledTimes(1);
      expect(mockRequest).toHaveBeenCalledWith(expect.anything(), false);
    });

    it('maps backend read errors without issuing a write', async () => {
      mockRequest.mockRejectedValue({
        isAxiosError: true,
        message: 'Backend unavailable',
        response: { status: 503 },
      });
      await expect(
        adapter.getExchange(context, 'exchange'),
      ).rejects.toBeInstanceOf(ConnectorUnavailableError);
      expect(mockRequest).toHaveBeenCalledTimes(1);
      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'GET' }),
      );
    });
  });

  it('rejects remaining unimplemented port methods with NotImplementedException', async () => {
    const context = {
      connectorId: 'connector-1',
      tenantId: 'tenant-1',
      endpointUrl: 'https://traction.example.com',
      credentials: {},
    };

    await expect(adapter.acceptOffer(context, 'id')).rejects.toBeInstanceOf(
      NotImplementedException,
    );
    await expect(adapter.rejectOffer(context, 'id')).rejects.toBeInstanceOf(
      NotImplementedException,
    );
    await expect(adapter.revoke(context, 'id')).rejects.toBeInstanceOf(
      NotImplementedException,
    );
    await expect(adapter.batchRevoke(context, ['id'])).rejects.toBeInstanceOf(
      NotImplementedException,
    );
  });

  describe('verifier', () => {
    const context = {
      tenantId: 'tenant-1',
      connectorId: 'connector-1',
      endpointUrl: 'https://traction.example.com',
      credentials: {},
    };
    const request = {
      name: 'Identity proof',
      connectionId: 'connection-1',
      requestedAttributes: [{ name: 'name' }],
    };
    const record = {
      pres_ex_id: 'proof-1',
      connection_id: 'connection-1',
      state: 'request-sent',
      created_at: 'created',
      updated_at: 'updated',
      auto_remove_on_failure: false,
    };
    it('sends a v2 AnonCreds request without settings access or write retries', async () => {
      mockRequest.mockImplementation((config) => {
        if (config.method === 'GET') {
          return Promise.resolve({
            data: { preserve_exchange_records: true },
          });
        }
        return Promise.resolve({ data: record });
      });
      await expect(
        adapter.requestPresentation(context, request),
      ).resolves.toMatchObject({
        id: 'proof-1',
        externalId: 'proof-1',
        connectionId: 'connection-1',
        state: 'request-sent',
        createdAt: 'created',
        updatedAt: 'updated',
      });
      expect(mockGetToken).toHaveBeenCalledWith(context);
      expect(mockRequest).toHaveBeenNthCalledWith(
        1,
        {
          method: 'POST',
          url: 'https://traction.example.com/present-proof-2.0/send-request',
          headers: { Authorization: 'Bearer token-1' },
          maxRedirects: 0,
          data: {
            connection_id: 'connection-1',
            presentation_request: {
              anoncreds: {
                name: 'Identity proof',
                version: '1.0',
                requested_attributes: { attribute_0: { name: 'name' } },
                requested_predicates: {},
              },
            },
            auto_verify: true,
            auto_remove: false,
          },
        },
        false,
      );
      expect(mockRequest).toHaveBeenCalledTimes(1);
    });

    it('reads a retained problem-report failure after submission', async () => {
      mockRequest
        .mockResolvedValueOnce({ data: record })
        .mockResolvedValueOnce({
          data: {
            ...record,
            state: 'abandoned',
            error_msg: 'abandoned: holder declined',
          },
        });
      const exchange = await adapter.requestPresentation(context, request);
      await expect(
        adapter.getPresentation(context, exchange.id),
      ).resolves.toMatchObject({
        id: record.pres_ex_id,
        state: 'abandoned',
        error: 'abandoned: holder declined',
      });
      expect(mockRequest).toHaveBeenCalledTimes(2);
      expect(mockRequest).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          method: 'GET',
          url: 'https://traction.example.com/present-proof-2.0/records/proof-1',
        }),
      );
    });

    it('reports backend not found when the agent removed a failed exchange', async () => {
      mockRequest
        .mockResolvedValueOnce({ data: record })
        .mockRejectedValueOnce({
          isAxiosError: true,
          response: { status: 404 },
        });
      const exchange = await adapter.requestPresentation(context, request);
      await expect(
        adapter.getPresentation(context, exchange.id),
      ).rejects.toBeInstanceOf(BackendNotFoundError);
      expect(mockRequest).toHaveBeenCalledTimes(2);
    });

    it('reads the direct v2 record with encoded ID and wallet-scoped authorization', async () => {
      mockRequest.mockResolvedValue({ data: record });
      await adapter.getPresentation(context, 'proof/id');
      expect(mockGetToken).toHaveBeenCalledWith(context);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://traction.example.com/present-proof-2.0/records/proof%2Fid',
        headers: { Authorization: 'Bearer token-1' },
        maxRedirects: 0,
      });
    });

    it.each([true, undefined])(
      'warns without replaying a sent request when failure retention is not confirmed: %p',
      async (autoRemoveOnFailure) => {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
        try {
          mockRequest.mockResolvedValueOnce({
            data: { ...record, auto_remove_on_failure: autoRemoveOnFailure },
          });
          await expect(
            adapter.requestPresentation(context, request),
          ).resolves.toMatchObject({ id: 'proof-1', state: 'request-sent' });
          expect(warn).toHaveBeenCalledWith(
            { connector_id: 'connector-1', external_id: 'proof-1' },
            'Traction proof failure retention is not confirmed; configure failed exchange preservation on the agent',
          );
          expect(mockRequest).toHaveBeenCalledTimes(1);
          expect(mockRequest).toHaveBeenCalledWith(
            expect.objectContaining({
              data: expect.not.objectContaining({
                auto_remove_on_failure: expect.anything(),
              }),
            }),
            false,
          );
        } finally {
          warn.mockRestore();
        }
      },
    );

    it('does not warn when the agent confirms failed record preservation', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        mockRequest.mockResolvedValueOnce({ data: record });
        await adapter.requestPresentation(context, request);
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    it('rejects invalid requests before authentication or HTTP', async () => {
      await expect(
        adapter.requestPresentation(context, {
          ...request,
          connectionId: undefined,
        }),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(mockGetToken).not.toHaveBeenCalled();
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it.each([
      [400, ValidationError],
      [404, BackendNotFoundError],
      [429, ConnectorUnavailableError],
      [503, ConnectorUnavailableError],
    ])('maps HTTP %s on both verifier methods', async (status, errorType) => {
      mockRequest.mockRejectedValue({
        isAxiosError: true,
        message: 'Backend rejected request',
        response: { status },
      });
      await expect(
        adapter.requestPresentation(context, request),
      ).rejects.toBeInstanceOf(errorType);
      await expect(
        adapter.getPresentation(context, 'proof-1'),
      ).rejects.toBeInstanceOf(errorType);
    });

    it('does not replay an uncertain proof submission', async () => {
      const error = new TimeoutError('Response unavailable');
      mockRequest.mockRejectedValueOnce(error);
      await expect(adapter.requestPresentation(context, request)).rejects.toBe(
        error,
      );
      expect(mockRequest).toHaveBeenCalledTimes(1);
      expect(mockRequest).toHaveBeenCalledWith(expect.anything(), false);
    });

    it('preserves invalid record errors rather than reporting backend outages', async () => {
      mockRequest.mockResolvedValue({ data: {} });
      await expect(
        adapter.getPresentation(context, 'proof-1'),
      ).rejects.toBeInstanceOf(ValidationError);
    });
  });

  describe('createInvitation', () => {
    const context = {
      connectorId: 'connector-1',
      tenantId: 'tenant-1',
      endpointUrl: 'https://traction.example.com',
      credentials: { apiKey: 'key-1', tractionTenantId: 'traction-tenant-1' },
    };

    it('creates an out-of-band invitation and returns its id and url', async () => {
      mockRequest.mockResolvedValue({
        data: {
          state: 'initial',
          trace: false,
          invi_msg_id: 'invi-msg-1',
          oob_id: 'oob-1',
          invitation: { '@id': 'invi-msg-1' },
          invitation_url: 'https://traction.example.com?oob=abc123',
        },
      });

      const result = await adapter.createInvitation(context, {
        alias: 'test',
        multiUse: true,
      });

      expect(result).toEqual({
        invitationId: 'invi-msg-1',
        invitationUrl: 'https://traction.example.com?oob=abc123',
      });
      expect(mockGetToken).toHaveBeenCalledWith(context);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'POST',
        url: 'https://traction.example.com/out-of-band/create-invitation',
        params: { multi_use: true },
        headers: { Authorization: 'Bearer token-1' },
        data: {
          accept: ['didcomm/aip1', 'didcomm/aip2;env=rfc19'],
          alias: 'test',
          goal: '',
          goal_code: '',
          handshake_protocols: ['https://didcomm.org/didexchange/1.1'],
          my_label: '',
          protocol_version: '1.1',
          use_public_did: false,
        },
      });
    });

    it('defaults multiUse, alias, goalCode, and label when not provided', async () => {
      mockRequest.mockResolvedValue({
        data: {
          invi_msg_id: 'invi-msg-1',
          invitation_url: 'https://traction.example.com?oob=abc123',
        },
      });

      await adapter.createInvitation(context, {});

      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          params: { multi_use: false },
          data: expect.objectContaining({
            alias: '',
            goal_code: '',
            my_label: '',
          }),
        }),
      );
    });

    it('maps a 422 response to ValidationError', async () => {
      const axiosError = Object.assign(new Error('Unprocessable'), {
        isAxiosError: true,
        response: { status: 422 },
      });
      mockRequest.mockRejectedValue(axiosError);

      await expect(adapter.createInvitation(context, {})).rejects.toThrow(
        ValidationError,
      );
    });

    it('maps a request timeout to TimeoutError', async () => {
      const axiosError = Object.assign(
        new Error('timeout of 30000ms exceeded'),
        {
          isAxiosError: true,
          code: 'ECONNABORTED',
        },
      );
      mockRequest.mockRejectedValue(axiosError);

      await expect(adapter.createInvitation(context, {})).rejects.toThrow(
        TimeoutError,
      );
    });

    it('maps a 5xx response to ConnectorUnavailableError', async () => {
      const axiosError = Object.assign(new Error('Bad Gateway'), {
        isAxiosError: true,
        response: { status: 502 },
      });
      mockRequest.mockRejectedValue(axiosError);

      await expect(adapter.createInvitation(context, {})).rejects.toThrow(
        ConnectorUnavailableError,
      );
    });

    it('propagates a ConnectorUnavailableError thrown by the token manager unchanged', async () => {
      mockGetToken.mockRejectedValue(
        new ConnectorUnavailableError('missing apiKey'),
      );

      await expect(adapter.createInvitation(context, {})).rejects.toThrow(
        'missing apiKey',
      );
      expect(mockRequest).not.toHaveBeenCalled();
    });
  });

  describe('acceptInvitation', () => {
    const context = {
      connectorId: 'connector-1',
      tenantId: 'tenant-1',
      endpointUrl: 'https://traction.example.com',
      credentials: { apiKey: 'key-1', tractionTenantId: 'traction-tenant-1' },
    };
    const invitation = {
      '@type': 'https://didcomm.org/out-of-band/1.1/invitation',
      '@id': 'invi-1',
    };
    const url = makeInvitationUrl(invitation);

    it('decodes the oob invitation, accepts it, and returns the resulting connection', async () => {
      mockRequest
        .mockResolvedValueOnce({ data: { connection_id: 'conn-1' } })
        .mockResolvedValueOnce({
          data: {
            connection_id: 'conn-1',
            state: 'active',
            alias: 'test',
            their_label: 'jamie',
            created_at: '2026-09-08T23:05:07.503811Z',
            updated_at: '2026-09-08T23:05:07.638608Z',
          },
        });

      const result = await adapter.acceptInvitation(context, url);

      expect(result).toEqual({
        id: 'conn-1',
        externalId: 'conn-1',
        state: 'active',
        alias: 'test',
        protocol: 'didcomm-v1',
        theirLabel: 'jamie',
        createdAt: '2026-09-08T23:05:07.503811Z',
        updatedAt: '2026-09-08T23:05:07.638608Z',
      });
      expect(mockGetToken).toHaveBeenCalledWith(context);
      expect(mockRequest).toHaveBeenNthCalledWith(1, {
        method: 'POST',
        url: 'https://traction.example.com/out-of-band/receive-invitation',
        headers: { Authorization: 'Bearer token-1' },
        data: invitation,
      });
      expect(mockRequest).toHaveBeenNthCalledWith(2, {
        method: 'GET',
        url: 'https://traction.example.com/connections/conn-1',
        headers: { Authorization: 'Bearer token-1' },
      });
    });

    it('rejects with ValidationError when the url has no oob query parameter', async () => {
      await expect(
        adapter.acceptInvitation(
          context,
          'https://traction.example.com/no-oob',
        ),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('rejects with ValidationError when the oob parameter is not valid base64url JSON', async () => {
      await expect(
        adapter.acceptInvitation(
          context,
          'https://traction.example.com?oob=!!!not-json!!!',
        ),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it('maps a 5xx response to ConnectorUnavailableError', async () => {
      const axiosError = Object.assign(new Error('Bad Gateway'), {
        isAxiosError: true,
        response: { status: 502 },
      });
      mockRequest.mockRejectedValue(axiosError);

      await expect(adapter.acceptInvitation(context, url)).rejects.toThrow(
        ConnectorUnavailableError,
      );
    });
  });

  describe('list', () => {
    const context = {
      connectorId: 'connector-1',
      tenantId: 'tenant-1',
      endpointUrl: 'https://traction.example.com',
      credentials: { apiKey: 'key-1', tractionTenantId: 'traction-tenant-1' },
    };

    it('lists connections matching the given filters', async () => {
      mockRequest.mockResolvedValue({
        data: {
          results: [
            {
              connection_id: 'conn-1',
              state: 'active',
              alias: 'test',
              their_label: 'jamie',
              invitation_msg_id: 'invi-msg-1',
              created_at: '2026-09-08T23:05:07.503811Z',
              updated_at: '2026-09-08T23:05:07.638608Z',
            },
          ],
        },
      });

      const result = await adapter.list(context, {
        invitationId: 'invi-msg-1',
        state: ConnectionState.Active,
        alias: 'test',
        limit: 10,
        offset: 0,
      });

      expect(result).toEqual([
        {
          id: 'conn-1',
          externalId: 'conn-1',
          state: 'active',
          alias: 'test',
          protocol: 'didcomm-v1',
          theirLabel: 'jamie',
          invitationId: 'invi-msg-1',
          createdAt: '2026-09-08T23:05:07.503811Z',
          updatedAt: '2026-09-08T23:05:07.638608Z',
        },
      ]);
      expect(mockGetToken).toHaveBeenCalledWith(context);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://traction.example.com/connections',
        headers: { Authorization: 'Bearer token-1' },
        params: {
          invitation_msg_id: 'invi-msg-1',
          alias: 'test',
          state: 'active',
          limit: 10,
          offset: 0,
        },
      });
    });

    it('maps a 5xx response to ConnectorUnavailableError', async () => {
      const axiosError = Object.assign(new Error('Bad Gateway'), {
        isAxiosError: true,
        response: { status: 502 },
      });
      mockRequest.mockRejectedValue(axiosError);

      await expect(adapter.list(context, {})).rejects.toThrow(
        ConnectorUnavailableError,
      );
    });
  });

  describe('getById', () => {
    const context = {
      connectorId: 'connector-1',
      tenantId: 'tenant-1',
      endpointUrl: 'https://traction.example.com',
      credentials: { apiKey: 'key-1', tractionTenantId: 'traction-tenant-1' },
    };

    it('fetches and maps a single connection', async () => {
      mockRequest.mockResolvedValue({
        data: {
          connection_id: 'conn-1',
          state: 'completed',
          created_at: '2026-09-08T23:05:07.503811Z',
          updated_at: '2026-09-08T23:05:07.638608Z',
        },
      });

      const result = await adapter.getById(context, 'conn-1');

      expect(result).toEqual({
        id: 'conn-1',
        externalId: 'conn-1',
        state: 'completed',
        alias: undefined,
        protocol: 'didcomm-v1',
        theirLabel: undefined,
        theirDid: undefined,
        createdAt: '2026-09-08T23:05:07.503811Z',
        updatedAt: '2026-09-08T23:05:07.638608Z',
      });
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://traction.example.com/connections/conn-1',
        headers: { Authorization: 'Bearer token-1' },
      });
    });

    it('maps a 5xx response to ConnectorUnavailableError', async () => {
      const axiosError = Object.assign(new Error('Bad Gateway'), {
        isAxiosError: true,
        response: { status: 502 },
      });
      mockRequest.mockRejectedValue(axiosError);

      await expect(adapter.getById(context, 'conn-1')).rejects.toThrow(
        ConnectorUnavailableError,
      );
    });
  });

  describe('deleteById', () => {
    const context = {
      connectorId: 'connector-1',
      tenantId: 'tenant-1',
      endpointUrl: 'https://traction.example.com',
      credentials: { apiKey: 'key-1', tractionTenantId: 'traction-tenant-1' },
    };

    it('deletes a connection on the connector', async () => {
      mockRequest.mockResolvedValue({ data: {} });

      await adapter.deleteById(context, 'conn-1');

      expect(mockGetToken).toHaveBeenCalledWith(context);
      expect(mockRequest).toHaveBeenCalledWith({
        method: 'DELETE',
        url: 'https://traction.example.com/connections/conn-1',
        headers: { Authorization: 'Bearer token-1' },
      });
    });

    it('maps a 5xx response to ConnectorUnavailableError', async () => {
      const axiosError = Object.assign(new Error('Bad Gateway'), {
        isAxiosError: true,
        response: { status: 502 },
      });
      mockRequest.mockRejectedValue(axiosError);

      await expect(adapter.deleteById(context, 'conn-1')).rejects.toThrow(
        ConnectorUnavailableError,
      );
    });

    it('treats a 404 response as already deleted rather than an error', async () => {
      const axiosError = Object.assign(new Error('Not Found'), {
        isAxiosError: true,
        response: { status: 404 },
      });
      mockRequest.mockRejectedValue(axiosError);

      await expect(
        adapter.deleteById(context, 'conn-1'),
      ).resolves.toBeUndefined();
    });
  });

  describe('publishRevocations', () => {
    const context = {
      connectorId: 'connector-1',
      tenantId: 'tenant-1',
      endpointUrl: 'https://traction.example.com',
      credentials: { apiKey: 'key-1', tractionTenantId: 'traction-tenant-1' },
    };
    const headers = { Authorization: 'Bearer token-1' };
    const revokeUrl =
      'https://traction.example.com/anoncreds/revocation/revoke';
    const publishUrl =
      'https://traction.example.com/anoncreds/revocation/publish-revocations';
    const recordUrl =
      'https://traction.example.com/anoncreds/revocation/credential-record';
    const indyRecsUrl = (revRegId: string): string =>
      `https://traction.example.com/anoncreds/revocation/registry/${encodeURIComponent(revRegId)}/issued/indy_recs`;
    const axiosError = (status: number): Error =>
      Object.assign(new Error('Traction error'), {
        isAxiosError: true,
        response: { status },
      });

    type RequestConfig = { method: string; url: string; data?: unknown };
    const respond = (handler: (config: RequestConfig) => unknown): void => {
      mockRequest.mockImplementation((config: RequestConfig) =>
        Promise.resolve({ data: handler(config) }),
      );
    };
    const outcomesOf = (
      ...expected: readonly [string, string, EntryOutcome['kind']][]
    ): unknown => ({
      outcomes: expected.map(
        ([statusListId, index, kind]): unknown =>
          expect.objectContaining({
            entry: expect.objectContaining({ statusListId, index }) as unknown,
            kind,
          }) as unknown,
      ),
    });

    it('queues each entry with an explicit notify flag, then publishes only those entries', async () => {
      respond(({ url }) => {
        if (url === publishUrl) {
          return { rrid2crid: { 'rev-reg-1': ['1', '2'], 'rev-reg-2': [3] } };
        }
        if (url === recordUrl) {
          return { result: { state: 'revoked' } };
        }
        if (url === indyRecsUrl('rev-reg-1')) {
          return {
            rev_reg_delta: { value: { revoked: ['1', '2'] } },
          };
        }
        if (url === indyRecsUrl('rev-reg-2')) {
          return {
            rev_reg_delta: { value: { revoked: ['3'] } },
          };
        }
        return {};
      });

      const result = await adapter.publishRevocations(context, {
        entries: [
          {
            statusListId: 'rev-reg-1',
            index: '1',
            notifyConnectionId: 'conn-1',
          },
          { statusListId: 'rev-reg-1', index: '2' },
          { statusListId: 'rev-reg-2', index: '3' },
        ],
      });

      expect(mockGetToken).toHaveBeenCalledWith(context);
      expect(mockRequest).toHaveBeenNthCalledWith(
        1,
        {
          method: 'POST',
          url: revokeUrl,
          headers,
          data: {
            rev_reg_id: 'rev-reg-1',
            cred_rev_id: '1',
            publish: false,
            notify: true,
            connection_id: 'conn-1',
            notify_version: 'v1_0',
          },
          maxRedirects: 0,
        },
        false,
      );
      expect(mockRequest).toHaveBeenNthCalledWith(
        2,
        {
          method: 'POST',
          url: revokeUrl,
          headers,
          data: {
            rev_reg_id: 'rev-reg-1',
            cred_rev_id: '2',
            publish: false,
            notify: false,
          },
          maxRedirects: 0,
        },
        false,
      );
      expect(mockRequest).toHaveBeenNthCalledWith(
        4,
        {
          method: 'POST',
          url: publishUrl,
          headers,
          data: { rrid2crid: { 'rev-reg-1': ['1', '2'], 'rev-reg-2': ['3'] } },
          maxRedirects: 0,
        },
        false,
      );
      expect(mockRequest).toHaveBeenCalledTimes(9);
      expect(result).toEqual(
        outcomesOf(
          ['rev-reg-1', '1', 'published'],
          ['rev-reg-1', '2', 'published'],
          ['rev-reg-2', '3', 'published'],
        ),
      );
    });

    it('skips entries Traction rejects and publishes the rest', async () => {
      mockRequest.mockImplementation(
        (config: RequestConfig & { params?: { rev_reg_id?: string } }) => {
          const data = config.data as { rev_reg_id?: string } | undefined;
          if (config.url === revokeUrl && data?.rev_reg_id === 'unknown') {
            return Promise.reject(
              Object.assign(axiosError(400), {
                response: {
                  status: 400,
                  data: '400: No revocation registry record found for id unknown',
                },
              }),
            );
          }
          if (config.url === recordUrl) {
            return Promise.resolve({
              data: {
                result: {
                  state:
                    config.params?.rev_reg_id === 'rev-reg-1'
                      ? 'revoked'
                      : 'issued',
                },
              },
            });
          }
          if (config.url === indyRecsUrl('rev-reg-1')) {
            return Promise.resolve({
              data: { rev_reg_delta: { value: { revoked: ['1'] } } },
            });
          }
          return Promise.resolve({
            data:
              config.url === publishUrl
                ? { rrid2crid: { 'rev-reg-1': ['1'] } }
                : {},
          });
        },
      );

      const result = await adapter.publishRevocations(context, {
        entries: [
          { statusListId: 'unknown', index: '9' },
          { statusListId: 'rev-reg-1', index: '1' },
        ],
      });

      expect(mockRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          url: publishUrl,
          data: { rrid2crid: { 'rev-reg-1': ['1'] } },
        }),
        false,
      );
      expect(result).toEqual(
        outcomesOf(
          ['unknown', '9', 'rejected'],
          ['rev-reg-1', '1', 'published'],
        ),
      );
      expect(result.outcomes[0]).toMatchObject({
        error: { code: 'REVOCATION_REGISTRY_NOT_FOUND' },
      });
    });

    it('treats revoke auth failures as connector outages and does not publish', async () => {
      mockRequest.mockImplementation((config: RequestConfig) => {
        const data = config.data as { rev_reg_id?: string } | undefined;
        if (config.url === revokeUrl && data?.rev_reg_id === 'auth-fail') {
          return Promise.reject(axiosError(401));
        }
        return Promise.resolve({
          data:
            config.url === publishUrl
              ? { rrid2crid: { 'rev-reg-1': ['1'] } }
              : {},
        });
      });

      await expect(
        adapter.publishRevocations(context, {
          entries: [
            { statusListId: 'auth-fail', index: '9' },
            { statusListId: 'rev-reg-1', index: '1' },
          ],
        }),
      ).rejects.toBeInstanceOf(ConnectorUnavailableError);

      expect(mockRequest).not.toHaveBeenCalledWith(
        expect.objectContaining({ url: publishUrl }),
        false,
      );
    });

    it('does not call publish-revocations when Traction rejects every entry, and reconciles already-revoked records', async () => {
      mockRequest.mockImplementation((config: RequestConfig) => {
        if (config.url === revokeUrl) {
          return Promise.reject(axiosError(400));
        }
        if (config.url === recordUrl) {
          const params = (config as { params?: { cred_rev_id?: string } })
            .params;
          return Promise.resolve({
            data: {
              result: {
                state: params?.cred_rev_id === '7' ? 'revoked' : 'issued',
              },
            },
          });
        }
        if (config.url === indyRecsUrl('rev-reg-1')) {
          return Promise.resolve({
            data: { rev_reg_delta: { value: { revoked: ['7'] } } },
          });
        }
        return Promise.resolve({ data: {} });
      });

      await expect(
        adapter.publishRevocations(context, {
          entries: [
            { statusListId: 'rev-reg-1', index: '7' },
            { statusListId: 'unknown', index: '9' },
          ],
        }),
      ).resolves.toEqual(
        outcomesOf(
          ['rev-reg-1', '7', 'published'],
          ['unknown', '9', 'rejected'],
        ),
      );
      expect(mockRequest).not.toHaveBeenCalledWith(
        expect.objectContaining({ url: publishUrl }),
        false,
      );
    });

    it('returns pending when publish-revocations returns rrid2crid but records are not revoked yet (endorsement STATE_WAIT)', async () => {
      respond(({ url }) => {
        if (url === publishUrl) {
          return { rrid2crid: { 'rev-reg-1': ['1'] } };
        }
        if (url === recordUrl) {
          return { result: { state: 'issued' } };
        }
        return {};
      });

      await expect(
        adapter.publishRevocations(context, {
          entries: [{ statusListId: 'rev-reg-1', index: '1' }],
        }),
      ).resolves.toEqual(outcomesOf(['rev-reg-1', '1', 'pending']));
    });

    it('preserves confirmed entries when a credential-record lookup fails for another entry', async () => {
      mockRequest.mockImplementation(
        (config: RequestConfig & { params?: { cred_rev_id?: string } }) => {
          if (config.url === publishUrl) {
            return Promise.resolve({
              data: { rrid2crid: { 'rev-reg-1': ['1'] } },
            });
          }
          if (config.url === recordUrl) {
            if (config.params?.cred_rev_id === '2') {
              return Promise.reject(axiosError(404));
            }
            return Promise.resolve({ data: { result: { state: 'revoked' } } });
          }
          if (config.url === indyRecsUrl('rev-reg-1')) {
            return Promise.resolve({
              data: { rev_reg_delta: { value: { revoked: ['1'] } } },
            });
          }
          return Promise.resolve({ data: {} });
        },
      );

      await expect(
        adapter.publishRevocations(context, {
          entries: [
            { statusListId: 'rev-reg-1', index: '1' },
            { statusListId: 'rev-reg-1', index: '2' },
          ],
        }),
      ).resolves.toEqual(
        outcomesOf(
          ['rev-reg-1', '1', 'published'],
          ['rev-reg-1', '2', 'unpublished'],
        ),
      );
    });

    it('reports entries an earlier attempt already published, using their revocation record', async () => {
      respond(({ url, ...config }) => {
        if (url === publishUrl) return { rrid2crid: {} };
        if (url === recordUrl) {
          const params = (config as { params?: { cred_rev_id?: string } })
            .params;
          return {
            result: {
              state: params?.cred_rev_id === '1' ? 'revoked' : 'issued',
            },
          };
        }
        if (url === indyRecsUrl('rev-reg-1')) {
          return { rev_reg_delta: { value: { revoked: ['1'] } } };
        }
        return {};
      });

      const result = await adapter.publishRevocations(context, {
        entries: [
          { statusListId: 'rev-reg-1', index: '1' },
          { statusListId: 'rev-reg-1', index: '2' },
        ],
      });

      expect(mockRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: recordUrl,
        headers,
        params: { rev_reg_id: 'rev-reg-1', cred_rev_id: '1' },
        maxRedirects: 0,
      });
      expect(result).toEqual(
        outcomesOf(
          ['rev-reg-1', '1', 'published'],
          ['rev-reg-1', '2', 'unpublished'],
        ),
      );
    });

    it('returns pending when credential-record is revoked but ledger finality is not confirmed yet', async () => {
      respond(({ url }) => {
        if (url === publishUrl) {
          return { rrid2crid: { 'rev-reg-1': ['1'] } };
        }
        if (url === recordUrl) {
          return { result: { state: 'revoked' } };
        }
        if (url === indyRecsUrl('rev-reg-1')) {
          return { rev_reg_delta: { value: { revoked: [] } } };
        }
        return {};
      });

      await expect(
        adapter.publishRevocations(context, {
          entries: [{ statusListId: 'rev-reg-1', index: '1' }],
        }),
      ).resolves.toEqual(outcomesOf(['rev-reg-1', '1', 'pending']));
    });

    it('throws ValidationError when Traction returns a malformed publish response', async () => {
      respond(({ url }) =>
        url === publishUrl ? { rrid2crid: 'invalid' } : {},
      );

      await expect(
        adapter.publishRevocations(context, {
          entries: [{ statusListId: 'rev-reg-1', index: '1' }],
        }),
      ).rejects.toBeInstanceOf(ValidationError);
    });

    it.each([
      ['empty string', ['']],
      ['negative integer', [-1]],
      ['non-integer number', [1.5]],
      ['unsafe integer', [Number.MAX_SAFE_INTEGER + 1]],
    ])(
      'throws ValidationError when rrid2crid contains an invalid %s entry',
      async (_label, invalidEntries) => {
        respond(({ url }) =>
          url === publishUrl
            ? { rrid2crid: { 'rev-reg-1': invalidEntries } }
            : {},
        );

        await expect(
          adapter.publishRevocations(context, {
            entries: [{ statusListId: 'rev-reg-1', index: '1' }],
          }),
        ).rejects.toBeInstanceOf(ValidationError);
      },
    );

    it.each([
      [400, ValidationError],
      [401, ConnectorUnavailableError],
      [403, ConnectorUnavailableError],
      [404, BackendNotFoundError],
      [503, ConnectorUnavailableError],
    ])(
      'maps HTTP %s errors from the publish call to %p',
      async (status, expectedError) => {
        mockRequest.mockImplementation((config: RequestConfig) =>
          config.url === publishUrl
            ? Promise.reject(axiosError(status))
            : Promise.resolve({ data: {} }),
        );

        await expect(
          adapter.publishRevocations(context, {
            entries: [{ statusListId: 'rev-reg-1', index: '1' }],
          }),
        ).rejects.toBeInstanceOf(expectedError);
      },
    );

    it('propagates connector outages from the revoke call without publishing', async () => {
      mockRequest.mockRejectedValue(axiosError(503));

      await expect(
        adapter.publishRevocations(context, {
          entries: [{ statusListId: 'rev-reg-1', index: '1' }],
        }),
      ).rejects.toBeInstanceOf(ConnectorUnavailableError);
      expect(mockRequest).toHaveBeenCalledTimes(1);
    });
  });
});
