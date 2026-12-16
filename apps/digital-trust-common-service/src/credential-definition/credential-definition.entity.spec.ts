import {
  CredentialDefinitionFormat,
  isCredentialDefinitionReadyForIssuance,
} from './credential-definition.entity';

describe('credential definition issuance readiness', () => {
  const ready = {
    format: CredentialDefinitionFormat.ANONCREDS,
    registrationState: 'ready' as const,
    issuerId: 'issuer',
    schemaId: 'schema',
    credDefId: 'published-definition',
    connectorId: 'connector',
  };

  it('requires a published AnonCreds artifact and its pinned connector', () => {
    expect(isCredentialDefinitionReadyForIssuance(ready)).toBe(true);
    expect(
      isCredentialDefinitionReadyForIssuance({
        ...ready,
        credDefId: null,
      }),
    ).toBe(false);
    expect(
      isCredentialDefinitionReadyForIssuance({
        ...ready,
        connectorId: null,
      }),
    ).toBe(false);
  });

  it.each([
    CredentialDefinitionFormat.SD_JWT,
    CredentialDefinitionFormat.MDL,
    CredentialDefinitionFormat.W3C_VC,
  ])('does not require a credential-definition ID for %s', (format) => {
    const definition = { ...ready, format, credDefId: null };
    expect(isCredentialDefinitionReadyForIssuance(definition)).toBe(true);
    expect(
      isCredentialDefinitionReadyForIssuance({ ...definition, schemaId: ' ' }),
    ).toBe(false);
  });
});
