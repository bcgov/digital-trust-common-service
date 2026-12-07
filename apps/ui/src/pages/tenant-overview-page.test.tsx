import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { notify } from '@/components/common/sonner';
import { TenantSwitcher } from '@/components/tenant/tenant-switcher';
import { API_BASE_PATH } from '@/lib/api/constants';
import { createMockAuthClient } from '@/lib/auth/mock-auth';
import type { AuthClient } from '@/lib/auth/types';
import {
  mockConnections,
  mockTenantOnboarding,
  mockTenants,
} from '@/mocks/handlers';
import { server } from '@/mocks/server';
import { renderWithAuth } from '@/test/render-with-auth';

import { TenantOverviewPage } from './tenant-overview-page';

const tenantId = mockTenants[0]?.id ?? '';

async function signedIn(): Promise<AuthClient> {
  const client = createMockAuthClient();
  await client.login();
  return client;
}

function renderOverview(client: AuthClient) {
  renderWithAuth(
    [{ path: '/tenants/:tenantId', element: <TenantOverviewPage /> }],
    { client, initialEntries: [`/tenants/${tenantId}`] },
  );
}

describe('TenantOverviewPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('counts definitions from a bare array and connections from an envelope', async () => {
    renderOverview(await signedIn());

    expect(await screen.findByText('2')).toBeInTheDocument();
    expect(await screen.findByText('1')).toBeInTheDocument();
  });

  it('marks a count as a lower bound when the page is not the whole list', async () => {
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, () =>
        HttpResponse.json({
          data: mockConnections,
          pagination: { next_cursor: 'next', has_more: true },
        }),
      ),
    );
    renderOverview(await signedIn());

    expect(await screen.findByText('1+')).toBeInTheDocument();
  });

  it('shows a quiet unavailable state when the role cannot read a figure', async () => {
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/credential-definitions`, () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: 'Missing scope' } },
          { status: 403 },
        ),
      ),
    );
    renderOverview(await signedIn());

    expect(
      await screen.findByText('Not available for your role.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('reports any other failure as an error', async () => {
    server.use(
      http.get(
        `${API_BASE_PATH}/tenants/:id/credential-definitions`,
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    renderOverview(await signedIn());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /failed to load/i,
    );
  });

  it('stubs the figure the API cannot provide yet', async () => {
    renderOverview(await signedIn());

    expect(await screen.findByText('Recent operations')).toBeInTheDocument();
    expect(screen.getByText('Coming soon.')).toBeInTheDocument();
  });

  it('shows setup progress and links to the next unblocked step', async () => {
    renderOverview(await signedIn());

    expect(
      await screen.findByRole('progressbar', { name: 'Setup progress' }),
    ).toHaveAttribute('aria-valuenow', '50');
    expect(
      screen.getByRole('link', { name: 'Continue setup' }),
    ).toHaveAttribute('href', `/tenants/${tenantId}/setup`);
  });

  it('shows prerequisite blockers and links to the first unblocked step', async () => {
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/onboarding`, () =>
        HttpResponse.json({
          steps: [
            {
              name: 'configure-connector',
              completed: false,
              blocked_by: [],
            },
            {
              name: 'register-credential-definition',
              completed: false,
              blocked_by: ['configure-connector'],
            },
            {
              name: 'create-issuance-profile',
              completed: false,
              blocked_by: [
                'configure-connector',
                'register-credential-definition',
              ],
            },
            {
              name: 'register-api-client',
              completed: false,
              blocked_by: [],
            },
          ],
          progress_percent: 0,
        }),
      ),
    );
    renderOverview(await signedIn());

    expect(
      await screen.findByText(
        'Complete Configure a connector and Register a credential definition first.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Continue setup' }),
    ).toHaveAttribute('href', `/tenants/${tenantId}/setup`);
  });

  it('shows a completed setup state without a setup action', async () => {
    const completeStatus = {
      ...mockTenantOnboarding,
      progress_percent: 100,
      steps: mockTenantOnboarding.steps.map((step) => ({
        ...step,
        completed: true,
        blocked_by: [],
      })),
    };
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/onboarding`, () =>
        HttpResponse.json(completeStatus),
      ),
    );
    renderOverview(await signedIn());

    expect(
      await screen.findByRole('heading', { name: 'Tenant setup complete' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Configure connector' }),
    ).not.toBeInTheDocument();
  });

  it('links quick actions to their tenant sections', async () => {
    renderOverview(await signedIn());

    expect(
      await screen.findByRole('link', { name: 'Issue credential' }),
    ).toHaveAttribute('href', `/tenants/${tenantId}/credentials`);
    expect(
      screen.getByRole('link', { name: 'Verify presentation' }),
    ).toHaveAttribute('href', `/tenants/${tenantId}/credentials`);
    expect(screen.getByRole('link', { name: 'Manage users' })).toHaveAttribute(
      'href',
      `/tenants/${tenantId}/users`,
    );
  });

  it('omits the manage-users quick action when the token lacks its scope', async () => {
    const client = await signedIn();
    const state = client.getState();
    const stripped = {
      ...state,
      user: state.user && { ...state.user, roles: ['member'], scopes: [] },
    };
    client.getState = () => stripped;
    renderOverview(client);

    expect(
      await screen.findByRole('link', { name: 'Issue credential' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Manage users' }),
    ).not.toBeInTheDocument();
  });

  it('keeps the tenant details', async () => {
    renderOverview(await signedIn());

    expect(await screen.findByText('acme-ministry')).toBeInTheDocument();
  });

  it('displays and copies the tenant ID from the details', async () => {
    const user = userEvent.setup();
    const successToast = vi.spyOn(notify, 'success').mockReturnValue(0);
    renderOverview(await signedIn());

    const label = await screen.findByText('Tenant ID', { selector: 'dt' });
    const copyButton = screen.getByRole('button', { name: 'Copy tenant ID' });
    expect(label.nextElementSibling).toHaveTextContent(tenantId);
    expect(label.nextElementSibling).toContainElement(copyButton);

    await user.click(copyButton);

    await expect(navigator.clipboard.readText()).resolves.toBe(tenantId);
    await waitFor(() =>
      expect(successToast).toHaveBeenCalledWith('Tenant ID copied.'),
    );
  });

  it('displays and copies the current access token with its expiry', async () => {
    const user = userEvent.setup();
    const client = await signedIn();
    const expiresAt = Math.floor(Date.now() / 1000) + 300;
    const token = `header.${btoa(JSON.stringify({ exp: expiresAt }))}.signature`;
    vi.spyOn(client, 'getAccessToken').mockReturnValue(token);
    vi.spyOn(notify, 'success').mockReturnValue(0);
    renderOverview(client);

    const button = await screen.findByRole('button', {
      name: 'Get auth token',
    });
    const details = screen
      .getByRole('heading', { name: 'Details' })
      .closest('section');
    expect(details?.querySelector('dl')?.compareDocumentPosition(button)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await user.click(button);
    expect(screen.getByRole('dialog', { name: 'Auth token' })).toBeVisible();
    expect(screen.getByText(token)).toBeVisible();
    const formattedExpiry = new Intl.DateTimeFormat('en', {
      dateStyle: 'medium',
      timeStyle: 'long',
    }).format(new Date(expiresAt * 1000));
    expect(screen.getByText(`Expires at ${formattedExpiry}.`)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Copy token' }));
    await expect(navigator.clipboard.readText()).resolves.toBe(token);
    await user.click(screen.getByText('Close', { selector: 'button' }));
    expect(screen.queryByText(token)).not.toBeInTheDocument();
  });

  it('warns when the token is expired and belongs to a different tenant', async () => {
    const user = userEvent.setup();
    const client = await signedIn();
    const state = client.getState();
    client.getState = () => ({
      ...state,
      user: state.user && { ...state.user, tenantId: 'other-tenant' },
    });
    const token = `header.${btoa(JSON.stringify({ exp: 1 }))}.signature`;
    vi.spyOn(client, 'getAccessToken').mockReturnValue(token);
    renderOverview(client);

    await user.click(
      await screen.findByRole('button', { name: 'Get auth token' }),
    );
    expect(screen.getByText(/This token has expired/)).toBeVisible();
    expect(screen.getByText(/active tenant \(other-tenant\)/)).toBeVisible();
  });

  it('refreshes the session token and updates the expiry and copied value', async () => {
    const user = userEvent.setup();
    const client = await signedIn();
    const oldToken = `header.${btoa(JSON.stringify({ exp: 1 }))}.signature`;
    const expiresAt = Math.floor(Date.now() / 1000) + 300;
    const freshToken = `header.${btoa(JSON.stringify({ exp: expiresAt }))}.signature`;
    vi.spyOn(client, 'getAccessToken').mockReturnValue(oldToken);
    const refresh = vi.spyOn(client, 'refresh').mockResolvedValue(freshToken);
    vi.spyOn(notify, 'success').mockReturnValue(0);
    renderOverview(client);

    await user.click(
      await screen.findByRole('button', { name: 'Get auth token' }),
    );
    expect(screen.getByText(/This token has expired/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Refresh token' }));

    expect(await screen.findByText(freshToken)).toBeVisible();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(oldToken)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/This token has expired/),
    ).not.toBeInTheDocument();
    const formattedExpiry = new Intl.DateTimeFormat('en', {
      dateStyle: 'medium',
      timeStyle: 'long',
    }).format(new Date(expiresAt * 1000));
    expect(screen.getByText(`Expires at ${formattedExpiry}.`)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Copy token' }));
    await expect(navigator.clipboard.readText()).resolves.toBe(freshToken);
  });

  it('reports refresh failure and keeps the existing token visible', async () => {
    const user = userEvent.setup();
    const client = await signedIn();
    vi.spyOn(client, 'getAccessToken').mockReturnValue('existing-token');
    vi.spyOn(client, 'refresh').mockResolvedValue(null);
    renderOverview(client);

    await user.click(
      await screen.findByRole('button', { name: 'Get auth token' }),
    );
    await user.click(screen.getByRole('button', { name: 'Refresh token' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not refresh the access token. Please sign in again.',
    );
    expect(screen.getByText('existing-token')).toBeVisible();
  });

  it('reports an unavailable token and an unknown expiry', async () => {
    const user = userEvent.setup();
    const client = await signedIn();
    const getToken = vi.spyOn(client, 'getAccessToken').mockReturnValue(null);
    const errorToast = vi.spyOn(notify, 'danger').mockReturnValue(0);
    renderOverview(client);

    const button = await screen.findByRole('button', {
      name: 'Get auth token',
    });
    await user.click(button);
    expect(errorToast).toHaveBeenCalledWith(
      'Your session token is unavailable. Sign in again and try again.',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    getToken.mockReturnValue('invalid-token');
    await user.click(button);
    expect(
      screen.getByText('The expiration time is unavailable.'),
    ).toBeVisible();
  });

  it('updates the displayed and copied ID after switching tenants', async () => {
    const agency = mockTenants[1];
    if (!agency?.id) throw new Error('Expected the second mock tenant ID');
    const user = userEvent.setup();
    const client = await signedIn();
    vi.spyOn(notify, 'success').mockReturnValue(0);
    renderWithAuth(
      [
        {
          path: '/tenants/:tenantId',
          element: (
            <>
              <TenantSwitcher />
              <TenantOverviewPage />
            </>
          ),
        },
      ],
      { client, initialEntries: [`/tenants/${tenantId}`] },
    );

    expect(await screen.findByText(tenantId)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: /acme ministry/i }),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: /example agency/i }),
    );

    expect(await screen.findByText(agency.id)).toBeVisible();
    expect(screen.queryByText(tenantId)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy tenant ID' }));
    await expect(navigator.clipboard.readText()).resolves.toBe(agency.id);
  });

  it.each(['unavailable', 'denied'] as const)(
    'reports when clipboard access is %s',
    async (failure) => {
      const user = userEvent.setup();
      const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      if (!clipboard) throw new Error('Expected the clipboard test stub');
      const errorToast = vi.spyOn(notify, 'danger').mockReturnValue(0);
      const successToast = vi.spyOn(notify, 'success').mockReturnValue(0);
      if (failure === 'unavailable') {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: undefined,
        });
      } else {
        vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(
          new Error('Clipboard access denied'),
        );
      }

      try {
        renderOverview(await signedIn());
        await user.click(
          await screen.findByRole('button', { name: 'Copy tenant ID' }),
        );

        await waitFor(() =>
          expect(errorToast).toHaveBeenCalledWith(
            'Could not copy the tenant ID. Select it and copy it manually.',
          ),
        );
        expect(successToast).not.toHaveBeenCalled();
        expect(screen.getByText(tenantId)).toBeVisible();
      } finally {
        Object.defineProperty(navigator, 'clipboard', clipboard);
      }
    },
  );
});
