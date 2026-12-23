import type { RevocationError } from '../errors/revocation-error';

// Agent-agnostic credential revocation result.
export type RevocationResult =
  | {
      readonly status: 'revoked';
      readonly credentialId: string;
      // ISO-8601 timestamp.
      readonly revokedAt: string;
    }
  | {
      readonly status: 'failed';
      readonly credentialId: string;
      readonly error?: string;
    };

/**
 * One credential to revoke and publish. `statusListId` is the status list the
 * credential was issued against (an AnonCreds revocation registry ID, or a
 * Token Status List ID/URI for SD-JWT VC and mDL) and `index` is its entry in
 * that list. `notifyConnectionId`, when set, is the agent-side connection the
 * holder should be notified on once the revocation is published.
 */
export interface RevocationEntry {
  readonly statusListId: string;
  readonly index: string;
  readonly notifyConnectionId?: string;
}

/**
 * Revokes and publishes exactly the given entries. Callers own the selection
 * of what to revoke; adapters must not publish anything outside `entries`.
 */
export interface PublishRevocationsRequest {
  readonly entries: readonly [RevocationEntry, ...RevocationEntry[]];
}

/**
 * What happened to one requested entry.
 *
 * - `published`: revoked on its status list, including by an earlier attempt.
 * - `pending`: the agent accepted the write but ledger registration has not
 *   finished (e.g. endorser flows or Credo's `wait` state).
 * - `unpublished`: not revoked, with no known reason; retry.
 * - `rejected`: not revoked because the agent refused it.
 */
export type EntryOutcome = { readonly entry: RevocationEntry } & (
  | { readonly kind: 'published' | 'pending' | 'unpublished' }
  | { readonly kind: 'rejected'; readonly error: RevocationError }
);

export interface PublishRevocationsResult {
  readonly outcomes: readonly EntryOutcome[];
}
