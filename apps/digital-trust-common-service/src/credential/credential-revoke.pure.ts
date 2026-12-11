import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';

import { Credential, CredentialState } from './credential.entity';
import type { RevokeCredentialErrorData } from './dto/revoke-credentials-response.dto';
import { CREDENTIAL_ISSUANCE_METADATA_KEY } from './issuance-handler/credential-issuance-handler';

export const REVOCATION_MARK_STATUS = 'marked_for_revocation';

const REVOCABLE_FORMATS: ReadonlySet<CredentialDefinitionFormat> = new Set([
  CredentialDefinitionFormat.ANONCREDS,
]);

const isExplicitlyNonRevocable = (
  metadata: Readonly<Record<string, unknown>>,
): boolean => {
  const issuance = metadata[CREDENTIAL_ISSUANCE_METADATA_KEY];
  if (issuance === null || typeof issuance !== 'object') {
    return false;
  }

  const { rev_reg_id: revRegId, cred_rev_id: credRevId } = issuance as Record<
    string,
    unknown
  >;
  return revRegId === null && credRevId === null;
};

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

  if (
    credential.revocationRequestedAt != null ||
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

  if (isExplicitlyNonRevocable(credential.metadata)) {
    return {
      kind: RevocationClassificationKind.FAILED,
      error: {
        code: 'REVOCATION_NOT_SUPPORTED',
        message: 'Credential was issued without revocation support',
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
