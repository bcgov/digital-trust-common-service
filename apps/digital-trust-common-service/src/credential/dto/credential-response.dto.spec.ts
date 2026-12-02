import { Credential } from '../credential.entity';

import { CredentialResponseDto } from './credential-response.dto';

describe('CredentialResponseDto', () => {
  it('hides issuance internals without mutating persisted metadata', () => {
    const credential = Object.assign(new Credential(), {
      metadata: {
        retained: true,
        revocation_request: { status: 'marked_for_revocation' },
        _issuance: {
          rev_reg_id: 'registry',
          cred_rev_id: '12',
          exchange_deleted: true,
        },
      },
    });

    const response = CredentialResponseDto.fromEntity(credential);

    expect(response.metadata).toEqual({
      retained: true,
      revocation_request: { status: 'marked_for_revocation' },
    });
    expect(credential.metadata._issuance).toBeDefined();
  });
});
