import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { InvitationContent } from './invitation-dialog';

vi.mock('qrcode', () => ({
  toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,cXI='),
}));

afterEach(() => vi.useRealTimers());

it('switches from the short link to the original when the link expires', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  render(
    <InvitationContent
      url="https://agent.example.test/original"
      shortUrl="https://service.example.test/short"
      expiresAt="2026-01-01T00:00:01.000Z"
    />,
  );
  const field = screen.getByRole('textbox', { name: 'Invitation URL' });
  expect(field).toHaveValue('https://service.example.test/short');
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(field).toHaveValue('https://agent.example.test/original');
  expect(
    screen.getByText(
      'The short link has expired. The original invitation URL is shown instead.',
    ),
  ).toBeVisible();
});
