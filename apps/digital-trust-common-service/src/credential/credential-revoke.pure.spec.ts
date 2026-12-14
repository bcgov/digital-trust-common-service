import { CredentialDefinitionFormat } from '../credential-definition/credential-definition.entity';

import {
  classifyRevocation,
  RevocationClassificationKind,
} from './credential-revoke.pure';
import { Credential, CredentialState } from './credential.entity';

describe('classifyRevocation', () => {
  const credential = (overrides: Partial<Credential> = {}): Credential =>
    Object.assign(new Credential(), {
      state: CredentialState.ISSUED,
      format: CredentialDefinitionFormat.ANONCREDS,
      externalId: 'external-id',
      metadata: {},
      ...overrides,
    });

  it('classifies a missing credential as not found', () => {
    expect(classifyRevocation(null)).toEqual({
      kind: RevocationClassificationKind.FAILED,
      error: { code: 'CREDENTIAL_NOT_FOUND', message: 'Credential not found' },
    });
  });

  it('prioritizes an existing mark or revoked state over other eligibility checks', () => {
    for (const value of [
      credential({
        format: CredentialDefinitionFormat.SD_JWT,
        revocationRequestedAt: new Date('2024-01-01T00:00:00.000Z'),
      }),
      credential({
        state: CredentialState.REVOKED,
        externalId: null,
      }),
    ]) {
      expect(classifyRevocation(value)).toEqual({
        kind: RevocationClassificationKind.ALREADY_MARKED,
      });
    }
  });

  it('classifies unissued credentials before checking format and external ID', () => {
    expect(
      classifyRevocation(
        credential({
          state: CredentialState.OFFERED,
          format: CredentialDefinitionFormat.SD_JWT,
          externalId: null,
        }),
      ),
    ).toEqual({
      kind: RevocationClassificationKind.FAILED,
      error: {
        code: 'CREDENTIAL_NOT_ISSUED',
        message: 'Credential is not in an issued state',
      },
    });
  });

  it('classifies unsupported formats before missing external IDs', () => {
    expect(
      classifyRevocation(
        credential({
          format: CredentialDefinitionFormat.SD_JWT,
          externalId: null,
        }),
      ),
    ).toEqual({
      kind: RevocationClassificationKind.FAILED,
      error: {
        code: 'REVOCATION_NOT_SUPPORTED',
        message: "Credential format 'sd-jwt' does not support revocation",
      },
    });
  });

  it('rejects AnonCreds credentials explicitly recorded as non-revocable', () => {
    expect(
      classifyRevocation(
        credential({
          metadata: { _issuance: { rev_reg_id: null, cred_rev_id: null } },
        }),
      ),
    ).toEqual({
      kind: RevocationClassificationKind.FAILED,
      error: {
        code: 'REVOCATION_NOT_SUPPORTED',
        message: 'Credential was issued without revocation support',
      },
    });
  });

  it.each([null, ''])('rejects a missing external ID: %s', (externalId) => {
    expect(classifyRevocation(credential({ externalId }))).toEqual({
      kind: RevocationClassificationKind.FAILED,
      error: {
        code: 'EXTERNAL_CREDENTIAL_ID_MISSING',
        message: 'Credential has no adapter-assigned identifier',
      },
    });
  });

  it.each([
    null,
    'marked_for_revocation',
    {},
    { status: 'other' },
    { status: 'marked_for_revocation' },
  ])('does not use metadata as a revocation marker', (revocationRequest) => {
    const value = credential({
      metadata: { revocation_request: revocationRequest },
    });

    expect(classifyRevocation(value)).toEqual({
      kind: RevocationClassificationKind.MARKABLE,
      credential: value,
      externalId: 'external-id',
    });
  });
});
