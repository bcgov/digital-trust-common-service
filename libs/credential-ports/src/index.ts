// Barrel export for @app/credential-ports.
// Enums (runtime values)
export { ConnectorType } from './enums/connector-type.enum';
export { CredentialFormat } from './enums/credential-format.enum';
export {
  ConnectionState,
  CredentialExchangeState,
  hasIssuedCredential,
  normalizeAgentState,
  parseAgentState,
  parseAgentVerified,
  PresentationExchangeState,
} from './enums/exchange-state.enum';

// DTOs (type-only)
export type {
  CredentialAttribute,
  OfferCredentialRequest,
} from './dto/offer-credential-request.dto';
export type { CredentialExchange } from './dto/credential-exchange.dto';
export type {
  NonRevocationInterval,
  PresentationRequest,
  RequestedAttribute,
  RequestedPredicate,
} from './dto/presentation-request.dto';
export type { PresentationExchange } from './dto/presentation-exchange.dto';
export type {
  Connection,
  ConnectionFilters,
  Invitation,
  InvitationOptions,
} from './dto/connection.dto';
export type {
  EntryOutcome,
  PublishRevocationsRequest,
  PublishRevocationsResult,
  RevocationEntry,
  RevocationResult,
} from './dto/revocation-result.dto';
export type { FormatValidationIssue } from './dto/format-validation-issue.dto';

// Errors (runtime classes)
export {
  AdapterError,
  BackendNotFoundError,
  ConnectorSelectionAmbiguousError,
  ConnectorSelectionInvalidError,
  ConnectorUnavailableError,
  FormatNotSupportedError,
  FormatValidationError,
  SubmissionRejectedError,
  TimeoutError,
  ValidationError,
} from './errors/adapter-error';
export {
  RevocationError,
  RevocationListNotFoundError,
  RevocationNotSupportedError,
  RevocationRegistryNotFoundError,
  RevocationRejectedError,
  RevocationRequestInvalidError,
} from './errors/revocation-error';
export type { RevocationErrorCode } from './errors/revocation-error';

// Validators
export {
  validateOfferCredentialRequest,
  validatePresentationRequest,
} from './validators/credential.validators';
export { AnonCredsFormatValidator } from './validators/anoncreds-format.validator';
export { SdJwtFormatValidator } from './validators/sd-jwt-format.validator';
export { W3cVcFormatValidator } from './validators/w3c-vc-format.validator';
export { MdlFormatValidator } from './validators/mdl-format.validator';
export { FormatValidatorRegistry } from './validators/format-validator.registry';

// Ports (abstract classes — runtime values usable as DI tokens)
export { ConnectionPort } from './ports/connection.port';
export { FormatValidator } from './ports/format-validator.port';
export { HolderPort } from './ports/holder.port';
export { IssuerPort } from './ports/issuer.port';
export { RevocationPort } from './ports/revocation.port';
export { VerifierPort } from './ports/verifier.port';
export type {
  AdapterCapabilities,
  AgentAdapter,
  SupportedFormats,
} from './ports/agent-adapter';
export type { ConnectorContext } from './ports/connector-context';
export type {
  DefinitionOptions,
  AnonCredsRegistrationPort,
  IssuerSelection,
  RegisteredSchema,
  RegistrationSubmission,
} from './ports/anoncreds-registration.port';
export type {
  AnonCredsIssuanceEvidence,
  AnonCredsIssuanceExchange,
  AnonCredsIssuancePort,
} from './ports/anoncreds-issuance.port';

// Testing helpers
export {
  createFullTenantSetup,
  createTestClient,
  createTestCredDef,
  createTestTenant,
  createTestUser,
} from './testing/test-data.factory';
export type {
  TestClient,
  TestConnector,
  TestCredDef,
  TestFullTenantSetup,
  TestTenant,
  TestUser,
} from './testing/test-data.factory';
export { MockAdapter } from './testing/mock-adapter';
export type {
  MockAdapterCall,
  MockAdapterConfig,
} from './testing/mock-adapter';
export { StubAdapter } from './testing/stub-adapter';

// Module
export { CredentialPortsModule } from './credential-ports.module';
