import type { CredentialDefinition } from '@/lib/api/resources/credential-definitions';

export function isEligibleDefinition(definition: CredentialDefinition) {
  return Boolean(
    definition.id &&
    definition.status === 'published' &&
    definition.registration_state === 'ready' &&
    definition.connector_id &&
    definition.issuer.id?.trim() &&
    definition.schema.id?.trim() &&
    ((definition.format ?? definition.options.format) !== 'anoncreds' ||
      definition.cred_def.id?.trim()),
  );
}

export function eligibleDefinitions(
  definitions: readonly CredentialDefinition[],
) {
  return definitions.filter(isEligibleDefinition);
}
