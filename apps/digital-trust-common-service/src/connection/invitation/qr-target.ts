import { Connection, ConnectionState } from '../connection.entity';

export type QrTarget =
  { kind: 'ready'; url: string } | { kind: 'missing' } | { kind: 'gone' };

export const qrTarget = (
  { state, metadata }: Readonly<Pick<Connection, 'state' | 'metadata'>>,
  now: number,
): QrTarget => {
  const { shortInvitationUrl, shortInvitationExpiresAt } = metadata ?? {};
  const expiry =
    typeof shortInvitationExpiresAt === 'string'
      ? Date.parse(shortInvitationExpiresAt)
      : NaN;

  return typeof shortInvitationUrl !== 'string' || Number.isNaN(expiry)
    ? { kind: 'missing' }
    : state === ConnectionState.ABANDONED || expiry <= now
      ? { kind: 'gone' }
      : { kind: 'ready', url: shortInvitationUrl };
};
