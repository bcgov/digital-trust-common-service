import { API_BASE_PATH } from '../common/constants/api-version.constants';
import { OperationState } from '../operation/operation.entity';
import type { OperationRequest } from '../operation/operation.entity';

/**
 * Pure core of the publish-revocations contract: no Nest, database, clock, or
 * network access, so every function is deterministic and testable without
 * mocks. All I/O (repositories, adapters, operation persistence) belongs to
 * `CredentialRevocationPublishService`.
 */

export interface PublishRevocationsFilter {
  readonly issuanceProfileId: string | null;
}

export const normalizePublishRevocationsFilter = (dto: {
  readonly issuanceProfileId?: string;
}): PublishRevocationsFilter => ({
  issuanceProfileId: dto.issuanceProfileId ?? null,
});

/** In-flight publishing is 202; any terminal state resolved in the response. */
export const resolvePublishStatus = (state: OperationState): 200 | 202 =>
  state === OperationState.PENDING || state === OperationState.PROCESSING
    ? 202
    : 200;

export const buildPublishRevocationsOperationRequest = (
  tenantId: string,
  filter: PublishRevocationsFilter,
): OperationRequest => ({
  method: 'POST',
  path: `${API_BASE_PATH}/tenants/${tenantId}/credentials/publish-revocations`,
  body:
    filter.issuanceProfileId === null
      ? {}
      : { issuance_profile_id: filter.issuanceProfileId },
});
