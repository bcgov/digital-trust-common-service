import {
  EntryOutcome,
  RevocationEntry,
  RevocationError,
  RevocationListNotFoundError,
  RevocationNotSupportedError,
  RevocationRegistryNotFoundError,
  RevocationRejectedError,
  RevocationRequestInvalidError,
} from '@app/credential-ports';

// ACA-Py answers every revocation domain failure with a 400, so only the reason
// text tells them apart.
const REJECTION_REASONS: ReadonlyArray<
  readonly [RegExp, new () => RevocationError]
> = [
  [/no revocation registry record found/i, RevocationRegistryNotFoundError],
  [/no revocation list found/i, RevocationListNotFoundError],
  [/does not support revocation registry/i, RevocationNotSupportedError],
  [/connection_id must be set|notify_version/i, RevocationRequestInvalidError],
];

export const classifyRevocationRejection = (
  reason: string,
): RevocationError => {
  const [, Rejection] = REJECTION_REASONS.find(([pattern]) =>
    pattern.test(reason),
  ) ?? [null, RevocationRejectedError];
  return new Rejection();
};

/**
 * Ledger confirmation wins over an earlier rejection, which is how retries of
 * already-revoked entries reconcile.
 */
export const toEntryOutcome = (
  entry: RevocationEntry,
  evidence: {
    readonly confirmed: Readonly<Record<string, readonly string[]>>;
    readonly awaitingLedger: ReadonlySet<RevocationEntry>;
    readonly rejections: ReadonlyMap<RevocationEntry, RevocationError>;
  },
): EntryOutcome => {
  if (evidence.confirmed[entry.statusListId]?.includes(entry.index)) {
    return { entry, kind: 'published' };
  }
  if (evidence.awaitingLedger.has(entry)) {
    return { entry, kind: 'pending' };
  }
  const error = evidence.rejections.get(entry);
  return error
    ? { entry, kind: 'rejected', error }
    : { entry, kind: 'unpublished' };
};
