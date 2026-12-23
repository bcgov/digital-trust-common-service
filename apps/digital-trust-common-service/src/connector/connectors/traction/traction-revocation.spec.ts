import {
  RevocationEntry,
  RevocationRejectedError,
} from '@app/credential-ports';

import {
  classifyRevocationRejection,
  toEntryOutcome,
} from './traction-revocation';

describe('traction-revocation', () => {
  it.each([
    [
      '400: No revocation registry record found for id rr-1',
      'REVOCATION_REGISTRY_NOT_FOUND',
    ],
    ['No revocation list found for rr-1', 'REVOCATION_LIST_NOT_FOUND'],
    [
      'Credential definition does not support revocation registry',
      'REVOCATION_NOT_SUPPORTED',
    ],
    ['connection_id must be set when notify', 'REVOCATION_REQUEST_INVALID'],
    ['notify_version is required', 'REVOCATION_REQUEST_INVALID'],
    ['something else', 'REVOCATION_REJECTED'],
    ['', 'REVOCATION_REJECTED'],
  ])('classifies %j as %s', (reason, code) => {
    expect(classifyRevocationRejection(reason).code).toBe(code);
  });

  describe('toEntryOutcome', () => {
    const entry: RevocationEntry = { statusListId: 'rr-1', index: '1' };
    const error = new RevocationRejectedError();

    it.each([
      ['confirmed beats rejected', ['1'], true, true, 'published'],
      ['awaiting beats rejected', [], true, true, 'pending'],
      ['rejected', [], false, true, 'rejected'],
      ['no evidence', [], false, false, 'unpublished'],
    ])('%s', (_label, indices, awaiting, rejected, kind) => {
      expect(
        toEntryOutcome(entry, {
          confirmed: { 'rr-1': indices },
          awaitingLedger: new Set(awaiting ? [entry] : []),
          rejections: new Map(rejected ? [[entry, error]] : []),
        }).kind,
      ).toBe(kind);
    });
  });
});
