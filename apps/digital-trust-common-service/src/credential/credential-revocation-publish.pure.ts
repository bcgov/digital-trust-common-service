import { CredentialFormat } from '@app/credential-ports';

import { API_BASE_PATH } from '../common/constants/api-version.constants';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { OperationState } from '../operation/operation.entity';
import type {
  OperationRequest,
  OperationResult,
} from '../operation/operation.entity';

export interface PublishRevocationsFilter {
  readonly issuanceProfileId: string | null;
}

export interface PublishableDefinition {
  readonly id: string;
  readonly format: CredentialDefinitionFormat;
  readonly connectorId?: string | null;
  readonly externalId?: string | null;
}

export interface PublishTarget {
  readonly connectorId: string;
  readonly format: CredentialFormat;
  readonly credentialDefinitionId?: string;
}

export enum PublishPlanKind {
  NOOP = 'noop',
  PUBLISH = 'publish',
}

export enum PublishNoopReason {
  NO_PUBLISHABLE_DEFINITIONS = 'no_publishable_definitions',
  DEFINITION_NOT_REGISTERED = 'definition_not_registered',
}

export enum PublishPlanErrorKind {
  ISSUANCE_PROFILE_NOT_FOUND = 'issuance_profile_not_found',
  CREDENTIAL_DEFINITION_NOT_FOUND = 'credential_definition_not_found',
  UNSUPPORTED_FORMAT = 'unsupported_format',
}

export type PublishRevocationsPlan =
  | {
      readonly kind: PublishPlanKind.NOOP;
      readonly reason: PublishNoopReason;
    }
  | {
      readonly kind: PublishPlanKind.PUBLISH;
      readonly targets: readonly [PublishTarget, ...PublishTarget[]];
    };

export type PublishRevocationsError =
  | {
      readonly kind: PublishPlanErrorKind.ISSUANCE_PROFILE_NOT_FOUND;
      readonly issuanceProfileId: string;
    }
  | {
      readonly kind: PublishPlanErrorKind.CREDENTIAL_DEFINITION_NOT_FOUND;
      readonly credentialDefinitionId: string;
    }
  | {
      readonly kind: PublishPlanErrorKind.UNSUPPORTED_FORMAT;
      readonly format: CredentialDefinitionFormat;
    };

export type PublishRevocationsPlanResult =
  | { readonly ok: true; readonly value: PublishRevocationsPlan }
  | { readonly ok: false; readonly error: PublishRevocationsError };

export interface ProfilePublishPlanInput {
  readonly issuanceProfileId: string;
  readonly profile: { readonly credentialDefinitionId: string } | null;
  readonly definition: PublishableDefinition | null;
}

export enum TargetPublishStatus {
  PUBLISHED = 'published',
  FAILED = 'failed',
}

export type TargetPublishOutcome =
  | {
      readonly status: TargetPublishStatus.PUBLISHED;
      readonly connectorId: string;
      readonly format: CredentialFormat;
      readonly published: Readonly<Record<string, readonly string[]>>;
    }
  | {
      readonly status: TargetPublishStatus.FAILED;
      readonly connectorId: string;
      readonly format: CredentialFormat;
      readonly code: string;
      readonly message: string;
    };

export interface TargetPublishFailure {
  readonly connectorId: string;
  readonly format: CredentialFormat;
  readonly code: string;
  readonly message: string;
}

export interface PublishExecutionSummary {
  readonly state: OperationState.COMPLETED | OperationState.FAILED;
  readonly publishedCount: number;
  readonly result: OperationResult;
}

const PUBLISHABLE_FORMAT_MAP: Readonly<
  Partial<Record<CredentialDefinitionFormat, CredentialFormat>>
> = {
  [CredentialDefinitionFormat.ANONCREDS]: CredentialFormat.AnonCreds,
};

export const toPublishablePortFormat = (
  format: CredentialDefinitionFormat,
): CredentialFormat | null => PUBLISHABLE_FORMAT_MAP[format] ?? null;

export const normalizePublishRevocationsFilter = (dto: {
  readonly issuanceProfileId?: string;
}): PublishRevocationsFilter => ({
  issuanceProfileId: dto.issuanceProfileId ?? null,
});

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

