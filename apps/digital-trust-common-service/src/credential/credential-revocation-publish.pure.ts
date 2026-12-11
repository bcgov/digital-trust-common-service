import { CredentialFormat } from '@app/credential-ports';
import type { RevocationEntry } from '@app/credential-ports';

import { API_BASE_PATH } from '../common/constants/api-version.constants';
import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';
import { OperationState } from '../operation/operation.entity';
import type {
  OperationRequest,
  OperationResult,
} from '../operation/operation.entity';

import { CREDENTIAL_ISSUANCE_METADATA_KEY } from './issuance-handler/credential-issuance-handler';

export interface PublishRevocationsFilter {
  readonly issuanceProfileId: string | null;
}

export interface PendingRevocationCredential {
  readonly id: string;
  readonly connectorId: string;
  readonly format: CredentialDefinitionFormat;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly connection?: {
    readonly externalConnectionId?: string | null;
  } | null;
}

export interface PublishTargetEntry extends RevocationEntry {
  readonly credentialId: string;
}

export interface PublishTarget {
  readonly connectorId: string;
  readonly format: CredentialFormat;
  readonly entries: readonly [PublishTargetEntry, ...PublishTargetEntry[]];
}

export interface PublishFailure {
  readonly code: string;
  readonly message: string;
  readonly credentialIds: readonly string[];
  readonly connectorId?: string;
  readonly format?: CredentialFormat;
}

export interface RevocationPublishPlan {
  readonly targets: readonly PublishTarget[];
  readonly failures: readonly PublishFailure[];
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
      readonly revokedCredentialIds: readonly string[];
      readonly unpublishedCredentialIds: readonly string[];
    }
  | {
      readonly status: TargetPublishStatus.FAILED;
      readonly connectorId: string;
      readonly format: CredentialFormat;
      readonly code: string;
      readonly message: string;
      readonly credentialIds: readonly string[];
    };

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

export const PUBLISHABLE_CREDENTIAL_FORMATS = Object.keys(
  PUBLISHABLE_FORMAT_MAP,
) as CredentialDefinitionFormat[];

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

const nonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

type RevocationIdentifiers =
  | { readonly kind: 'revocable'; statusListId: string; index: string }
  | { readonly kind: 'not_revocable' }
  | { readonly kind: 'missing' };

const readRevocationIdentifiers = (
  metadata: Readonly<Record<string, unknown>>,
): RevocationIdentifiers => {
  const issuance = metadata[CREDENTIAL_ISSUANCE_METADATA_KEY];
  if (issuance === null || typeof issuance !== 'object') {
    return { kind: 'missing' };
  }

  const { rev_reg_id: revRegId, cred_rev_id: credRevId } = issuance as Record<
    string,
    unknown
  >;
  if (nonEmptyString(revRegId) && nonEmptyString(credRevId)) {
    return { kind: 'revocable', statusListId: revRegId, index: credRevId };
  }
  if (revRegId === null && credRevId === null) {
    return { kind: 'not_revocable' };
  }
  return { kind: 'missing' };
};

const IDENTIFIER_FAILURES = {
  missing: {
    code: 'REVOCATION_IDENTIFIERS_MISSING',
    message:
      'Credential has no recorded status list entry yet; retry once issuance handling completes',
  },
  not_revocable: {
    code: 'REVOCATION_NOT_SUPPORTED',
    message: 'Credential was issued without revocation support',
  },
} as const;

/**
 * Groups pending credentials into one publish target per connector and
 * format. Credentials whose status list entry is unknown are reported as
 * failures and left pending.
 */
export const planCredentialRevocationPublish = (
  credentials: readonly PendingRevocationCredential[],
): RevocationPublishPlan => {
  const failedIds: Record<keyof typeof IDENTIFIER_FAILURES, string[]> = {
    missing: [],
    not_revocable: [],
  };
  const targets = new Map<
    string,
    {
      connectorId: string;
      format: CredentialFormat;
      entries: PublishTargetEntry[];
    }
  >();

  for (const credential of credentials) {
    const format = toPublishablePortFormat(credential.format);
    if (format === null) continue;

    const identifiers = readRevocationIdentifiers(credential.metadata);
    if (identifiers.kind !== 'revocable') {
      failedIds[identifiers.kind].push(credential.id);
      continue;
    }

    const notifyConnectionId =
      credential.connection?.externalConnectionId ?? undefined;
    const entry: PublishTargetEntry = {
      credentialId: credential.id,
      statusListId: identifiers.statusListId,
      index: identifiers.index,
      ...(notifyConnectionId ? { notifyConnectionId } : {}),
    };

    const key = `${credential.connectorId}:${format}`;
    const existing = targets.get(key);
    if (existing) {
      existing.entries.push(entry);
      continue;
    }

    targets.set(key, {
      connectorId: credential.connectorId,
      format,
      entries: [entry],
    });
  }

  const failures = (
    Object.keys(failedIds) as (keyof typeof IDENTIFIER_FAILURES)[]
  ).flatMap((kind): PublishFailure[] =>
    failedIds[kind].length > 0
      ? [{ ...IDENTIFIER_FAILURES[kind], credentialIds: failedIds[kind] }]
      : [],
  );

  const plannedTargets: PublishTarget[] = [...targets.values()].map(
    ({ connectorId, format, entries }) => ({
      connectorId,
      format,
      entries: entries as [PublishTargetEntry, ...PublishTargetEntry[]],
    }),
  );

  return { targets: plannedTargets, failures };
};

