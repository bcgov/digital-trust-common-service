// Credential issuance exchange lifecycle states.
export enum CredentialExchangeState {
  ProposalSent = 'proposal-sent',
  OfferSent = 'offer-sent',
  OfferReceived = 'offer-received',
  RequestSent = 'request-sent',
  RequestReceived = 'request-received',
  CredentialIssued = 'credential-issued',
  CredentialReceived = 'credential-received',
  Done = 'done',
  Abandoned = 'abandoned',
}

// Presentation proof exchange lifecycle states.
export enum PresentationExchangeState {
  ProposalSent = 'proposal-sent',
  ProposalReceived = 'proposal-received',
  RequestSent = 'request-sent',
  RequestReceived = 'request-received',
  PresentationSent = 'presentation-sent',
  PresentationReceived = 'presentation-received',
  Verified = 'verified',
  Abandoned = 'abandoned',
  Done = 'done',
}

// DIDComm connection lifecycle states.
export enum ConnectionState {
  Invitation = 'invitation',
  Request = 'request',
  Response = 'response',
  Active = 'active',
  Completed = 'completed',
  Error = 'error',
}

/**
 * Agents send states underscore-separated (`offer_sent`); these enums use
 * hyphens (`offer-sent`).
 */
export function normalizeAgentState(raw: string): string {
  return raw.replaceAll('_', '-');
}

// Whether the agent has issued the credential by this exchange state.
export function hasIssuedCredential(state: string | undefined): boolean {
  return (
    state === CredentialExchangeState.CredentialIssued ||
    state === CredentialExchangeState.CredentialReceived ||
    state === CredentialExchangeState.Done
  );
}

// Parses an agent's raw state into a member of `states`, if it is one.
export function parseAgentState<S extends string>(
  states: Readonly<Record<string, S>>,
  raw: string,
): S | undefined {
  const normalized = normalizeAgentState(raw);

  return Object.values(states).find((state) => state === normalized);
}

// ACA-Py reports a presentation's verification as the string "true"/"false";
// anything other than an explicit true is unverified.
export function parseAgentVerified(raw: unknown): boolean {
  return raw === true || raw === 'true';
}
