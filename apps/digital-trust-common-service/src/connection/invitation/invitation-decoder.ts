export const INVITATION_DECODERS = Symbol('INVITATION_DECODERS');

export abstract class InvitationDecoder {
  public abstract supports(invitationUrl: URL): boolean;

  public abstract decode(invitationUrl: URL): Record<string, unknown>;
}
