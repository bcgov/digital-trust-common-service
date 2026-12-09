import { CredentialFormat } from '@app/credential-ports';

import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { OperationState } from '../operation/operation.entity';

import {
  buildPublishRevocationsOperationRequest,
  normalizePublishRevocationsFilter,
  planProfileRevocationPublish,
  planTenantRevocationPublish,
  PublishNoopReason,
  PublishPlanErrorKind,
  PublishPlanKind,
  resolvePublishStatus,
  summarizePublishOutcomes,
  TargetPublishStatus,
  toPublishablePortFormat,
} from './credential-revocation-publish.pure';
import type {
  PublishableDefinition,
  TargetPublishOutcome,
} from './credential-revocation-publish.pure';

describe('credential-revocation-publish pure core', () => {
  const tenantId = '123e4567-e89b-12d3-a456-426614174001';
  const profileId = '123e4567-e89b-12d3-a456-426614174002';
  const definitionId = '123e4567-e89b-12d3-a456-426614174003';
  const connectorId = '123e4567-e89b-12d3-a456-426614174004';
  const secondConnectorId = '123e4567-e89b-12d3-a456-426614174005';
  const externalCredDefId =
    'did:indy:bcovrin:test:abc/anoncreds/v0/CLAIM_DEF/1/default';

  const makeDefinition = (
    overrides: Partial<PublishableDefinition> = {},
  ): PublishableDefinition => ({
    id: definitionId,
    format: CredentialDefinitionFormat.ANONCREDS,
    connectorId,
    externalId: externalCredDefId,
    ...overrides,
  });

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

  describe('planProfileRevocationPublish', () => {
    it('returns an issuance_profile_not_found error when profile is null', () => {
      expect(
        planProfileRevocationPublish({
          issuanceProfileId: profileId,
          profile: null,
          definition: null,
        }),
      ).toEqual({
        ok: false,
        error: {
          kind: PublishPlanErrorKind.ISSUANCE_PROFILE_NOT_FOUND,
          issuanceProfileId: profileId,
        },
      });
    });

    it('returns a credential_definition_not_found error when definition is null', () => {
      expect(
        planProfileRevocationPublish({
          issuanceProfileId: profileId,
          profile: { credentialDefinitionId: definitionId },
          definition: null,
        }),
      ).toEqual({
        ok: false,
        error: {
          kind: PublishPlanErrorKind.CREDENTIAL_DEFINITION_NOT_FOUND,
          credentialDefinitionId: definitionId,
        },
      });
    });

    it('returns an unsupported_format error for non-publishable credential formats', () => {
      expect(
        planProfileRevocationPublish({
          issuanceProfileId: profileId,
          profile: { credentialDefinitionId: definitionId },
          definition: makeDefinition({
            format: CredentialDefinitionFormat.SD_JWT,
          }),
        }),
      ).toEqual({
        ok: false,
        error: {
          kind: PublishPlanErrorKind.UNSUPPORTED_FORMAT,
          format: CredentialDefinitionFormat.SD_JWT,
        },
      });
    });

    it('returns a noop plan when the definition is not yet registered on a connector', () => {
      expect(
        planProfileRevocationPublish({
          issuanceProfileId: profileId,
          profile: { credentialDefinitionId: definitionId },
          definition: makeDefinition({ externalId: null }),
        }),
      ).toEqual({
        ok: true,
        value: {
          kind: PublishPlanKind.NOOP,
          reason: PublishNoopReason.DEFINITION_NOT_REGISTERED,
        },
      });
    });

    it('plans a scoped publish target for a registered AnonCreds definition', () => {
      expect(
        planProfileRevocationPublish({
          issuanceProfileId: profileId,
          profile: { credentialDefinitionId: definitionId },
          definition: makeDefinition(),
        }),
      ).toEqual({
        ok: true,
        value: {
          kind: PublishPlanKind.PUBLISH,
          targets: [
            {
              connectorId,
              format: CredentialFormat.AnonCreds,
              credentialDefinitionId: externalCredDefId,
            },
          ],
        },
      });
    });
  });

  describe('planTenantRevocationPublish', () => {
    it('returns a noop plan when no publishable definitions exist', () => {
      const definitions = [
        makeDefinition({ format: CredentialDefinitionFormat.SD_JWT }),
        makeDefinition({ externalId: null }),
        makeDefinition({ connectorId: null }),
      ];

      expect(planTenantRevocationPublish(definitions)).toEqual({
        kind: PublishPlanKind.NOOP,
        reason: PublishNoopReason.NO_PUBLISHABLE_DEFINITIONS,
      });
    });

    it('deduplicates publishable definitions by connector and format', () => {
      const definitions = [
        makeDefinition({ id: 'def-1', connectorId }),
        makeDefinition({ id: 'def-2', connectorId, externalId: 'cred-def-2' }),
        makeDefinition({
          id: 'def-3',
          connectorId: secondConnectorId,
          externalId: 'cred-def-3',
        }),
        makeDefinition({
          id: 'def-4',
          format: CredentialDefinitionFormat.W3C_VC,
        }),
      ];

      expect(planTenantRevocationPublish(definitions)).toEqual({
        kind: PublishPlanKind.PUBLISH,
        targets: [
          { connectorId, format: CredentialFormat.AnonCreds },
          {
            connectorId: secondConnectorId,
            format: CredentialFormat.AnonCreds,
          },
        ],
      });
    });
  });

  describe('summarizePublishOutcomes', () => {
    it('completes with zero published revocations for an empty outcome list', () => {
      expect(summarizePublishOutcomes([], { issuanceProfileId: null })).toEqual(
        {
          state: OperationState.COMPLETED,
          publishedCount: 0,
          result: {
            publishedCount: 0,
            published: {},
          },
        },
      );
    });

    it('merges and deduplicates published revocation IDs across targets', () => {
      const outcomes: readonly TargetPublishOutcome[] = [
        {
          status: TargetPublishStatus.PUBLISHED,
          connectorId,
          format: CredentialFormat.AnonCreds,
          published: { 'rev-reg-1': ['1', '2'] },
        },
        {
          status: TargetPublishStatus.PUBLISHED,
          connectorId: secondConnectorId,
          format: CredentialFormat.AnonCreds,
          published: { 'rev-reg-1': ['2', '3'], 'rev-reg-2': ['4'] },
        },
      ];

      expect(
        summarizePublishOutcomes(outcomes, { issuanceProfileId: profileId }),
      ).toEqual({
        state: OperationState.COMPLETED,
        publishedCount: 4,
        result: {
          publishedCount: 4,
          published: {
            'rev-reg-1': ['1', '2', '3'],
            'rev-reg-2': ['4'],
          },
          issuanceProfileId: profileId,
        },
      });
    });

    it('marks the summary failed while preserving partial published results', () => {
      const outcomes: readonly TargetPublishOutcome[] = [
        {
          status: TargetPublishStatus.PUBLISHED,
          connectorId,
          format: CredentialFormat.AnonCreds,
          published: { 'rev-reg-1': ['1'] },
        },
        {
          status: TargetPublishStatus.FAILED,
          connectorId: secondConnectorId,
          format: CredentialFormat.AnonCreds,
          code: 'CONNECTOR_UNAVAILABLE',
          message: 'Traction unreachable',
        },
      ];

      expect(
        summarizePublishOutcomes(outcomes, { issuanceProfileId: null }),
      ).toEqual({
        state: OperationState.FAILED,
        publishedCount: 1,
        result: {
          code: 'CONNECTOR_UNAVAILABLE',
          message: 'Traction unreachable',
          publishedCount: 1,
          published: { 'rev-reg-1': ['1'] },
          failures: [
            {
              connectorId: secondConnectorId,
              format: CredentialFormat.AnonCreds,
              code: 'CONNECTOR_UNAVAILABLE',
              message: 'Traction unreachable',
            },
          ],
        },
      });
    });
  });

  it('uses a declared operation type', () => {
    expect(OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH).toBe(
      'credential.revocation-publish',
    );
  });
});
