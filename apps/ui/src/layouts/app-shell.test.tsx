import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createMockAuthClient, MOCK_AUTH_TENANTS } from '@/lib/auth/mock-auth';
import { renderWithAuth } from '@/test/render-with-auth';

import { AppShell } from './app-shell';

describe('AppShell', () => {
  it('frames the page with the tenant switcher, navigation and account menu', async () => {
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: '/',
          element: <AppShell />,
          children: [{ index: true, element: <p>page content</p> }],
        },
      ],
      { client },
    );

    const sidebar = screen.getByRole('complementary');
    expect(
      await within(sidebar).findByRole('button', { name: /acme ministry/i }),
    ).toBeEnabled();
    expect(
      within(screen.getByRole('banner')).queryByRole('button', {
        name: /acme ministry/i,
      }),
    ).not.toBeInTheDocument();
    const navigation = screen.getByRole('navigation', { name: 'Primary' });
    expect(navigation).toBeInTheDocument();
    expect(
      within(navigation)
        .getAllByRole('link')
        .map((link) => link.textContent?.trim()),
    ).toEqual([
      'Dashboard',
      'Connectors',
      'Credential configurations',
      'Issuance profiles',
      'DIDComm connections',
      'API integrations',
      'Manage Users',
    ]);
    expect(within(sidebar).getByText('Acme Ministry')).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Tenants' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /mock user/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Connectors' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage Users' })).toHaveAttribute(
      'href',
      `/tenants/${MOCK_AUTH_TENANTS[0].id}/users`,
    );
    expect(
      screen.getByRole('link', { name: 'Credential configurations' }),
    ).toHaveAttribute(
      'href',
      `/tenants/${MOCK_AUTH_TENANTS[0].id}/credential-definitions`,
    );
    expect(
      screen.getByRole('link', { name: 'DIDComm connections' }),
    ).toHaveAttribute(
      'href',
      `/tenants/${MOCK_AUTH_TENANTS[0].id}/connections`,
    );
    expect(screen.getByText('page content')).toBeInTheDocument();
    await userEvent.click(
      within(sidebar).getByRole('button', { name: /acme ministry/i }),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', { name: /example agency/i }),
    );
    expect(
      await within(sidebar).findByRole('button', { name: /example agency/i }),
    ).toBeEnabled();
  });

  it('hides connectors navigation from users without tenants:admin', async () => {
    const client = createMockAuthClient();
    await client.login();
    await client.switchTenant(MOCK_AUTH_TENANTS[1].id);
    renderWithAuth(
      [
        {
          path: '/',
          element: <AppShell />,
          children: [{ index: true, element: <p>page content</p> }],
        },
      ],
      { client },
    );

    expect(
      screen.queryByRole('link', { name: 'Connectors' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Credential configurations' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Tenants' }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: /example agency/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'API integrations' }),
    ).toHaveAttribute(
      'href',
      `/tenants/${MOCK_AUTH_TENANTS[1].id}/api-clients`,
    );
    expect(
      screen.getByRole('link', { name: 'Issuance profiles' }),
    ).toHaveAttribute(
      'href',
      `/tenants/${MOCK_AUTH_TENANTS[1].id}/issuance-profiles`,
    );
  });

  it('shows Tenants first for a platform admin and opens the tenant list', async () => {
    const user = userEvent.setup();
    const client = createMockAuthClient();
    await client.login();
    const state = client.getState();
    const promoted = {
      ...state,
      user: state.user && {
        ...state.user,
        roles: [...state.user.roles, 'platform-admin'],
        scopes: [],
      },
    };
    client.getState = () => promoted;
    const { router } = renderWithAuth(
      [
        {
          path: '/',
          element: <AppShell />,
          children: [
            { path: 'tenants/:tenantId', element: <p>tenant dashboard</p> },
            {
              path: 'tenants',
              handle: {
                layout: 'centered',
                showSidebarForPlatformAdmin: true,
              },
              element: <p>tenant list</p>,
            },
          ],
        },
      ],
      {
        client,
        initialEntries: [`/tenants/${MOCK_AUTH_TENANTS[0].id}`],
      },
    );

    const navigation = screen.getByRole('navigation', { name: 'Primary' });
    const tenants = within(navigation).getByRole('link', { name: 'Tenants' });
    expect(within(navigation).getAllByRole('link')[0]).toBe(tenants);
    expect(tenants).toHaveAttribute('href', '/tenants');
    expect(tenants).not.toHaveAttribute('aria-current');

    await user.click(tenants);

    expect(await screen.findByText('tenant list')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/tenants');
    expect(
      screen.getByRole('navigation', { name: 'Primary' }),
    ).toBeInTheDocument();
    expect(tenants).toHaveAttribute('aria-current', 'page');
  });

  it('keeps the tenant list centered without a sidebar for other users', async () => {
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: '/',
          element: <AppShell />,
          children: [
            {
              path: 'tenants',
              handle: {
                layout: 'centered',
                showSidebarForPlatformAdmin: true,
              },
              element: <p>tenant list</p>,
            },
          ],
        },
      ],
      { client, initialEntries: ['/tenants'] },
    );

    expect(await screen.findByText('tenant list')).toBeInTheDocument();
    expect(
      screen.queryByRole('navigation', { name: 'Primary' }),
    ).not.toBeInTheDocument();
  });

  it('hides Manage Users from users without the management scope', async () => {
    const client = createMockAuthClient();
    await client.login();
    const state = client.getState();
    client.getState = () => ({
      ...state,
      user: state.user && { ...state.user, roles: ['member'], scopes: [] },
    });
    renderWithAuth(
      [
        {
          path: '/',
          element: <AppShell />,
          children: [{ index: true, element: <p>page content</p> }],
        },
      ],
      { client },
    );

    expect(
      screen.queryByRole('link', { name: 'Manage Users' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Credential configurations' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'API integrations' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Issuance profiles' }),
    ).not.toBeInTheDocument();
  });

  it('hides Manage Users when the token tenant is absent from memberships', async () => {
    const client = createMockAuthClient();
    await client.login();
    client.listAuthTenants = () => Promise.resolve([]);
    renderWithAuth(
      [
        {
          path: '/',
          element: <AppShell />,
          children: [{ index: true, element: <p>page content</p> }],
        },
      ],
      { client },
    );

    expect(await screen.findByText('Unknown tenant')).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Manage Users' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Credential configurations' }),
    ).toHaveAttribute('href', '/dashboard');
  });

  it('navigates to the active tenant users route', async () => {
    const client = createMockAuthClient();
    await client.login();
    const { router } = renderWithAuth(
      [
        {
          path: '/',
          element: <AppShell />,
          children: [
            { index: true, element: <p>home page</p> },
            {
              path: 'tenants/:tenantId/users',
              element: <p>tenant users route</p>,
            },
          ],
        },
      ],
      { client },
    );

    await userEvent.click(
      await screen.findByRole('link', { name: 'Manage Users' }),
    );

    expect(await screen.findByText('tenant users route')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(
      `/tenants/${MOCK_AUTH_TENANTS[0].id}/users`,
    );
  });

  it('navigates through the Connectors link for an authorized user', async () => {
    const client = createMockAuthClient();
    await client.login();
    const { router } = renderWithAuth(
      [
        {
          path: '/',
          element: <AppShell />,
          children: [
            { index: true, element: <p>home page</p> },
            {
              path: 'tenants/:tenantId/connectors',
              element: <p>connector route</p>,
            },
          ],
        },
      ],
      { client },
    );

    await screen.findByRole('button', { name: /acme ministry/i });
    await userEvent.click(screen.getByRole('link', { name: 'Connectors' }));

    expect(await screen.findByText('connector route')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(
      `/tenants/${MOCK_AUTH_TENANTS[0].id}/connectors`,
    );
  });

  it('navigates through the Credential Configurations link', async () => {
    const client = createMockAuthClient();
    await client.login();
    const { router } = renderWithAuth(
      [
        {
          path: '/',
          element: <AppShell />,
          children: [
            { index: true, element: <p>home page</p> },
            {
              path: 'tenants/:tenantId/credential-definitions',
              element: <p>credential definitions route</p>,
            },
          ],
        },
      ],
      { client },
    );

    await screen.findByRole('button', { name: /acme ministry/i });
    await userEvent.click(
      await screen.findByRole('link', { name: 'Credential configurations' }),
    );

    expect(
      await screen.findByText('credential definitions route'),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(
      `/tenants/${MOCK_AUTH_TENANTS[0].id}/credential-definitions`,
    );
  });
});
