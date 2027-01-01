import { CredentialExchange } from '../dto/credential-exchange.dto';
import { OfferCredentialRequest } from '../dto/offer-credential-request.dto';

import { ConnectorContext } from './connector-context';

/**
 * Defines agent-agnostic issuer operations for credential offers and exchanges.
 */
export abstract class IssuerPort {
  /**
   * Continues an existing holder-requested exchange; never creates an offer.
   * SubmissionRejectedError guarantees no issuance was accepted. Every other
   * error, including an invalid success response, may follow an accepted write.
   */
  public abstract issueCredential(
    context: ConnectorContext,
    id: string,
  ): Promise<CredentialExchange>;

  /**
   * Sends a single offer request against the given connector and resolves to
   * the resulting credential exchange.
   * May reject with ConnectorUnavailableError, FormatNotSupportedError, TimeoutError,
   * or ValidationError.
   */
  public abstract offerCredential(
    context: ConnectorContext,
    req: OfferCredentialRequest,
  ): Promise<CredentialExchange>;

  /**
   * Fetches a single credential exchange by id from the given connector and
   * resolves to its current state.
   * May reject with ConnectorUnavailableError or TimeoutError.
   */
  public abstract getExchange(
    context: ConnectorContext,
    id: string,
  ): Promise<CredentialExchange>;

  /**
   * Deletes a credential exchange. Resolves when the exchange is absent,
   * including when it was already deleted.
   */
  public abstract deleteExchange(
    context: ConnectorContext,
    id: string,
  ): Promise<void>;
}
