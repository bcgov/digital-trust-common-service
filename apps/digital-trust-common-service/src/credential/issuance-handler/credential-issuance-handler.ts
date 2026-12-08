import { CredentialDefinitionFormat } from '../../credential-definition/credential-definition.entity';
import { Credential } from '../credential.entity';

export const CREDENTIAL_ISSUANCE_METADATA_KEY = '_issuance';

export abstract class CredentialIssuanceHandler {
  public abstract readonly format: CredentialDefinitionFormat;

  public abstract handle(credential: Credential): Promise<void>;
}
