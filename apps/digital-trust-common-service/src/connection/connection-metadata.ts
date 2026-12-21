/**
 * Invitation correlation is internal state, never caller-controlled metadata
 * or metadata needed by an established, connector-bound peer connection.
 */
export function stripInvitationMetadata(
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const sanitized = { ...metadata };
  delete sanitized.invitationId;
  delete sanitized.invitationUrl;
  delete sanitized.multiUse;
  delete sanitized.shortInvitationCode;
  delete sanitized.shortInvitationExpiresAt;
  delete sanitized.shortInvitationUrl;
  return sanitized;
}
