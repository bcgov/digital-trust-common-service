import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { API_BASE_PATH } from '@/lib/api/constants';
import { createMockAuthClient, MOCK_AUTH_TENANTS } from '@/lib/auth/mock-auth';
import { mockTenants } from '@/mocks/handlers';
import { server } from '@/mocks/server';
import { renderWithAuth } from '@/test/render-with-auth';

import { TenantLayout } from './tenant-layout';

vi.mock('@/lib/config', () => ({
  getLogViewerSignInUrl: () => 'https://logs.example.test/login/generic_oauth',
}));

const routes = [
  {
    path: '/tenants/:tenantId',
    element: <TenantLayout />,
    children: [
      { index: true, element: <p>overview content</p> },
      { path: 'users', element: <p>users content</p> },
      { path: 'connections', element: <p>connections content</p> },
    ],
  },
  { path: '/tenants', element: <p>tenant list content</p> },
];

const activeTenantId = MOCK_AUTH_TENANTS[0]?.id ?? '';
const otherTenantId = MOCK_AUTH_TENANTS[1]?.id ?? '';

describe('TenantLayout', () => {
  it('renders the tenant the URL and the token agree on', async () => {
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(routes, {
      client,
      initialEntries: [`/tenants/${activeTenantId}`],
    });

    expect(
      await screen.findByRole('heading', { name: 'Acme Ministry' }),
    ).toBeInTheDocument();
    const logsLink = screen.getByRole('link', { name: 'View tenant logs' });
    expect(logsLink).toHaveAttribute(
      'href',
      'https://logs.example.test/login/generic_oauth',
    );
    expect(logsLink).toHaveAttribute('target', '_blank');
    expect(logsLink).toHaveClass('bcds-react-aria-Link');
    expect(logsLink.querySelector('svg')).toBeInTheDocument();
    expect(screen.getByText('overview content')).toBeInTheDocument();
    expect(
      screen.queryByRole('navigation', { name: 'Tenant sections' }),
    ).not.toBeInTheDocument();
  });

  // Grafana follows the token's tenant, so the link would open another one.
  it('hides the logs link for a platform admin viewing another tenant', async () => {
    const client = createMockAuthClient();
    await client.login();
    const state = client.getState();
    client.getState = () => ({
      ...state,
      user: state.user && { ...state.user, roles: ['platform-admin'] },
    });
    renderWithAuth(routes, {
      client,
      initialEntries: [`/tenants/${otherTenantId}`],
    });

    await screen.findByRole('heading');
    expect(
      screen.queryByRole('link', { name: 'View tenant logs' }),
    ).not.toBeInTheDocument();
  });

  it('shows the logs link after a platform admin switches into the tenant', async () => {
    const client = createMockAuthClient();
    await client.login();
    const getState = client.getState.bind(client);
    client.getState = () => {
      const state = getState();
      return {
        ...state,
        user: state.user && { ...state.user, roles: ['platform-admin'] },
      };
    };
    renderWithAuth(routes, {
      client,
      initialEntries: [`/tenants/${otherTenantId}`],
    });

    await screen.findByRole('heading');
    expect(
      screen.queryByRole('link', { name: 'View tenant logs' }),
    ).not.toBeInTheDocument();

    await act(async () => client.switchTenant(otherTenantId));

    expect(
      await screen.findByRole('link', { name: 'View tenant logs' }),
    ).toHaveAttribute('href', 'https://logs.example.test/login/generic_oauth');
  });

  /**
   * The API answers for the token's tenant only, so a URL naming another one
   * would just 404. The user is sent to the same section of their actual
   * tenant, with `replace` so Back does not return to a dead URL.
   */
  it('sends a URL naming another tenant to the same section of the active one', async () => {
    const client = createMockAuthClient();
    await client.login();
    const { router } = renderWithAuth(routes, {
      client,
      initialEntries: [`/tenants/${otherTenantId}/connections`],
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(
        `/tenants/${activeTenantId}/connections`,
      );
    });
    expect(router.state.historyAction).toBe('REPLACE');
    expect(await screen.findByText('connections content')).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'View tenant logs' }),
    ).not.toBeInTheDocument();
  });

  it('omits the tenant heading on the users page', async () => {
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(routes, {
      client,
      initialEntries: [`/tenants/${activeTenantId}/users`],
    });

    expect(await screen.findByText('users content')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Acme Ministry' }),
    ).not.toBeInTheDocument();
  });

  it('shows a warning dialog for a suspended tenant and returns to the list', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id`, () =>
        HttpResponse.json(
          {
            error: {
              code: 'TENANT_NOT_ACTIVE',
              message: 'Tenant is suspended and cannot perform this action',
              tenant_status: 'suspended',
            },
          },
          { status: 403 },
        ),
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(routes, {
      client,
      initialEntries: [`/tenants/${activeTenantId}`],
    });

    const dialog = await screen.findByRole('alertdialog', {
      name: 'Tenant suspended',
    });
    expect(
      within(dialog).getByText('Access to this tenant has been deactivated.'),
    ).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText('overview content')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Close' }));

    expect(await screen.findByText('tenant list content')).toBeInTheDocument();
  });

  it('shows a warning dialog when the tenant response is suspended', async () => {
    const suspendedTenant = mockTenants[0];
    if (!suspendedTenant) throw new Error('missing mock tenant');
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id`, () =>
        HttpResponse.json({ ...suspendedTenant, status: 'suspended' }),
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(routes, {
      client,
      initialEntries: [`/tenants/${activeTenantId}`],
    });

    expect(
      await screen.findByRole('alertdialog', { name: 'Tenant suspended' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('overview content')).not.toBeInTheDocument();
  });

  it('does not label a deactivated tenant as suspended', async () => {
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id`, () =>
        HttpResponse.json(
          {
            error: {
              code: 'TENANT_NOT_ACTIVE',
              message: 'Tenant is deactivated and cannot perform this action',
              tenant_status: 'deactivated',
            },
          },
          { status: 403 },
        ),
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(routes, {
      client,
      initialEntries: [`/tenants/${activeTenantId}`],
    });

    expect(
      await screen.findByText(
        'Tenant is deactivated and cannot perform this action',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('alertdialog', { name: 'Tenant suspended' }),
    ).not.toBeInTheDocument();
  });
});
