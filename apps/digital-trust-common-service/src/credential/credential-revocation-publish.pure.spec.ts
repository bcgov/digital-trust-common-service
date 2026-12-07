import { OPERATION_TYPE } from '../operation/operation-type.constants';
import { OperationState } from '../operation/operation.entity';

import {
  buildPublishRevocationsOperationRequest,
  normalizePublishRevocationsFilter,
  resolvePublishStatus,
} from './credential-revocation-publish.pure';

describe('credential-revocation-publish pure core', () => {
  const tenantId = '123e4567-e89b-12d3-a456-426614174001';
  const profileId = '123e4567-e89b-12d3-a456-426614174002';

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

  it('uses a declared operation type', () => {
    expect(OPERATION_TYPE.CREDENTIAL_REVOCATION_PUBLISH).toBe(
      'credential.revocation-publish',
    );
  });
});
