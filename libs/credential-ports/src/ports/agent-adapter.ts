import { ConnectorType } from '../enums/connector-type.enum';
import { CredentialFormat } from '../enums/credential-format.enum';

import { AnonCredsIssuancePort } from './anoncreds-issuance.port';
import { AnonCredsRegistrationPort } from './anoncreds-registration.port';
import { ConnectionPort } from './connection.port';
import { HolderPort } from './holder.port';
import { IssuerPort } from './issuer.port';
import { RevocationPort } from './revocation.port';
import { VerifierPort } from './verifier.port';

/**
 * At least one credential format, most-preferred first. The tuple shape makes
 * an empty list a compile error, so indexing element 0 for the primary format
 * is always defined.
 */
export type SupportedFormats = readonly [
  CredentialFormat,
  ...CredentialFormat[],
];

/**
 * Self-describing capabilities an adapter advertises to the AdapterRegistry so
 * resolution can pick an adapter and validate a requested credential format
 * without hardcoding per-connector knowledge in the registry.
 */
export interface AdapterCapabilities {
  /** Absent unless this adapter supports AnonCreds artifact registration. */
  readonly anonCredsRegistration?: AnonCredsRegistrationPort;
  /** Absent unless this adapter can provide AnonCreds issuance evidence. */
  readonly anonCredsIssuance?: AnonCredsIssuancePort;
  /** Connector this adapter implements; the registry key. */
  readonly connectorType: ConnectorType;

  /**
   * Formats this adapter can handle, most-preferred first. The first entry is
   * the connector's primary format, used when a caller omits the format.
   */
  readonly supportedFormats: SupportedFormats;
}

/**
 * Combines issuer, verifier, holder, connection, and revocation one-shot port
 * semantics. Every operation method additionally takes a ConnectorContext
 * identifying which tenant's connector to address — an AgentAdapter instance
 * is a singleton shared across tenants, so it never resolves or caches
 * connector identity on its own.
 */
export interface AgentAdapter
  extends
    AdapterCapabilities,
    IssuerPort,
    VerifierPort,
    HolderPort,
    ConnectionPort,
    RevocationPort {}
