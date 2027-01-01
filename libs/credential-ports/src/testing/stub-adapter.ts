import { Injectable, NotImplementedException } from '@nestjs/common';

import {
  Connection,
  ConnectionFilters,
  Invitation,
  InvitationOptions,
} from '../dto/connection.dto';
import { CredentialExchange } from '../dto/credential-exchange.dto';
import { OfferCredentialRequest } from '../dto/offer-credential-request.dto';
import { PresentationExchange } from '../dto/presentation-exchange.dto';
import { PresentationRequest } from '../dto/presentation-request.dto';
import {
  PublishRevocationsRequest,
  PublishRevocationsResult,
  RevocationResult,
} from '../dto/revocation-result.dto';
import { ConnectorType } from '../enums/connector-type.enum';
import { CredentialFormat } from '../enums/credential-format.enum';
import { AgentAdapter, SupportedFormats } from '../ports/agent-adapter';
import { ConnectorContext } from '../ports/connector-context';

/**
 * Reference AgentAdapter for tests and default wiring; every method rejects with
 * NotImplementedException so unconfigured ports fail closed.
 */
@Injectable()
export class StubAdapter implements AgentAdapter {
  // Placeholder capabilities: the stub never performs work, but must satisfy
  // the AgentAdapter contract so it stays usable as a fail-closed default.
  public readonly connectorType: ConnectorType = ConnectorType.Traction;

  public readonly supportedFormats: SupportedFormats = [
    CredentialFormat.AnonCreds,
  ];

  public offerCredential(
    _context: ConnectorContext,
    _req: OfferCredentialRequest,
  ): Promise<CredentialExchange> {
    return Promise.reject(
      new NotImplementedException(
        'StubAdapter.offerCredential not implemented',
      ),
    );
  }

  public issueCredential(
    _context: ConnectorContext,
    _id: string,
  ): Promise<CredentialExchange> {
    return Promise.reject(
      new NotImplementedException(
        'StubAdapter.issueCredential not implemented',
      ),
    );
  }

  public getExchange(
    _context: ConnectorContext,
    _id: string,
  ): Promise<CredentialExchange> {
    return Promise.reject(
      new NotImplementedException('StubAdapter.getExchange not implemented'),
    );
  }

  public deleteExchange(
    _context: ConnectorContext,
    _id: string,
  ): Promise<void> {
    return Promise.reject(
      new NotImplementedException('StubAdapter.deleteExchange not implemented'),
    );
  }

  public requestPresentation(
    _context: ConnectorContext,
    _req: PresentationRequest,
  ): Promise<PresentationExchange> {
    return Promise.reject(
      new NotImplementedException(
        'StubAdapter.requestPresentation not implemented',
      ),
    );
  }

  public getPresentation(
    _context: ConnectorContext,
    _id: string,
  ): Promise<PresentationExchange> {
    return Promise.reject(
      new NotImplementedException(
        'StubAdapter.getPresentation not implemented',
      ),
    );
  }

  public acceptOffer(
    _context: ConnectorContext,
    _exchangeId: string,
  ): Promise<CredentialExchange> {
    return Promise.reject(
      new NotImplementedException('StubAdapter.acceptOffer not implemented'),
    );
  }

  public rejectOffer(
    _context: ConnectorContext,
    _exchangeId: string,
  ): Promise<void> {
    return Promise.reject(
      new NotImplementedException('StubAdapter.rejectOffer not implemented'),
    );
  }

  public createInvitation(
    _context: ConnectorContext,
    _opts: InvitationOptions,
  ): Promise<Invitation> {
    return Promise.reject(
      new NotImplementedException(
        'StubAdapter.createInvitation not implemented',
      ),
    );
  }

  public acceptInvitation(
    _context: ConnectorContext,
    _url: string,
  ): Promise<Connection> {
    return Promise.reject(
      new NotImplementedException(
        'StubAdapter.acceptInvitation not implemented',
      ),
    );
  }

  public list(
    _context: ConnectorContext,
    _filters: ConnectionFilters,
  ): Promise<Connection[]> {
    return Promise.reject(
      new NotImplementedException('StubAdapter.list not implemented'),
    );
  }

  public getById(_context: ConnectorContext, _id: string): Promise<Connection> {
    return Promise.reject(
      new NotImplementedException('StubAdapter.getById not implemented'),
    );
  }

  public deleteById(_context: ConnectorContext, _id: string): Promise<void> {
    return Promise.reject(
      new NotImplementedException('StubAdapter.deleteById not implemented'),
    );
  }

  public revoke(
    _context: ConnectorContext,
    _credentialId: string,
  ): Promise<RevocationResult> {
    return Promise.reject(
      new NotImplementedException('StubAdapter.revoke not implemented'),
    );
  }

  public batchRevoke(
    _context: ConnectorContext,
    _ids: readonly string[],
  ): Promise<RevocationResult[]> {
    return Promise.reject(
      new NotImplementedException('StubAdapter.batchRevoke not implemented'),
    );
  }

  public publishRevocations(
    _context: ConnectorContext,
    _request: PublishRevocationsRequest,
  ): Promise<PublishRevocationsResult> {
    return Promise.reject(
      new NotImplementedException(
        'StubAdapter.publishRevocations not implemented',
      ),
    );
  }
}
