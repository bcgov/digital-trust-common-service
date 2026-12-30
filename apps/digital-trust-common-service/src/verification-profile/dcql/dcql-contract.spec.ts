import { DcqlCredentialQuery, DcqlQuery, DcqlValidationError } from 'dcql';

// Pins the dcql behaviour the wrapper depends on, so an upgrade that changes
// it fails here rather than in profile validation.
describe('dcql library contract', () => {
  const { id } = DcqlCredentialQuery.zSdJwtVc.shape;
  const sdJwtQuery = {
    id: 'person',
    format: 'dc+sd-jwt',
    meta: { vct_values: ['https://example.test/person'] },
    claims: [{ path: ['given_name'] }],
  };

  describe('the id rule the wrapper reuses', () => {
    it.each(['person', 'a-b_1', '0'])('accepts %p', (value) => {
      expect(id.safeParse(value).success).toBe(true);
    });

    it.each(['', 'not valid!', 'a.b', 'né'])('rejects %p', (value) => {
      expect(id.safeParse(value).success).toBe(false);
    });
  });

  // If any of these start passing, the wrapper's own schemas can be revisited.
  describe('the gaps the wrapper fills', () => {
    it('does not know the anoncreds format', () => {
      expect(() =>
        DcqlQuery.parse({
          credentials: [{ ...sdJwtQuery, format: 'anoncreds' }],
        } as never),
      ).toThrow(DcqlValidationError);
    });

    it.each(['did', 'anoncreds_cred_def'])(
      'does not know the %s trusted authority type',
      (type) => {
        expect(() =>
          DcqlQuery.parse({
            credentials: [
              { ...sdJwtQuery, trusted_authorities: [{ type, values: ['x'] }] },
            ],
          } as never),
        ).toThrow(DcqlValidationError);
      },
    );

    it('strips unknown properties instead of rejecting them', () => {
      const parsed = DcqlQuery.parse({
        credentials: [{ ...sdJwtQuery, unknown_property: true }],
      } as never);

      expect(parsed.credentials[0]).not.toHaveProperty('unknown_property');
    });
  });
});
