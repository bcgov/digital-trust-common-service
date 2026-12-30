import { CredentialExchangeState } from '../enums/exchange-state.enum';

import { ConnectorContext } from './connector-context';

export type AnonCredsIssuanceEvidence =
  | { readonly kind: 'not-issued' }
  | { readonly kind: 'non-revocable' }
  | {
      readonly kind: 'revocable';
      readonly revRegId: string;
      readonly credRevId: string;
    }
  | { readonly kind: 'incomplete' }
  | { readonly kind: 'ambiguous' };

export interface AnonCredsIssuanceExchange {
  readonly exchangeId?: string;
  readonly role?: string;
  readonly state?: CredentialExchangeState;
  readonly evidence: AnonCredsIssuanceEvidence;
}

/** AnonCreds-specific exchange evidence required to reconcile issuance safely. */
export interface AnonCredsIssuancePort {
  getIssuanceExchange(
    context: ConnectorContext,
    id: string,
  ): Promise<AnonCredsIssuanceExchange>;
}
