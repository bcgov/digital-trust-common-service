import { focusManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notify } from '@/components/common/sonner';
import { apiClient } from '@/lib/api/client';
import { API_BASE_PATH } from '@/lib/api/constants';
import { connectionKeys } from '@/lib/api/queries/connections';
import { createMockAuthClient, MOCK_AUTH_TENANTS } from '@/lib/auth/mock-auth';
import { mockConnections, mockConnectors } from '@/mocks/handlers';
import { server } from '@/mocks/server';
import { renderWithAuth } from '@/test/render-with-auth';

import { ConnectionsPage } from './connections-page';

const tenantId = MOCK_AUTH_TENANTS[0].id;
const path = `/tenants/${tenantId}/connections`;

const { generateQr } = vi.hoisted(() => ({
  generateQr: vi.fn<(url: string, options: unknown) => Promise<string>>(),
}));
vi.mock('qrcode', () => ({ toDataURL: generateQr }));

async function renderPage() {
  const client = createMockAuthClient();
  await client.login();
  renderWithAuth(
    [{ path: '/tenants/:tenantId/connections', element: <ConnectionsPage /> }],
    { client, initialEntries: [path] },
  );
  return client;
}

async function openConnectionDetails() {
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Actions for connection Alice',
    }),
  );
  await userEvent.click(
    await screen.findByRole('menuitem', { name: 'View details' }),
  );
  return screen.findByRole('dialog', { name: 'Connection details' });
}

async function openDeleteConnection(name = 'Alice') {
  await userEvent.click(
    await screen.findByRole('button', {
      name: `Actions for connection ${name}`,
    }),
  );
  await userEvent.click(
    await screen.findByRole('menuitem', { name: 'Delete' }),
  );
  return screen.findByRole('alertdialog', { name: 'Delete connection?' });
}

