import { ConnectionState } from '../connection.entity';

import { qrTarget } from './qr-target';

describe('qrTarget', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z');
  const url = 'https://service.example.test/api/v1/short';
  const live = {
    shortInvitationUrl: url,
    shortInvitationExpiresAt: '2026-01-01T00:00:01.000Z',
  };

  it.each([
    ['ready', ConnectionState.INVITED, live, { kind: 'ready', url }],
    [
      'missing url',
      ConnectionState.INVITED,
      { shortInvitationExpiresAt: live.shortInvitationExpiresAt },
      { kind: 'missing' },
    ],
    [
      'invalid expiry',
      ConnectionState.INVITED,
      { ...live, shortInvitationExpiresAt: 'nope' },
      { kind: 'missing' },
    ],
    [
      'expiry equal to now',
      ConnectionState.INVITED,
      { ...live, shortInvitationExpiresAt: '2026-01-01T00:00:00.000Z' },
      { kind: 'gone' },
    ],
    ['abandoned', ConnectionState.ABANDONED, live, { kind: 'gone' }],
  ])('%s', (_name, state, metadata, expected) => {
    expect(qrTarget({ state, metadata }, now)).toEqual(expected);
  });
});
