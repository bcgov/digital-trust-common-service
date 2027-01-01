import { CredentialDefinitionFormat } from '../../credential-definition/credential-definition.entity';
import { CredentialExchange } from '../../credential-exchange/credential-exchange.entity';
import { Credential } from '../credential.entity';

export enum AbandonedCleanupResult {
  COMPLETED = 'completed',
  DEFERRED = 'deferred',
  ATTENTION_REQUIRED = 'attention-required',
}

export const CREDENTIAL_ISSUANCE_METADATA_KEY = '_issuance';

export abstract class CredentialIssuanceHandler {
  public abstract readonly format: CredentialDefinitionFormat;

  public abstract readonly protocol: string;

  public abstract handle(credential: Credential): Promise<void>;

  public abstract cleanupAbandoned(
    exchange: CredentialExchange,
    credential: Credential | null,
  ): Promise<AbandonedCleanupResult>;
}
