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
