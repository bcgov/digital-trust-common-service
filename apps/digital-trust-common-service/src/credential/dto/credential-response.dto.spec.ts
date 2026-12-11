import { Credential } from '../credential.entity';

import { CredentialResponseDto } from './credential-response.dto';

describe('CredentialResponseDto', () => {
  it('hides issuance internals without mutating persisted metadata', () => {
    const credential = Object.assign(new Credential(), {
      metadata: {
        retained: true,
        revocation_request: {
          operation_id: '123e4567-e89b-42d3-a456-426614174000',
        },
        _issuance: {
          rev_reg_id: 'registry',
          cred_rev_id: '12',
          exchange_deleted: true,
        },
      },
      revocationRequestedAt: new Date('2024-01-01T00:00:00.000Z'),
    });

    const response = CredentialResponseDto.fromEntity(credential);

    expect(response.metadata).toEqual({
      retained: true,
      revocation_request: {
        operation_id: '123e4567-e89b-42d3-a456-426614174000',
      },
    });
    expect(response.revocationRequestedAt).toEqual(
      new Date('2024-01-01T00:00:00.000Z'),
    );
    expect(credential.metadata._issuance).toBeDefined();
  });
});
