import { AdapterError } from './adapter-error';

/**
 * Why a connector refused to revoke one credential, independent of the agent
 * backend. Use as the catch-all type; construct one of the subclasses.
 * Transport failures are not revocation errors and keep their own classes.
 */
export abstract class RevocationError extends AdapterError {
  public abstract override readonly code: RevocationErrorCode;

  public constructor(
    message: string,
    context?: Readonly<Record<string, unknown>>,
  ) {
    super(message, context);
  }
}

// The revocation registry (AnonCreds) or status list (W3C) is unknown.
export class RevocationRegistryNotFoundError extends RevocationError {
  public readonly code = 'REVOCATION_REGISTRY_NOT_FOUND' as const;

  public constructor() {
    super('Revocation registry or status list was not found');
  }
}

// The registry exists but has no list of revocation entries to update.
export class RevocationListNotFoundError extends RevocationError {
  public readonly code = 'REVOCATION_LIST_NOT_FOUND' as const;

  public constructor() {
    super('Revocation list was not found');
  }
}

// The issuer or credential definition cannot revoke credentials.
export class RevocationNotSupportedError extends RevocationError {
  public readonly code = 'REVOCATION_NOT_SUPPORTED' as const;

  public constructor() {
    super('Revocation is not supported for this credential');
  }
}

// The request sent to the backend was malformed or incomplete.
export class RevocationRequestInvalidError extends RevocationError {
  public readonly code = 'REVOCATION_REQUEST_INVALID' as const;

  public constructor() {
    super('Revocation request was invalid');
  }
}

// The backend refused the revocation for an unclassified reason.
export class RevocationRejectedError extends RevocationError {
  public readonly code = 'REVOCATION_REJECTED' as const;

  public constructor() {
    super('Connector rejected the revocation');
  }
}

export type RevocationErrorCode = (
  | RevocationRegistryNotFoundError
  | RevocationListNotFoundError
  | RevocationNotSupportedError
  | RevocationRequestInvalidError
  | RevocationRejectedError
)['code'];
