import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';

import { Credential, CredentialState } from './credential.entity';
import type { RevokeCredentialErrorData } from './dto/revoke-credentials-response.dto';

export const REVOCATION_MARK_STATUS = 'marked_for_revocation';

const REVOCABLE_FORMATS: ReadonlySet<CredentialDefinitionFormat> = new Set([
  CredentialDefinitionFormat.ANONCREDS,
]);

export enum RevocationClassificationKind {
  FAILED = 'failed',
  ALREADY_MARKED = 'already_marked',
  MARKABLE = 'markable',
}

export type RevocationClassification =
  | {
      kind: RevocationClassificationKind.FAILED;
      error: RevokeCredentialErrorData;
    }
  | { kind: RevocationClassificationKind.ALREADY_MARKED }
  | {
      kind: RevocationClassificationKind.MARKABLE;
      credential: Credential;
      externalId: string;
    };

export function classifyRevocation(
  credential: Credential | null,
): RevocationClassification {
  if (!credential) {
    return {
      kind: RevocationClassificationKind.FAILED,
      error: { code: 'CREDENTIAL_NOT_FOUND', message: 'Credential not found' },
    };
  }

  const revocation = credential.metadata.revocation_request;
  if (
    (typeof revocation === 'object' &&
      revocation !== null &&
      'status' in revocation &&
      revocation.status === REVOCATION_MARK_STATUS) ||
    credential.state === CredentialState.REVOKED
  ) {
    return { kind: RevocationClassificationKind.ALREADY_MARKED };
  }

  if (credential.state !== CredentialState.ISSUED) {
    return {
      kind: RevocationClassificationKind.FAILED,
      error: {
        code: 'CREDENTIAL_NOT_ISSUED',
        message: 'Credential is not in an issued state',
      },
    };
  }

  if (!REVOCABLE_FORMATS.has(credential.format)) {
    return {
      kind: RevocationClassificationKind.FAILED,
      error: {
        code: 'REVOCATION_NOT_SUPPORTED',
        message: `Credential format '${credential.format}' does not support revocation`,
      },
    };
  }

  if (!credential.externalId) {
    return {
      kind: RevocationClassificationKind.FAILED,
      error: {
        code: 'EXTERNAL_CREDENTIAL_ID_MISSING',
        message: 'Credential has no adapter-assigned identifier',
      },
    };
  }

  return {
    kind: RevocationClassificationKind.MARKABLE,
    credential,
    externalId: credential.externalId,
  };
}
