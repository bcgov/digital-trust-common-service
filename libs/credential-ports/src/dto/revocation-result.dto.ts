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
  readonly entries: readonly RevocationEntry[];
}

/**
 * `published` maps a status-list identifier (an AnonCreds revocation
 * registry ID, or a Token Status List ID/URI for SD-JWT VC and mDL) to the
 * entry indices now revoked on it, including requested entries that an
 * earlier attempt had already published. Requested entries missing from
 * `published` were not revoked.
 *
 * `pending` means the agent accepted the write but ledger registration has
 * not finished yet (e.g. endorser flows or Credo's `wait` state); `jobId`,
 * when present, identifies the agent-side job to track.
 */
export enum PublishRevocationsStatus {
  PUBLISHED = 'published',
  PENDING = 'pending',
}

export type PublishRevocationsResult =
  | {
      readonly status: PublishRevocationsStatus.PUBLISHED;
      readonly published: Readonly<Record<string, readonly string[]>>;
    }
  | {
      readonly status: PublishRevocationsStatus.PENDING;
      readonly published: Readonly<Record<string, readonly string[]>>;
      readonly jobId?: string;
    };
