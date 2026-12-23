import {
  CredentialFormat,
  RevocationRejectedError,
} from '@app/credential-ports';
import type { EntryOutcome } from '@app/credential-ports';

import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { OperationState } from '../operation/operation.entity';

import {
  buildPublishRevocationsOperationRequest,
  deriveBatchStatus,
  normalizePublishRevocationsFilter,
  planCredentialRevocationPublish,
  resolvePublishStatus,
  resolveTargetPublishOutcome,
  summarizePublishOutcomes,
  TargetPublishStatus,
  toPublishablePortFormat,
} from './credential-revocation-publish.pure';
import type {
  PendingRevocationCredential,
  PublishTarget,
} from './credential-revocation-publish.pure';

describe('credential-revocation-publish pure core', () => {
  const tenantId = '123e4567-e89b-12d3-a456-426614174001';
  const profileId = '123e4567-e89b-12d3-a456-426614174002';
  const connectorId = '123e4567-e89b-12d3-a456-426614174004';
  const secondConnectorId = '123e4567-e89b-12d3-a456-426614174005';

  const makeCredential = (
    id: string,
    overrides: Partial<PendingRevocationCredential> & {
      revRegId?: string | null;
      credRevId?: string | null;
    } = {},
  ): PendingRevocationCredential => {
    const { revRegId = 'rev-reg-1', credRevId = '1', ...rest } = overrides;
    return {
      id,
      connectorId,
      format: CredentialDefinitionFormat.ANONCREDS,
      metadata: {
        _issuance: { rev_reg_id: revRegId, cred_rev_id: credRevId },
      },
      connection: null,
      ...rest,
    };
  };

  describe('normalizePublishRevocationsFilter', () => {
    it('maps an omitted profile to a null filter', () => {
      expect(normalizePublishRevocationsFilter({})).toEqual({
        issuanceProfileId: null,
      });
    });

    it('keeps the requested profile', () => {
      expect(
        normalizePublishRevocationsFilter({ issuanceProfileId: profileId }),
      ).toEqual({ issuanceProfileId: profileId });
    });

    it('does not mutate its input', () => {
      const input = Object.freeze({ issuanceProfileId: profileId });

      expect(() => normalizePublishRevocationsFilter(input)).not.toThrow();
    });
  });

  describe('resolvePublishStatus', () => {
    it.each([
      [OperationState.PENDING, 202],
      [OperationState.PROCESSING, 202],
      [OperationState.COMPLETED, 200],
      [OperationState.FAILED, 200],
    ])('maps %s to %i', (state, expected) => {
      expect(resolvePublishStatus(state)).toBe(expected);
    });
  });

  describe('buildPublishRevocationsOperationRequest', () => {
    it('omits the body filter when no profile is requested', () => {
      expect(
        buildPublishRevocationsOperationRequest(tenantId, {
          issuanceProfileId: null,
        }),
      ).toEqual({
        method: 'POST',
        path: `/api/v1/tenants/${tenantId}/credentials/publish-revocations`,
        body: {},
      });
    });

    it('echoes the profile filter in wire casing', () => {
      expect(
        buildPublishRevocationsOperationRequest(tenantId, {
          issuanceProfileId: profileId,
        }).body,
      ).toEqual({ issuance_profile_id: profileId });
    });
  });

  describe('toPublishablePortFormat', () => {
    it('maps AnonCreds to the port credential format', () => {
      expect(
        toPublishablePortFormat(CredentialDefinitionFormat.ANONCREDS),
      ).toBe(CredentialFormat.AnonCreds);
    });

    it.each([
      CredentialDefinitionFormat.SD_JWT,
      CredentialDefinitionFormat.MDL,
      CredentialDefinitionFormat.W3C_VC,
    ])('returns null for unsupported format %s', (format) => {
      expect(toPublishablePortFormat(format)).toBeNull();
    });
  });

  describe('planCredentialRevocationPublish', () => {
    it('groups entries per connector and passes the holder connection for notification', () => {
      const plan = planCredentialRevocationPublish([
        makeCredential('cred-1', {
          connection: { externalConnectionId: 'acapy-conn-1' },
        }),
        makeCredential('cred-2', { revRegId: 'rev-reg-2', credRevId: '4' }),
        makeCredential('cred-3', { connectorId: secondConnectorId }),
      ]);

      expect(plan.failures).toEqual([]);
      expect(plan.targets).toEqual([
        {
          connectorId,
          format: CredentialFormat.AnonCreds,
          entries: [
            {
              credentialId: 'cred-1',
              statusListId: 'rev-reg-1',
              index: '1',
              notifyConnectionId: 'acapy-conn-1',
            },
            { credentialId: 'cred-2', statusListId: 'rev-reg-2', index: '4' },
          ],
        },
        {
          connectorId: secondConnectorId,
          format: CredentialFormat.AnonCreds,
          entries: [
            { credentialId: 'cred-3', statusListId: 'rev-reg-1', index: '1' },
          ],
        },
      ]);
    });

    it('reports credentials without a recorded status list entry as failures', () => {
      const plan = planCredentialRevocationPublish([
        makeCredential('no-metadata', { metadata: {} }),
        makeCredential('partial', { credRevId: null }),
        makeCredential('non-revocable', { revRegId: null, credRevId: null }),
      ]);

      expect(plan.targets).toEqual([]);
      expect(plan.failures).toEqual([
        expect.objectContaining({
          code: 'REVOCATION_IDENTIFIERS_MISSING',
          credentialIds: ['no-metadata', 'partial'],
        }),
        expect.objectContaining({
          code: 'REVOCATION_NOT_SUPPORTED',
          credentialIds: ['non-revocable'],
        }),
      ]);
    });

    it('ignores formats that cannot be published', () => {
      expect(
        planCredentialRevocationPublish([
          makeCredential('sd-jwt', {
            format: CredentialDefinitionFormat.SD_JWT,
          }),
        ]),
      ).toEqual({ targets: [], failures: [] });
    });
  });

  describe('deriveBatchStatus', () => {
    const entry = { statusListId: 'rev-reg-1', index: '1' };

    it.each([
      ['published', ['published', 'published']],
      ['partial', ['published', 'pending']],
      ['pending', ['pending', 'unpublished']],
      ['unpublished', ['unpublished']],
      ['partial', ['published', 'rejected']],
      ['pending', ['pending', 'rejected']],
      ['unpublished', ['rejected', 'rejected']],
    ] as const)('derives %s from %j', (expected, kinds) => {
      expect(
        deriveBatchStatus(
          kinds.map((kind): EntryOutcome =>
            kind === 'rejected'
              ? { entry, kind, error: new RevocationRejectedError() }
              : { entry, kind },
          ),
        ),
      ).toBe(expected);
    });
  });

  describe('resolveTargetPublishOutcome', () => {
    const target: PublishTarget = {
      connectorId,
      format: CredentialFormat.AnonCreds,
      entries: [
        { credentialId: 'cred-1', statusListId: 'rev-reg-1', index: '1' },
        { credentialId: 'cred-2', statusListId: 'rev-reg-1', index: '2' },
        { credentialId: 'cred-3', statusListId: 'rev-reg-1', index: '3' },
      ],
    };
    const published = (statusListId: string, index: string): EntryOutcome => ({
      entry: { statusListId, index },
      kind: 'published',
    });
    const other = (
      index: string,
      kind: 'pending' | 'unpublished',
    ): EntryOutcome => ({
      entry: { statusListId: 'rev-reg-1', index },
      kind,
    });
    const rejected = (index: string): EntryOutcome => ({
      entry: { statusListId: 'rev-reg-1', index },
      kind: 'rejected',
      error: new RevocationRejectedError(),
    });

    it('maps published entries back to credentials and ignores unrequested ones', () => {
      expect(
        resolveTargetPublishOutcome(target, [
          published('rev-reg-1', '1'),
          published('rev-reg-1', '7'),
          published('rev-reg-9', '2'),
          rejected('2'),
        ]),
      ).toEqual({
        status: TargetPublishStatus.PUBLISHED,
        connectorId,
        format: CredentialFormat.AnonCreds,
        published: { 'rev-reg-1': ['1'] },
        revokedCredentialIds: ['cred-1'],
        unpublished: [
          expect.objectContaining({
            code: 'REVOCATION_REJECTED',
            credentialIds: ['cred-2'],
          }),
          expect.objectContaining({
            code: 'REVOCATION_NOT_PUBLISHED',
            credentialIds: ['cred-3'],
          }),
        ],
      });
    });

    it('reports a deferred batch without hiding rejections', () => {
      expect(
        resolveTargetPublishOutcome(target, [
          other('1', 'pending'),
          rejected('2'),
          other('3', 'unpublished'),
        ]).unpublished.map(({ code, credentialIds }) => [code, credentialIds]),
      ).toEqual([
        ['ASYNC_PUBLISH_UNSUPPORTED', ['cred-1']],
        ['REVOCATION_REJECTED', ['cred-2']],
        ['REVOCATION_NOT_PUBLISHED', ['cred-3']],
      ]);
    });

    it('classifies each entry by its own outcome, not the rest of the batch', () => {
      const codes = (outcomes: EntryOutcome[]) =>
        resolveTargetPublishOutcome(target, outcomes).unpublished.map(
          ({ code, credentialIds }) => [code, credentialIds],
        );

      expect(
        codes([
          published('rev-reg-1', '1'),
          other('2', 'pending'),
          published('rev-reg-1', '3'),
        ]),
      ).toEqual([['ASYNC_PUBLISH_UNSUPPORTED', ['cred-2']]]);
      expect(
        codes([
          other('1', 'pending'),
          other('2', 'unpublished'),
          published('rev-reg-1', '3'),
        ]),
      ).toEqual([
        ['ASYNC_PUBLISH_UNSUPPORTED', ['cred-1']],
        ['REVOCATION_NOT_PUBLISHED', ['cred-2']],
      ]);
    });
  });

  describe('summarizePublishOutcomes', () => {
    const filter = { issuanceProfileId: null };

    it('completes with zero published revocations for an empty outcome list', () => {
      expect(summarizePublishOutcomes([], filter)).toEqual({
        state: OperationState.COMPLETED,
        publishedCount: 0,
        result: { publishedCount: 0, published: {}, revokedCredentialIds: [] },
      });
    });

    it('counts revoked credentials and merges registries across targets', () => {
      const summary = summarizePublishOutcomes(
        [
          {
            status: TargetPublishStatus.PUBLISHED,
            connectorId,
            format: CredentialFormat.AnonCreds,
            published: { 'rev-reg-1': ['1'] },
            revokedCredentialIds: ['cred-1'],
            unpublished: [],
          },
          {
            status: TargetPublishStatus.PUBLISHED,
            connectorId: secondConnectorId,
            format: CredentialFormat.AnonCreds,
            published: { 'rev-reg-1': ['2'] },
            revokedCredentialIds: ['cred-2'],
            unpublished: [],
          },
        ],
        { issuanceProfileId: profileId },
      );

      expect(summary).toEqual({
        state: OperationState.COMPLETED,
        publishedCount: 2,
        result: {
          publishedCount: 2,
          published: { 'rev-reg-1': ['1', '2'] },
          revokedCredentialIds: ['cred-1', 'cred-2'],
          issuanceProfileId: profileId,
        },
      });
    });

    it('fails while preserving partial results, unpublished entries and plan failures', () => {
      const summary = summarizePublishOutcomes(
        [
          {
            status: TargetPublishStatus.PUBLISHED,
            connectorId,
            format: CredentialFormat.AnonCreds,
            published: { 'rev-reg-1': ['1'] },
            revokedCredentialIds: ['cred-1'],
            unpublished: [
              {
                code: 'REVOCATION_NOT_PUBLISHED',
                message: 'Connector did not publish these revocations',
                credentialIds: ['cred-2'],
              },
            ],
          },
          {
            status: TargetPublishStatus.FAILED,
            connectorId: secondConnectorId,
            format: CredentialFormat.AnonCreds,
            code: 'CONNECTOR_UNAVAILABLE',
            message: 'down',
            credentialIds: ['cred-3'],
          },
        ],
        filter,
        [
          {
            code: 'REVOCATION_IDENTIFIERS_MISSING',
            message: 'missing',
            credentialIds: ['cred-4'],
          },
        ],
      );

      expect(summary.state).toBe(OperationState.FAILED);
      expect(summary.publishedCount).toBe(1);
      expect(summary.result).toEqual({
        code: 'REVOCATION_IDENTIFIERS_MISSING',
        message: 'missing',
        publishedCount: 1,
        published: { 'rev-reg-1': ['1'] },
        revokedCredentialIds: ['cred-1'],
        failures: [
          {
            code: 'REVOCATION_IDENTIFIERS_MISSING',
            message: 'missing',
            credentialIds: ['cred-4'],
          },
          {
            code: 'REVOCATION_NOT_PUBLISHED',
            message: 'Connector did not publish these revocations',
            credentialIds: ['cred-2'],
            connectorId,
            format: CredentialFormat.AnonCreds,
          },
          {
            code: 'CONNECTOR_UNAVAILABLE',
            message: 'down',
            credentialIds: ['cred-3'],
            connectorId: secondConnectorId,
            format: CredentialFormat.AnonCreds,
          },
        ],
      });
    });
  });

  it('uses a declared operation type', () => {
    expect(OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH).toBe(
      'credential.revocation-publish',
    );
  });
});