/**
 * Splits a target's entries by whether the connector reported them as
 * published, and restricts the published map to the requested entries.
 */
export const resolveTargetPublishOutcome = (
  target: PublishTarget,
  published: Readonly<Record<string, readonly string[]>>,
): Extract<TargetPublishOutcome, { status: TargetPublishStatus.PUBLISHED }> => {
  const isPublished = (entry: PublishTargetEntry): boolean =>
    published[entry.statusListId]?.includes(entry.index) ?? false;
  const publishedEntries = target.entries.filter(isPublished);
  const requestedPublished: Record<string, string[]> = {};
  for (const entry of publishedEntries) {
    (requestedPublished[entry.statusListId] ??= []).push(entry.index);
  }

  return {
    status: TargetPublishStatus.PUBLISHED,
    connectorId: target.connectorId,
    format: target.format,
    published: requestedPublished,
    revokedCredentialIds: publishedEntries.map((entry) => entry.credentialId),
    unpublishedCredentialIds: target.entries
      .filter((entry) => !isPublished(entry))
      .map((entry) => entry.credentialId),
  };
};

const mergePublishedRegistries = (
  outcomes: readonly TargetPublishOutcome[],
): Readonly<Record<string, readonly string[]>> => {
  const merged: Record<string, string[]> = {};
  for (const outcome of outcomes) {
    if (outcome.status !== TargetPublishStatus.PUBLISHED) continue;
    for (const [registryId, indices] of Object.entries(outcome.published)) {
      merged[registryId] = [
        ...new Set([...(merged[registryId] ?? []), ...indices]),
      ];
    }
  }
  return merged;
};

const toOutcomeFailures = (
  outcome: TargetPublishOutcome,
): readonly PublishFailure[] => {
  if (outcome.status === TargetPublishStatus.FAILED) {
    return [
      {
        code: outcome.code,
        message: outcome.message,
        credentialIds: outcome.credentialIds,
        connectorId: outcome.connectorId,
        format: outcome.format,
      },
    ];
  }

  return outcome.unpublishedCredentialIds.length > 0
    ? [
        {
          code: 'REVOCATION_NOT_PUBLISHED',
          message: 'Connector did not publish these revocations',
          credentialIds: outcome.unpublishedCredentialIds,
          connectorId: outcome.connectorId,
          format: outcome.format,
        },
      ]
    : [];
};

export const summarizePublishOutcomes = (
  outcomes: readonly TargetPublishOutcome[],
  filter: PublishRevocationsFilter,
  planFailures: readonly PublishFailure[] = [],
): PublishExecutionSummary => {
  const published = mergePublishedRegistries(outcomes);
  const revokedCredentialIds = outcomes.flatMap((outcome) =>
    outcome.status === TargetPublishStatus.PUBLISHED
      ? outcome.revokedCredentialIds
      : [],
  );
  const publishedCount = revokedCredentialIds.length;
  const failures = [...planFailures, ...outcomes.flatMap(toOutcomeFailures)];

  const scopeFields =
    filter.issuanceProfileId === null
      ? {}
      : { issuanceProfileId: filter.issuanceProfileId };
  const base = {
    publishedCount,
    published,
    revokedCredentialIds,
    ...scopeFields,
  };

  if (failures.length > 0) {
    const [primaryFailure] = failures;
    return {
      state: OperationState.FAILED,
      publishedCount,
      result: {
        code: primaryFailure.code,
        message: primaryFailure.message,
        ...base,
        failures,
      },
    };
  }

  return { state: OperationState.COMPLETED, publishedCount, result: base };
};

export const assertNever = (value: never): never => {
  throw new Error(`Unhandled discriminant: ${JSON.stringify(value)}`);
};
