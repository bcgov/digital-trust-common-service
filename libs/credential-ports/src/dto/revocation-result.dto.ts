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
 * Publishes revocations the connector has already recorded but not yet
 * written to its status lists (ACA-Py keeps this pending queue in-agent).
 * Adapters for agents without such a queue (e.g. Credo) must source the
 * pending entries themselves. `credentialDefinitionId` narrows the scope.
 */
export interface PublishRevocationsRequest {
  readonly credentialDefinitionId?: string;
}

/**
 * `published` maps a status-list identifier (an AnonCreds revocation
 * registry ID, or a Token Status List ID/URI for SD-JWT VC and mDL) to the
 * entry indices written to it.
 *
 * `pending` means the agent accepted the write but ledger registration has
 * not finished yet (e.g. endorser flows or Credo's `wait` state); `jobId`,
 * when present, identifies the agent-side job to track.
 */
export type PublishRevocationsResult =
  | {
      readonly status: 'published';
      readonly published: Readonly<Record<string, readonly string[]>>;
    }
  | {
      readonly status: 'pending';
      readonly published: Readonly<Record<string, readonly string[]>>;
      readonly jobId?: string;
    };