describe('ConnectionsPage', () => {
  beforeEach(() => {
    generateQr.mockReset();
    generateQr.mockResolvedValue('data:image/png;base64,cXI=');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    focusManager.setFocused(undefined);
  });

  it('polls all loaded pages only while visible and resumes when the tab becomes visible', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    focusManager.setFocused(true);
    let states = ['responded', 'requested'];
    const requested = vi.fn();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        requested(cursor);
        return HttpResponse.json({
          data: [
            {
              ...mockConnections[0],
              id: cursor ? 'second' : 'first',
              their_label: cursor ? 'Bob' : 'Alice',
              state: states[cursor ? 1 : 0],
            },
          ],
          pagination: {
            has_more: !cursor,
            next_cursor: cursor ? null : 'next-page',
          },
        });
      }),
    );
    const client = createMockAuthClient();
    await client.login();
    const { router } = renderWithAuth(
      [
        {
          path: '/tenants/:tenantId/connections',
          element: <ConnectionsPage />,
        },
        { path: '/elsewhere', element: <p>Elsewhere</p> },
      ],
      { client, initialEntries: [path] },
    );
    await screen.findByText('Responded');
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('Requested');
    expect(requested.mock.calls).toEqual([[null], ['next-page']]);

    states = ['active', 'completed'];
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(await screen.findByText('Active')).toBeVisible();
    expect(screen.getByText('Completed')).toBeVisible();
    expect(requested.mock.calls).toEqual([
      [null],
      ['next-page'],
      [null],
      ['next-page'],
    ]);

    act(() => focusManager.setFocused(false));
    states = ['abandoned', 'abandoned'];
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(requested).toHaveBeenCalledTimes(4);

    act(() => focusManager.setFocused(true));
    expect(await screen.findAllByText('Abandoned')).toHaveLength(2);
    expect(requested).toHaveBeenCalledTimes(6);

    await act(async () => router.navigate('/elsewhere'));
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(requested).toHaveBeenCalledTimes(6);
  });

  it('rebuilds loaded page boundaries after insertions and deletions', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    focusManager.setFocused(true);
    let names = ['Alice', 'Bob', 'Carol', 'Dave'];
    const requested = vi.fn();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        requested(cursor);
        const start = cursor ? names.indexOf(cursor) + 1 : 0;
        const page = names.slice(start, start + 2);
        const hasMore = start + page.length < names.length;
        return HttpResponse.json({
          data: page.map((name) => ({
            ...mockConnections[0],
            id: name,
            their_label: name,
            metadata: {},
          })),
          pagination: {
            has_more: hasMore,
            next_cursor: hasMore ? page.at(-1) : null,
          },
        });
      }),
    );
    await renderPage();
    await screen.findByText('Alice');
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('Dave');

    const rowNames = () =>
      within(screen.getByRole('table', { name: 'DIDComm connections' }))
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0].textContent);

    expect(rowNames()).toEqual(['Alice', 'Bob', 'Carol', 'Dave']);
    names = ['New', ...names];
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() =>
      expect(rowNames()).toEqual(['New', 'Alice', 'Bob', 'Carol']),
    );
    expect(requested.mock.calls).toEqual([[null], ['Bob'], [null], ['Alice']]);

    act(() => focusManager.setFocused(false));
    names = ['New', 'Bob', 'Carol', 'Dave'];
    act(() => focusManager.setFocused(true));
    await waitFor(() =>
      expect(rowNames()).toEqual(['New', 'Bob', 'Carol', 'Dave']),
    );
    expect(requested.mock.calls).toEqual([
      [null],
      ['Bob'],
      [null],
      ['Alice'],
      [null],
      ['Bob'],
    ]);
  });

  it('refreshes a fresh cached list when navigating back to the page', async () => {
    let established = false;
    const requested = vi.fn();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, () => {
        requested();
        return HttpResponse.json({
          data: [
            {
              ...mockConnections[0],
              state: established ? 'active' : 'invited',
            },
          ],
          pagination: { has_more: false, next_cursor: null },
        });
      }),
    );
    const client = createMockAuthClient();
    await client.login();
    const { router, queryClient } = renderWithAuth(
      [
        {
          path: '/tenants/:tenantId/connections',
          element: <ConnectionsPage />,
        },
        { path: '/elsewhere', element: <p>Elsewhere</p> },
      ],
      { client, initialEntries: [path] },
    );
    await screen.findByText('Invited');
    queryClient.setQueryDefaults(connectionKeys.pages(tenantId, {}), {
      staleTime: Infinity,
      refetchOnWindowFocus: false,
    });

    await act(async () => router.navigate('/elsewhere'));
    established = true;
    await act(async () => router.navigate(path));

    expect(await screen.findByText('Active')).toBeVisible();
    expect(screen.queryByText('Invited')).not.toBeInTheDocument();
    expect(requested).toHaveBeenCalledTimes(2);
  });

  it('lists DIDComm v1 connections for the active tenant across cursor pages', async () => {
    const requested = vi.fn();
    server.use(
      http.get(
        `${API_BASE_PATH}/tenants/:id/connections`,
        ({ params, request }) => {
          const query = new URL(request.url).searchParams;
          const cursor = query.get('cursor');
          requested(params.id, query.get('protocol'), cursor);
          return HttpResponse.json(
            cursor
              ? {
                  data: [
                    {
                      id: 'second',
                      their_label: null,
                      their_did: null,
                      state: 'invited',
                      protocol: 'didcomm-v1',
                    },
                  ],
                  pagination: { has_more: false, next_cursor: null },
                }
              : {
                  data: [
                    {
                      id: 'first',
                      their_label: 'Alice',
                      their_did: 'did:example:alice',
                      state: 'active',
                      protocol: 'didcomm-v1',
                      created_at: '2026-01-01T00:00:00Z',
                      updated_at: '2026-01-02T12:34:56Z',
                    },
                    {
                      id: 'excluded',
                      their_label: 'Other protocol',
                      state: 'active',
                      protocol: 'openid4vc',
                    },
                  ],
                  pagination: { has_more: true, next_cursor: 'next-page' },
                },
          );
        },
      ),
    );
    await renderPage();

    const table = await screen.findByRole('table', {
      name: 'DIDComm connections',
    });
    expect(within(table).getByText('Alice')).toBeVisible();
    expect(within(table).getByText('did:example:alice')).toBeVisible();
    expect(within(table).getByText('Active')).toBeVisible();
    expect(
      within(table).getByRole('columnheader', { name: 'Last updated' }),
    ).toBeVisible();
    expect(
      within(table).getByText(
        new Intl.DateTimeFormat('en', {
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
          hour: 'numeric',
          minute: 'numeric',
          second: 'numeric',
        }).format(new Date('2026-01-02T12:34:56Z')),
      ),
    ).toHaveAttribute('datetime', '2026-01-02T12:34:56Z');
    expect(within(table).queryByText('Other protocol')).not.toBeInTheDocument();
    expect(
      within(table).queryByRole('columnheader', { name: 'Connected since' }),
    ).not.toBeInTheDocument();
    expect(
      within(table).queryByRole('columnheader', { name: 'Protocol' }),
    ).not.toBeInTheDocument();
    expect(requested).toHaveBeenCalledWith(tenantId, null, null);

    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await within(table).findByText('Invited')).toBeVisible();
    expect(within(table).getByText('Alice')).toBeVisible();
    expect(within(table).getAllByText('Not available')).toHaveLength(3);
    expect(requested).toHaveBeenCalledWith(tenantId, null, 'next-page');
    expect(
      screen.queryByRole('button', { name: 'Load more' }),
    ).not.toBeInTheDocument();
  });

  it('identifies invitations by retained invitation metadata rather than state or the multi-use flag alone', async () => {
    const cases = [
      {
        label: 'Reusable invitation',
        state: 'invited',
        metadata: {
          multiUse: true,
          invitationId: 'reusable-1',
          invitationUrl: 'https://wallet.example.test/invite/reusable-1',
        },
        expected: 'Multi use',
      },
      {
        label: 'Single-use invitation',
        state: 'invited',
        metadata: { multiUse: false, invitationId: 'single-1' },
        expected: 'Single use',
      },
      {
        label: 'Retained invitation ID',
        state: 'active',
        metadata: { invitationId: 'pending-binding-1' },
        expected: 'Single use',
      },
      {
        label: 'Retained invitation URL',
        state: 'responded',
        metadata: {
          invitationUrl: 'https://wallet.example.test/invite/pending-1',
        },
        expected: 'Single use',
      },
      {
        label: 'Established connection',
        state: 'completed',
        metadata: {},
        expected: '',
      },
      {
        label: 'Multi-use peer',
        state: 'active',
        metadata: { multiUse: true },
        expected: '',
      },
      {
        label: 'No invitation metadata',
        state: 'invited',
        metadata: undefined,
        expected: '',
      },
    ];
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, () =>
        HttpResponse.json({
          data: cases.map(({ label, state, metadata }, index) => ({
            ...mockConnections[0],
            id: `connection-${index}`,
            their_label: label,
            state,
            metadata,
          })),
          pagination: { has_more: false, next_cursor: null },
        }),
      ),
    );
    await renderPage();
    const table = await screen.findByRole('table', {
      name: 'DIDComm connections',
    });
    expect(
      within(table).getByRole('columnheader', { name: 'Invitation' }),
    ).toBeVisible();
    const rows = within(table).getAllByRole('row').slice(1);
    for (const [index, { label, expected }] of cases.entries()) {
      const row = rows[index];
      const cells = within(row).getAllByRole('cell');
      if (!expected) {
        expect(cells[0]).toHaveTextContent(label);
        expect(cells[1]).toHaveTextContent('did:example:alice');
        expect(cells[3]).toBeEmptyDOMElement();
        expect(
          within(row).queryByRole('button', {
            name: /Single use|Multi use/,
          }),
        ).not.toBeInTheDocument();
      } else {
        expect(cells[0]).toBeEmptyDOMElement();
        expect(cells[1]).toBeEmptyDOMElement();
        const button = within(row).getByRole('button', { name: expected });
        expect(button).toBeEnabled();
        expect(button).toHaveAttribute('aria-haspopup', 'dialog');
      }
    }
  });

  it.each([false, true])(
    'opens a saved invitation QR and URL without creating another invitation, multi-use: %s',
    async (multiUse) => {
      const user = userEvent.setup();
      const posted = vi.spyOn(apiClient, 'post');
      const copied = vi.spyOn(navigator.clipboard, 'writeText');
      const url = `https://wallet.example.test/invite/${multiUse ? 'multi' : 'single'}`;
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id/connections`, ({ params }) =>
          HttpResponse.json({
            data:
              params.id === tenantId
                ? [
                    {
                      ...mockConnections[0],
                      state: 'invited',
                      metadata: {
                        invitationId: 'invitation-1',
                        invitationUrl: url,
                        multiUse,
                      },
                    },
                  ]
                : [],
            pagination: { has_more: false, next_cursor: null },
          }),
        ),
      );
      const client = await renderPage();
      const trigger = await screen.findByRole('button', {
        name: multiUse ? 'Multi use' : 'Single use',
      });
      expect(generateQr).not.toHaveBeenCalled();
      await user.click(trigger);
      const dialog = await screen.findByRole('dialog', {
        name: 'Invitation',
      });
      const urlField = within(dialog).getByRole('textbox', {
        name: 'Invitation URL',
      });
      expect(urlField).toHaveValue(url);
      expect(urlField).toHaveAttribute('readonly');
      expect(
        await within(dialog).findByRole('img', {
          name: 'DIDComm invitation QR code',
        }),
      ).toHaveAttribute('src', 'data:image/png;base64,cXI=');
      expect(generateQr).toHaveBeenCalledWith(url, {
        width: 256,
        margin: 4,
        errorCorrectionLevel: 'L',
      });
      await user.click(
        within(dialog).getByRole('button', { name: 'Copy invitation URL' }),
      );
      expect(copied).toHaveBeenCalledWith(url);
      expect(posted).not.toHaveBeenCalled();
      await user.click(
        within(dialog).getByText('Close', { selector: 'button' }),
      );
      expect(dialog).not.toBeInTheDocument();
      await user.click(trigger);
      await screen.findByRole('dialog', { name: 'Invitation' });
      await user.keyboard('{Escape}');
      expect(
        screen.queryByRole('dialog', { name: 'Invitation' }),
      ).not.toBeInTheDocument();
      await user.click(trigger);
      await screen.findByRole('dialog', { name: 'Invitation' });
      await act(async () => client.switchTenant(MOCK_AUTH_TENANTS[1].id));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue(url)).not.toBeInTheDocument();
    },
  );

  it.each([undefined, '   ', 123])(
    'reports an unavailable saved invitation URL instead of generating a QR: %s',
    async (invitationUrl) => {
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id/connections`, () =>
          HttpResponse.json({
            data: [
              {
                ...mockConnections[0],
                metadata: {
                  invitationId: 'invitation-1',
                  invitationUrl,
                },
              },
            ],
            pagination: { has_more: false, next_cursor: null },
          }),
        ),
      );
      await renderPage();
      await userEvent.click(
        await screen.findByRole('button', { name: 'Single use' }),
      );
      const dialog = await screen.findByRole('dialog', {
        name: 'Invitation',
      });
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'The invitation URL is not available for this connection.',
      );
      expect(within(dialog).queryByRole('img')).not.toBeInTheDocument();
      expect(generateQr).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      expiry: '2099-01-01T00:00:00.000Z',
      expected: 'https://service.example.test/short',
    },
    {
      expiry: '2000-01-01T00:00:00.000Z',
      expected: 'https://agent.example.test/original',
    },
  ])(
    'uses the correct saved invitation URL for expiry $expiry',
    async ({ expiry, expected }) => {
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id/connections`, () =>
          HttpResponse.json({
            data: [
              {
                ...mockConnections[0],
                metadata: {
                  invitationId: 'invitation-1',
                  invitationUrl: 'https://agent.example.test/original',
                  shortInvitationUrl: 'https://service.example.test/short',
                  shortInvitationExpiresAt: expiry,
                },
              },
            ],
            pagination: { has_more: false, next_cursor: null },
          }),
        ),
      );
      await renderPage();
      await userEvent.click(
        await screen.findByRole('button', { name: 'Single use' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'Invitation' });
      expect(
        within(dialog).getByRole('textbox', { name: 'Invitation URL' }),
      ).toHaveValue(expected);
      await waitFor(() =>
        expect(generateQr).toHaveBeenCalledWith(expected, {
          width: 256,
          margin: 4,
          errorCorrectionLevel: 'L',
        }),
      );
    },
  );

  it('allows loading more when a page has no DIDComm v1 connections', async () => {
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        return HttpResponse.json({
          data: [
            {
              id: cursor ? 'second' : 'first',
              their_label: cursor ? 'Alice' : 'Other protocol',
              state: 'active',
              protocol: cursor ? 'didcomm-v1' : 'didcomm-v2',
            },
          ],
          pagination: {
            has_more: !cursor,
            next_cursor: cursor ? null : 'next-page',
          },
        });
      }),
    );
    await renderPage();
    const loadMore = await screen.findByRole('button', { name: 'Load more' });
    expect(screen.queryByText('Other protocol')).not.toBeInTheDocument();
    expect(
      screen.queryByText('No DIDComm connections yet'),
    ).not.toBeInTheDocument();
    await userEvent.click(loadMore);
    expect(await screen.findByText('Alice')).toBeVisible();
  });

  it('shows an empty state when no connections exist', async () => {
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, () =>
        HttpResponse.json({
          data: [],
          pagination: { has_more: false, next_cursor: null },
        }),
      ),
    );
    await renderPage();
    expect(
      await screen.findByRole('heading', {
        name: 'No DIDComm connections yet',
      }),
    ).toBeVisible();
  });

  it('does not show the previous tenant while the next tenant loads', async () => {
    const otherTenantId = MOCK_AUTH_TENANTS[1].id;
    let releaseNextTenant: () => void = () => {};
    const nextTenantReady = new Promise<void>((resolve) => {
      releaseNextTenant = resolve;
    });
    const requested = vi.fn();
    server.use(
      http.get(
        `${API_BASE_PATH}/tenants/:id/connections`,
        async ({ params }) => {
          requested(params.id);
          if (params.id === otherTenantId) await nextTenantReady;
          return HttpResponse.json({
            data: [
              {
                id: String(params.id),
                their_label: params.id === otherTenantId ? 'Bob' : 'Alice',
                state: 'active',
                protocol: 'didcomm-v1',
              },
            ],
            pagination: { has_more: false, next_cursor: null },
          });
        },
      ),
    );
    const client = await renderPage();
    expect(await screen.findByText('Alice')).toBeVisible();
    await act(async () => client.switchTenant(otherTenantId));
    await waitFor(() => expect(requested).toHaveBeenCalledWith(otherTenantId));
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
    act(() => releaseNextTenant());
    expect(await screen.findByText('Bob')).toBeVisible();
  });

  it('retries a failed next page without losing already loaded connections', async () => {
    let attempts = 0;
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        if (cursor && attempts++ === 0) {
          return new HttpResponse(null, { status: 500 });
        }
        return HttpResponse.json({
          data: [
            {
              id: cursor ? 'second' : 'first',
              their_label: cursor ? 'Bob' : 'Alice',
              state: 'active',
              protocol: 'didcomm-v1',
            },
          ],
          pagination: {
            has_more: !cursor,
            next_cursor: cursor ? null : 'next-page',
          },
        });
      }),
    );
    await renderPage();
    expect(await screen.findByText('Alice')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByText('Alice')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Bob')).toBeVisible();
    expect(screen.getByText('Alice')).toBeVisible();
  });

  it('does not request connections without the required scope', async () => {
    const requested = vi.fn();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, () => {
        requested();
        return HttpResponse.json({ data: [] });
      }),
    );
    const client = createMockAuthClient();
    await client.login();
    const state = client.getState();
    client.getState = () => ({
      ...state,
      user: state.user && { ...state.user, scopes: [], roles: [] },
    });
    renderWithAuth(
      [
        {
          path: '/tenants/:tenantId/connections',
          element: <ConnectionsPage />,
        },
      ],
      { client, initialEntries: [path] },
    );

    expect(
      screen.getByText(/need the connections:manage scope/i),
    ).toBeVisible();
    await waitFor(() => expect(requested).not.toHaveBeenCalled());
  });

  it('shows access denied when the API rejects a stale scope', async () => {
    server.use(
      http.get(
        `${API_BASE_PATH}/tenants/:id/connections`,
        () => new HttpResponse(null, { status: 403 }),
      ),
    );
    await renderPage();
    expect(
      await screen.findByText(/need the connections:manage scope/i),
    ).toBeVisible();
  });

  it('loads current connection details on demand and closes the drawer with Escape', async () => {
    let releaseDetails: () => void = () => {};
    const detailsReady = new Promise<void>((resolve) => {
      releaseDetails = resolve;
    });
    const requested = vi.fn();
    const createdAt = '2026-06-02T12:34:56.000Z';
    server.use(
      http.get(
        `${API_BASE_PATH}/tenants/:id/connections/:connectionId`,
        async ({ params }) => {
          requested(params.id, params.connectionId);
          await detailsReady;
          return HttpResponse.json({
            ...mockConnections[0],
            their_label: 'Alice current',
            state: 'completed',
            created_at: createdAt,
          });
        },
      ),
    );
    await renderPage();
    expect(await screen.findByText('Alice')).toBeVisible();
    expect(requested).not.toHaveBeenCalled();

    const drawer = await openConnectionDetails();
    expect(
      within(drawer).getByText('Loading connection details...'),
    ).toBeVisible();
    act(() => releaseDetails());

    expect(await within(drawer).findByText('Alice current')).toBeVisible();
    expect(within(drawer).getByText('did:example:alice')).toBeVisible();
    expect(within(drawer).getByText('Completed')).toBeVisible();
    expect(
      within(drawer).getByText(
        new Intl.DateTimeFormat('en', {
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
          hour: 'numeric',
          minute: 'numeric',
          second: 'numeric',
        }).format(new Date(createdAt)),
      ),
    ).toHaveAttribute('datetime', createdAt);
    expect(within(drawer).queryByText('Protocol')).not.toBeInTheDocument();
    expect(
      within(drawer).queryByText('Connected since'),
    ).not.toBeInTheDocument();
    expect(requested).toHaveBeenCalledExactlyOnceWith(
      tenantId,
      mockConnections[0].id,
    );

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(drawer).not.toBeInTheDocument());
  });

  it('refreshes reopened details after the list advances even when cached details are fresh', async () => {
    let established = false;
    const requested = vi.fn();
    const currentConnection = () => ({
      ...mockConnections[0],
      state: established ? 'active' : 'invited',
    });
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, () =>
        HttpResponse.json({
          data: [currentConnection()],
          pagination: { has_more: false, next_cursor: null },
        }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/connections/:connectionId`, () => {
        requested();
        return HttpResponse.json(currentConnection());
      }),
    );
    const client = createMockAuthClient();
    await client.login();
    const { queryClient } = renderWithAuth(
      [
        {
          path: '/tenants/:tenantId/connections',
          element: <ConnectionsPage />,
        },
      ],
      { client, initialEntries: [path] },
    );
    queryClient.setDefaultOptions({
      queries: {
        retry: false,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
      },
    });

    const drawer = await openConnectionDetails();
    expect(await within(drawer).findByText('Invited')).toBeVisible();
    expect(requested).toHaveBeenCalledTimes(1);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(drawer).not.toBeInTheDocument());

    established = true;
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: connectionKeys.pages(tenantId, {}),
      });
    });
    expect(await screen.findByText('Active')).toBeVisible();
    expect(requested).toHaveBeenCalledTimes(1);

    const reopenedDrawer = await openConnectionDetails();
    expect(await within(reopenedDrawer).findByText('Active')).toBeVisible();
    expect(requested).toHaveBeenCalledTimes(2);
  });

  it('shows unavailable optional details and closes from the footer', async () => {
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections/:connectionId`, () =>
        HttpResponse.json({
          id: mockConnections[0].id,
          state: 'invited',
          protocol: 'didcomm-v1',
        }),
      ),
    );
    await renderPage();
    const drawer = await openConnectionDetails();
    expect(await within(drawer).findByText('Invited')).toBeVisible();
    expect(within(drawer).getAllByText('Not available')).toHaveLength(3);
    await userEvent.click(
      within(drawer).getByText('Close', { selector: 'button' }),
    );
    await waitFor(() => expect(drawer).not.toBeInTheDocument());
  });

  it.each([
    { status: 404, message: 'Connection not found.' },
    {
      status: 403,
      message: 'You need the connections:manage scope to view connections.',
    },
  ])(
    'handles detail responses with status $status',
    async ({ status, message }) => {
      server.use(
        http.get(
          `${API_BASE_PATH}/tenants/:id/connections/:connectionId`,
          () => new HttpResponse(null, { status }),
        ),
      );
      await renderPage();
      const drawer = await openConnectionDetails();
      expect(await within(drawer).findByText(message)).toBeVisible();
      expect(
        within(drawer).queryByRole('button', { name: 'Retry' }),
      ).not.toBeInTheDocument();
      expect(
        within(drawer).queryByText('did:example:alice'),
      ).not.toBeInTheDocument();
    },
  );

  it('retries a failed connection detail request', async () => {
    let attempts = 0;
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections/:connectionId`, () =>
        attempts++ === 0
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json(mockConnections[0]),
      ),
    );
    await renderPage();
    const drawer = await openConnectionDetails();
    expect(
      await within(drawer).findByText('Could not load connection details.'),
    ).toBeVisible();
    await userEvent.click(
      within(drawer).getByRole('button', { name: 'Retry' }),
    );
    expect(await within(drawer).findByText('Alice')).toBeVisible();
    expect(within(drawer).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('closes connection details when the active tenant changes', async () => {
    const client = await renderPage();
    const drawer = await openConnectionDetails();
    expect(await within(drawer).findByText('Alice')).toBeVisible();

    await act(async () => client.switchTenant(MOCK_AUTH_TENANTS[1].id));
    await waitFor(() => expect(drawer).not.toBeInTheDocument());
    expect(screen.queryByText('did:example:alice')).not.toBeInTheDocument();
  });

  it('deletes an active connection after confirmation and refreshes only the originating tenant caches', async () => {
    const deleted = vi.spyOn(apiClient, 'delete');
    const client = createMockAuthClient();
    await client.login();
    const { queryClient } = renderWithAuth(
      [
        {
          path: '/tenants/:tenantId/connections',
          element: <ConnectionsPage />,
        },
      ],
      { client, initialEntries: [path] },
    );
    const id = mockConnections[0].id!;
    const summaryKey = connectionKeys.list(tenantId, {});
    const otherTenantId = MOCK_AUTH_TENANTS[1].id;
    const otherSummaryKey = connectionKeys.list(otherTenantId, {});
    const detailKey = connectionKeys.detail(tenantId, id);
    const otherDetailKey = connectionKeys.detail(otherTenantId, id);
    queryClient.setQueryData(summaryKey, { data: mockConnections });
    queryClient.setQueryData(otherSummaryKey, { data: [] });
    queryClient.setQueryData(detailKey, mockConnections[0]);
    queryClient.setQueryData(otherDetailKey, { their_label: 'Other tenant' });

    const dialog = await openDeleteConnection();
    expect(dialog).toHaveTextContent(
      'Delete connection Alice? This action cannot be undone.',
    );
    expect(deleted).not.toHaveBeenCalled();
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    );

    expect(
      await screen.findByRole('heading', {
        name: 'No DIDComm connections yet',
      }),
    ).toBeVisible();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(deleted).toHaveBeenCalledExactlyOnceWith(
      `/tenants/${tenantId}/connections/${id}`,
    );
    expect(queryClient.getQueryState(summaryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryData(detailKey)).toBeUndefined();
    expect(queryClient.getQueryState(otherSummaryKey)?.isInvalidated).toBe(
      false,
    );
    expect(queryClient.getQueryData(otherDetailKey)).toEqual({
      their_label: 'Other tenant',
    });
  });

  it.each([
    {
      state: 'invited',
      their_did: 'did:example:unlabelled',
      name: 'did:example:unlabelled',
    },
    {
      state: 'abandoned',
      their_did: null,
      name: mockConnections[0].id!,
    },
  ])(
    'allows cancelling deletion of an unlabelled $state connection',
    async ({ state, their_did, name }) => {
      const deleted = vi.spyOn(apiClient, 'delete');
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id/connections`, () =>
          HttpResponse.json({
            data: [
              { ...mockConnections[0], their_label: null, their_did, state },
            ],
            pagination: { has_more: false, next_cursor: null },
          }),
        ),
      );
      await renderPage();
      const dialog = await openDeleteConnection(name);
      expect(dialog).toHaveTextContent(`Delete connection ${name}?`);
      expect(
        within(dialog).getByRole('button', { name: 'Delete' }),
      ).toBeEnabled();
      await userEvent.click(
        within(dialog).getByRole('button', { name: 'Cancel' }),
      );
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(deleted).not.toHaveBeenCalled();
    },
  );

  it('prevents duplicate deletion and dismissal while the request is pending', async () => {
    let releaseDelete: () => void = () => {};
    const deletionReady = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const requested = vi.fn();
    server.use(
      http.delete(
        `${API_BASE_PATH}/tenants/:id/connections/:connectionId`,
        async () => {
          requested();
          await deletionReady;
          return HttpResponse.json(
            {
              error: {
                code: 'CONNECTION_DELETE_FAILED',
                message: 'The connector is unavailable.',
              },
            },
            { status: 503 },
          );
        },
      ),
    );
    await renderPage();
    const dialog = await openDeleteConnection();
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    );
    const pending = await within(dialog).findByRole('button', {
      name: 'Deleting...',
    });
    expect(pending).toBeDisabled();
    expect(
      within(dialog).getByRole('button', { name: 'Cancel' }),
    ).toBeDisabled();
    await userEvent.click(pending);
    await userEvent.keyboard('{Escape}');
    expect(dialog).toBeVisible();
    expect(requested).toHaveBeenCalledTimes(1);

    act(() => releaseDelete());
    expect(
      await within(dialog).findByText('The connector is unavailable.'),
    ).toBeVisible();
    expect(
      within(dialog).getByRole('button', { name: 'Delete' }),
    ).toBeEnabled();
  });

  it('retains the connection on a deletion error and allows retrying', async () => {
    let attempts = 0;
    let deleted = false;
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, () =>
        HttpResponse.json({
          data: deleted ? [] : mockConnections,
          pagination: { has_more: false, next_cursor: null },
        }),
      ),
      http.delete(
        `${API_BASE_PATH}/tenants/:id/connections/:connectionId`,
        () => {
          if (attempts++ === 0) {
            return HttpResponse.json(
              {
                error: {
                  code: 'CONNECTION_DELETE_FAILED',
                  message: 'Connection deletion failed.',
                },
              },
              { status: 409 },
            );
          }
          deleted = true;
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );
    await renderPage();
    const dialog = await openDeleteConnection();
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    );
    expect(
      await within(dialog).findByText('Connection deletion failed.'),
    ).toBeVisible();
    expect(screen.getByText('Alice')).toBeVisible();
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    );
    expect(
      await screen.findByRole('heading', {
        name: 'No DIDComm connections yet',
      }),
    ).toBeVisible();
    expect(attempts).toBe(2);
  });

  it('keeps a pending deletion scoped to its originating tenant after switching', async () => {
    let releaseDelete: () => void = () => {};
    const deletionReady = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const otherTenantId = MOCK_AUTH_TENANTS[1].id;
    const requestedLists = vi.fn();
    const requestedDelete = vi.fn();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connections`, ({ params }) => {
        requestedLists(params.id);
        return HttpResponse.json({
          data: [
            {
              ...mockConnections[0],
              tenant_id: params.id,
              their_label: params.id === tenantId ? 'Alice' : 'Bob',
            },
          ],
          pagination: { has_more: false, next_cursor: null },
        });
      }),
      http.delete(
        `${API_BASE_PATH}/tenants/:id/connections/:connectionId`,
        async ({ params }) => {
          requestedDelete(params.id, params.connectionId);
          await deletionReady;
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    const { queryClient } = renderWithAuth(
      [
        {
          path: '/tenants/:tenantId/connections',
          element: <ConnectionsPage />,
        },
      ],
      { client, initialEntries: [path] },
    );
    const dialog = await openDeleteConnection();
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() =>
      expect(requestedDelete).toHaveBeenCalledExactlyOnceWith(
        tenantId,
        mockConnections[0].id,
      ),
    );
    await act(async () => client.switchTenant(otherTenantId));
    expect(await screen.findByText('Bob')).toBeVisible();
    expect(dialog).not.toBeInTheDocument();
    const otherDialog = await openDeleteConnection('Bob');

    act(() => releaseDelete());
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(otherDialog).toBeVisible();
    expect(otherDialog).toHaveTextContent('Delete connection Bob?');
    expect(
      requestedLists.mock.calls.filter(([id]) => id === otherTenantId),
    ).toHaveLength(1);
    expect(screen.getByText('Bob')).toBeVisible();
  });

  it('creates an invitation using the default, shows its QR and URL, copies it and refreshes the list', async () => {
    const user = userEvent.setup();
    const posted = vi.spyOn(apiClient, 'post');
    const copied = vi.spyOn(navigator.clipboard, 'writeText');
    const client = await renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Create invitation' }),
    );
    const form = await screen.findByRole('dialog', {
      name: 'Create invitation',
    });
    await user.type(
      within(form).getByRole('textbox', { name: /Invitation label/ }),
      '  Demo issuer  ',
    );
    await user.click(
      within(form).getByRole('button', { name: 'Create invitation' }),
    );

    const result = await screen.findByRole('dialog', {
      name: 'Invitation created',
    });
    const urlField = within(result).getByRole('textbox', {
      name: 'Invitation URL',
    });
    const url = (urlField as HTMLInputElement).value;
    expect(url).toContain(`/api/v1/tenants/${tenantId}/short-invitations/`);
    expect(
      within(result).getByText(
        'Short invitation links expire 24 hours after creation.',
      ),
    ).toBeVisible();
    expect(posted).toHaveBeenCalledExactlyOnceWith(
      `/tenants/${tenantId}/connections`,
      { connector_id: 'default', metadata: { label: 'Demo issuer' } },
    );
    expect(
      await within(result).findByRole('img', {
        name: 'DIDComm invitation QR code',
      }),
    ).toHaveAttribute('src', 'data:image/png;base64,cXI=');
    expect(generateQr).toHaveBeenCalledWith(url, {
      width: 256,
      margin: 4,
      errorCorrectionLevel: 'L',
    });
    await user.click(
      within(result).getByRole('button', { name: 'Copy invitation URL' }),
    );
    expect(copied).toHaveBeenCalledWith(url);
    await user.click(within(result).getByText('Close', { selector: 'button' }));
    expect(await screen.findByText('Invited')).toBeVisible();
    expect(
      within(screen.getByRole('row', { name: /Invited/ })).getByRole('button', {
        name: 'Single use',
      }),
    ).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    expect(screen.queryByDisplayValue(url)).not.toBeInTheDocument();
    await act(async () => client.switchTenant(MOCK_AUTH_TENANTS[1].id));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([true, false])(
    'sends multi-use metadata only when selected: %s',
    async (multiUse) => {
      const user = userEvent.setup();
      const posted = vi.spyOn(apiClient, 'post');
      await renderPage();
      await user.click(
        await screen.findByRole('button', { name: 'Create invitation' }),
      );
      const form = await screen.findByRole('dialog', {
        name: 'Create invitation',
      });
      const checkbox = within(form).getByRole('checkbox', {
        name: 'Multi-use invitation',
      });
      expect(checkbox).not.toBeChecked();
      await user.click(checkbox);
      if (!multiUse) await user.click(checkbox);
      await user.type(
        within(form).getByRole('textbox', { name: /Invitation label/ }),
        'Demo issuer',
      );
      await user.click(
        within(form).getByRole('button', { name: 'Create invitation' }),
      );
      await screen.findByRole('dialog', { name: 'Invitation created' });
      expect(posted).toHaveBeenCalledExactlyOnceWith(
        `/tenants/${tenantId}/connections`,
        {
          connector_id: 'default',
          metadata: {
            label: 'Demo issuer',
            ...(multiUse ? { multiUse: true } : {}),
          },
        },
      );
    },
  );

  it('allows selecting an active connector and excludes inactive connectors', async () => {
    const user = userEvent.setup();
    const posted = vi.spyOn(apiClient, 'post');
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json([
          {
            ...mockConnectors[0],
            name: 'Primary connector',
            endpoint_url: 'https://primary.example.test/api',
          },
          {
            ...mockConnectors[0],
            id: 'other',
            name: 'Inactive connector',
            active: false,
          },
        ]),
      ),
    );
    await renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Create invitation' }),
    );
    const form = await screen.findByRole('dialog', {
      name: 'Create invitation',
    });
    const connectorSelect = await within(form).findByRole('button', {
      name: /Connector/,
    });
    expect(connectorSelect).toHaveTextContent('Tenant default');
    await user.click(connectorSelect);
    expect(
      screen.queryByRole('option', { name: /Inactive connector/ }),
    ).not.toBeInTheDocument();
    const primaryOption = await screen.findByRole('option', {
      name: 'Primary connector — Traction',
    });
    expect(primaryOption).toHaveTextContent('https://primary.example.test/api');
    expect(within(primaryOption).getByText('Primary connector')).toHaveClass(
      'font-bold',
      'capitalize',
    );
    await user.click(primaryOption);
    expect(connectorSelect).toHaveTextContent('Primary connector — Traction');
    await user.click(connectorSelect);
    await user.click(
      await screen.findByRole('option', { name: 'Tenant default' }),
    );
    expect(connectorSelect).toHaveTextContent('Tenant default');
    await user.click(connectorSelect);
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(connectorSelect).toHaveTextContent('Primary connector — Traction');
    await user.click(connectorSelect);
    await screen.findByRole('listbox');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(form).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'DIDComm connections' }),
    ).not.toBeInTheDocument();
    await user.click(
      within(form).getByRole('button', { name: 'Create invitation' }),
    );
    await screen.findByRole('dialog', { name: 'Invitation created' });
    expect(posted).toHaveBeenCalledWith(`/tenants/${tenantId}/connections`, {
      connector_id: mockConnectors[0].id,
    });
  });

  it('uses the default without requesting connector details for non-admin connection managers', async () => {
    const user = userEvent.setup();
    const requested = vi.fn();
    const posted = vi.spyOn(apiClient, 'post');
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () => {
        requested();
        return new HttpResponse(null, { status: 403 });
      }),
    );
    const client = createMockAuthClient();
    await client.login();
    const state = client.getState();
    client.getState = () => ({
      ...state,
      user: state.user && {
        ...state.user,
        roles: ['admin'],
        scopes: ['connections:manage'],
      },
    });
    renderWithAuth(
      [
        {
          path: '/tenants/:tenantId/connections',
          element: <ConnectionsPage />,
        },
      ],
      { client, initialEntries: [path] },
    );
    await user.click(
      await screen.findByRole('button', { name: 'Create invitation' }),
    );
    const form = await screen.findByRole('dialog', {
      name: 'Create invitation',
    });
    await user.click(
      within(form).getByRole('button', { name: 'Create invitation' }),
    );
    await screen.findByRole('dialog', { name: 'Invitation created' });
    expect(requested).not.toHaveBeenCalled();
    expect(posted).toHaveBeenCalledWith(`/tenants/${tenantId}/connections`, {
      connector_id: 'default',
    });
  });

  it.each([
    {
      state: 'failed',
      result: {
        code: 'CONNECTION_CREATE_FAILED',
        message: 'Wallet unavailable',
      },
      message: 'Wallet unavailable',
    },
    {
      state: 'completed',
      result: {},
      message: 'The API did not return a completed invitation with a URL.',
    },
  ])(
    'does not show a QR for an unsuccessful Operation: $state',
    async ({ state, result, message }) => {
      const user = userEvent.setup();
      server.use(
        http.post(`${API_BASE_PATH}/tenants/:id/connections`, () =>
          HttpResponse.json({ state, result }),
        ),
      );
      await renderPage();
      await user.click(
        await screen.findByRole('button', { name: 'Create invitation' }),
      );
      const form = await screen.findByRole('dialog', {
        name: 'Create invitation',
      });
      const submit = within(form).getByRole('button', {
        name: 'Create invitation',
      });
      await waitFor(() => expect(submit).toBeEnabled());
      await user.click(submit);
      expect(await within(form).findByRole('alert')).toHaveTextContent(message);
      expect(generateQr).not.toHaveBeenCalled();
      expect(
        within(form).queryByRole('textbox', { name: 'Invitation URL' }),
      ).not.toBeInTheDocument();
    },
  );

  it('keeps the URL available if QR generation fails and reports clipboard failures', async () => {
    const user = userEvent.setup();
    generateQr.mockRejectedValue(new Error('QR capacity exceeded'));
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(
      new Error('Clipboard unavailable'),
    );
    const danger = vi.spyOn(notify, 'danger');
    await renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Create invitation' }),
    );
    const form = await screen.findByRole('dialog', {
      name: 'Create invitation',
    });
    const submit = within(form).getByRole('button', {
      name: 'Create invitation',
    });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    const result = await screen.findByRole('dialog', {
      name: 'Invitation created',
    });
    expect(await within(result).findByRole('alert')).toHaveTextContent(
      'Could not generate the QR code.',
    );
    expect(
      within(result).getByRole('textbox', { name: 'Invitation URL' }),
    ).toBeVisible();
    await user.click(
      within(result).getByRole('button', { name: 'Copy invitation URL' }),
    );
    await waitFor(() =>
      expect(danger).toHaveBeenCalledWith(
        'Could not copy the invitation URL. Select and copy it manually.',
      ),
    );
  });

  it('blocks creation without an active connector and supports retrying a connector-list error', async () => {
    const user = userEvent.setup();
    let failed = true;
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        failed
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json([]),
      ),
    );
    await renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Create invitation' }),
    );
    const form = await screen.findByRole('dialog', {
      name: 'Create invitation',
    });
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Could not load connectors.',
    );
    expect(
      within(form).getByRole('button', { name: 'Create invitation' }),
    ).toBeDisabled();
    failed = false;
    await user.click(within(form).getByRole('button', { name: 'Retry' }));
    expect(
      await within(form).findByText(
        'An active connector is required to create an invitation.',
      ),
    ).toBeVisible();
    expect(
      within(form).getByRole('button', { name: 'Create invitation' }),
    ).toBeDisabled();
  });

  it('shows connector selection errors and allows retrying with an explicit connector', async () => {
    const user = userEvent.setup();
    server.use(
      http.post(
        `${API_BASE_PATH}/tenants/:id/connections`,
        () =>
          HttpResponse.json(
            {
              error: {
                code: 'CONNECTOR_SELECTION_AMBIGUOUS',
                message: 'Select a connector.',
              },
            },
            { status: 409 },
          ),
        { once: true },
      ),
    );
    await renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Create invitation' }),
    );
    const form = await screen.findByRole('dialog', {
      name: 'Create invitation',
    });
    const submit = within(form).getByRole('button', {
      name: 'Create invitation',
    });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Select a connector.',
    );
    await user.click(within(form).getByRole('button', { name: /Connector/ }));
    await user.click(
      await screen.findByRole('option', {
        name: 'Unnamed — Traction',
      }),
    );
    await user.click(submit);
    expect(
      await screen.findByRole('dialog', { name: 'Invitation created' }),
    ).toBeVisible();
  });
});
