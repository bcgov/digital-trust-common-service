import { describe, expect, it } from 'vitest';

import type { CredentialDefinition } from '@/lib/api/resources/credential-definitions';

import { eligibleDefinitions } from './eligible-definitions';

const ready: CredentialDefinition = {
  id: 'internal-definition-id',
  format: 'anoncreds',
  options: {
    format: 'anoncreds',
    tag: 'default',
    status: { revocation: { enabled: true } },
  },
  status: 'published',
  registration_state: 'ready',
  connector_id: 'connector-id',
  issuer: { id: 'did:example:issuer' },
  schema: { id: 'ledger-schema-id' },
  cred_def: { id: 'ledger-credential-definition-id' },
  external_id: 'legacy-id',
};

describe('eligibleDefinitions', () => {
  it.each([null, undefined])(
    'accepts native identities without external_id (%s)',
    (externalId) => {
      const definition = { ...ready, external_id: externalId };
      expect(eligibleDefinitions([definition])).toEqual([definition]);
    },
  );

  it.each(['issuer', 'schema', 'cred_def'] as const)(
    'rejects missing or blank %s IDs despite a legacy reference',
    (identity) => {
      for (const id of [null, '', ' \t ']) {
        expect(eligibleDefinitions([{ ...ready, [identity]: { id } }])).toEqual(
          [],
        );
      }
    },
  );

  it.each(['mdl', 'sd-jwt', 'w3c-vc'] as const)(
    'does not require a credential-definition ID for %s',
    (format) => {
      const definition: CredentialDefinition = {
        ...ready,
        format,
        options: { format },
        cred_def: { id: null },
        external_id: null,
      };
      expect(eligibleDefinitions([definition])).toEqual([definition]);
    },
  );

  it('uses the options discriminator when the optional format field is absent', () => {
    expect(
      eligibleDefinitions([
        { ...ready, format: undefined, cred_def: { id: null } },
      ]),
    ).toEqual([]);
  });

  it('does not make incomplete registrations or unbound definitions eligible', () => {
    expect(
      eligibleDefinitions([
        { ...ready, status: 'draft' },
        { ...ready, registration_state: 'pending' },
        { ...ready, registration_state: 'failed' },
        { ...ready, connector_id: null },
      ]),
    ).toEqual([]);
  });
});