export const planProfileRevocationPublish = (
  input: ProfilePublishPlanInput,
): PublishRevocationsPlanResult => {
  if (!input.profile) {
    return {
      ok: false,
      error: {
        kind: PublishPlanErrorKind.ISSUANCE_PROFILE_NOT_FOUND,
        issuanceProfileId: input.issuanceProfileId,
      },
    };
  }

  if (!input.definition) {
    return {
      ok: false,
      error: {
        kind: PublishPlanErrorKind.CREDENTIAL_DEFINITION_NOT_FOUND,
        credentialDefinitionId: input.profile.credentialDefinitionId,
      },
    };
  }

  const portFormat = toPublishablePortFormat(input.definition.format);
  if (!portFormat) {
    return {
      ok: false,
      error: {
        kind: PublishPlanErrorKind.UNSUPPORTED_FORMAT,
        format: input.definition.format,
      },
    };
  }

  const { connectorId, externalId } = input.definition;

  if (!connectorId || !externalId) {
    return {
      ok: true,
      value: {
        kind: PublishPlanKind.NOOP,
        reason: PublishNoopReason.DEFINITION_NOT_REGISTERED,
      },
    };
  }

  const target: PublishTarget = {
    connectorId,
    format: portFormat,
    credentialDefinitionId: externalId,
  };

  return {
    ok: true,
    value: { kind: PublishPlanKind.PUBLISH, targets: [target] },
  };
};

export const planTenantRevocationPublish = (
  definitions: readonly PublishableDefinition[],
): PublishRevocationsPlan => {
  const targetEntries = definitions.flatMap(
    (definition): readonly (readonly [string, PublishTarget])[] => {
      const portFormat = toPublishablePortFormat(definition.format);
      const { connectorId, externalId } = definition;

      if (portFormat === null || !connectorId || !externalId) {
        return [];
      }

      const dedupeKey = `${connectorId}:${portFormat}`;
      return [[dedupeKey, { connectorId, format: portFormat }]];
    },
  );

  const [firstTarget, ...remainingTargets] = new Map(targetEntries).values();

  if (!firstTarget) {
    return {
      kind: PublishPlanKind.NOOP,
      reason: PublishNoopReason.NO_PUBLISHABLE_DEFINITIONS,
    };
  }

  return {
    kind: PublishPlanKind.PUBLISH,
    targets: [firstTarget, ...remainingTargets],
  };
};

const mergePublishedRegistries = (
  outcomes: readonly TargetPublishOutcome[],
): Readonly<Record<string, readonly string[]>> => {
  const publishedEntries = outcomes.flatMap((outcome) =>
    outcome.status === TargetPublishStatus.PUBLISHED
      ? Object.entries(outcome.published)
      : [],
  );
  const groupedByRegistry = Map.groupBy(
    publishedEntries,
    ([registryId]) => registryId,
  );

  return Object.fromEntries(
    [...groupedByRegistry.entries()].map(([registryId, entries]) => [
      registryId,
      [...new Set(entries.flatMap(([, revocationIds]) => revocationIds))],
    ]),
  );
};

export const summarizePublishOutcomes = (
  outcomes: readonly TargetPublishOutcome[],
  filter: PublishRevocationsFilter,
): PublishExecutionSummary => {
  const published = mergePublishedRegistries(outcomes);
  const publishedCount = Object.values(published).reduce(
    (total, revocationIds) => total + revocationIds.length,
    0,
  );
  const failures: readonly TargetPublishFailure[] = outcomes.flatMap(
    (outcome) =>
      outcome.status === TargetPublishStatus.FAILED
        ? [
            {
              connectorId: outcome.connectorId,
              format: outcome.format,
              code: outcome.code,
              message: outcome.message,
            },
          ]
        : [],
  );

  const scopeFields =
    filter.issuanceProfileId === null
      ? {}
      : { issuanceProfileId: filter.issuanceProfileId };

  if (failures.length > 0) {
    const primaryFailure = failures[0];
    return {
      state: OperationState.FAILED,
      publishedCount,
      result: {
        code: primaryFailure.code,
        message: primaryFailure.message,
        publishedCount,
        published,
        failures,
        ...scopeFields,
      },
    };
  }

  return {
    state: OperationState.COMPLETED,
    publishedCount,
    result: {
      publishedCount,
      published,
      ...scopeFields,
    },
  };
};

export const assertNever = (value: never): never => {
  throw new Error(`Unhandled discriminant: ${JSON.stringify(value)}`);
};
