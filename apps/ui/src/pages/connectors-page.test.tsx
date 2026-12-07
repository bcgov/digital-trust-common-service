import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { API_BASE_PATH } from '@/lib/api/constants';
import { connectorKeys } from '@/lib/api/queries/connectors';
import type { Connector } from '@/lib/api/resources/connectors';
import { createMockAuthClient } from '@/lib/auth/mock-auth';
import { mockTenants } from '@/mocks/handlers';
import { server } from '@/mocks/server';
import { renderWithAuth } from '@/test/render-with-auth';

import { ConnectorsPage } from './connectors-page';

describe('ConnectorsPage', () => {
  it.each(['array', 'envelope'])(
    'fetches connectors from a %s response for the active tenant',
    async (shape) => {
      const tenantId = mockTenants[0]?.id ?? '';
      const connectors = [
        {
          id: 'connector-id',
          name: 'primary issuer',
          connector_type: 'traction',
          endpoint_url: 'https://traction.example.test/api',
          active: true,
        },
        {
          id: 'inactive-connector-id',
          name: null,
          connector_type: 'credo',
          endpoint_url: 'https://credo.example.test/api',
          active: false,
        },
        {
          id: 'legacy-connector-id',
          connector_type: 'traction',
          endpoint_url: 'https://legacy.example.test/api',
          active: true,
        },
      ] satisfies Connector[];
      const requestedTenant = vi.fn();
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id/connectors`, ({ params }) => {
          requestedTenant(params.id);
          return HttpResponse.json(
            shape === 'array' ? connectors : { data: connectors },
          );
        }),
      );
      const client = createMockAuthClient();
      await client.login();
      const { queryClient } = renderWithAuth(
        [{ path: '/connectors', element: <ConnectorsPage /> }],
        { client, initialEntries: ['/connectors'] },
      );

      await waitFor(() => {
        expect(
          queryClient.getQueryData(connectorKeys.list(tenantId)),
        ).toMatchObject({ data: connectors });
      });
      expect(requestedTenant).toHaveBeenCalledWith(tenantId);
      expect(requestedTenant).toHaveBeenCalledTimes(1);
      const table = screen.getByRole('table', { name: 'Connectors' });
      const headers = within(table).getAllByRole('columnheader');
      expect(headers).toHaveLength(5);
      expect(headers[0]).toHaveTextContent('Name');
      expect(headers[0]).toHaveClass('w-40');
      expect(
        within(table).getByRole('columnheader', { name: 'Type' }),
      ).toHaveClass('w-32');
      for (const connector of connectors) {
        const row = within(table)
          .getByText(connector.endpoint_url)
          .closest('tr');
        expect(row).not.toBeNull();
        if (!row) throw new Error('Connector row not found');
        const nameCell = within(row).getAllByRole('cell')[0];
        expect(nameCell).toHaveTextContent(
          ('name' in connector ? connector.name : undefined) ?? 'Unnamed',
        );
        expect(nameCell).toHaveClass('font-bold');
        expect(
          within(nameCell).getByText(
            ('name' in connector ? connector.name : undefined) ?? 'Unnamed',
          ),
        ).toHaveClass('capitalize');
        expect(
          within(row).getByText(connector.connector_type),
        ).toBeInTheDocument();
        expect(
          within(row).getByText(connector.endpoint_url),
        ).toBeInTheDocument();
        const status = within(row).getByText(
          connector.active ? 'Connected' : 'Inactive',
        );
        expect(status).toBeInTheDocument();
        expect(status.parentElement).toHaveClass(
          connector.active ? 'green' : 'grey',
        );
      }
      await userEvent.click(
        within(table).getByRole('button', {
          name: 'Actions for traction connector at https://traction.example.test/api',
        }),
      );
      expect(
        screen.getByRole('menuitem', { name: 'View details' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('menuitem', { name: 'Edit' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('menuitem', { name: 'Delete' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'No connectors yet' }),
      ).not.toBeInTheDocument();
    },
  );

  it.each(['array', 'envelope'])(
    'shows the empty state for an empty %s response',
    async (shape) => {
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
          HttpResponse.json(shape === 'array' ? [] : { data: [] }),
        ),
      );
      const client = createMockAuthClient();
      await client.login();
      renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
        client,
        initialEntries: ['/connectors'],
      });

      expect(
        screen.queryByRole('heading', { name: 'No connectors yet' }),
      ).not.toBeInTheDocument();
      expect(
        await screen.findByRole('heading', { name: 'No connectors yet' }),
      ).toBeInTheDocument();
    },
  );

  it('shows a friendly forbidden state and skips connector queries without scope', async () => {
    const client = createMockAuthClient();
    await client.login();
    const adminTenantId = mockTenants[1]?.id;
    if (!adminTenantId) throw new Error('Expected mock admin tenant');
    await client.switchTenant(adminTenantId);
    const requestedConnectors = vi.fn();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () => {
        requestedConnectors();
        return HttpResponse.json([]);
      }),
    );
    renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
      client,
      initialEntries: ['/connectors'],
    });

    expect(
      screen.getByText(/need the tenants:admin scope/i),
    ).toBeInTheDocument();
    expect(requestedConnectors).not.toHaveBeenCalled();
  });

  it('shows a friendly forbidden state when a stale token receives 403', async () => {
    const client = createMockAuthClient();
    await client.login();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id`, () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: 'Missing scope' } },
          { status: 403 },
        ),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: 'Missing scope' } },
          { status: 403 },
        ),
      ),
    );
    renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
      client,
      initialEntries: ['/connectors'],
    });

    expect(
      await screen.findByText(/need the tenants:admin scope/i),
    ).toBeInTheDocument();
  });

  it.each([404, 500])(
    'shows a tenant-detail error for HTTP %s and restores the default badge on retry',
    async (status) => {
      const defaultConnectorId = 'connector-id';
      let requestCount = 0;
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) => {
          requestCount += 1;
          if (requestCount === 1) {
            return HttpResponse.json({ message: 'Request failed' }, { status });
          }
          const tenant = mockTenants.find((item) => item.id === params.id);
          return HttpResponse.json({
            ...tenant,
            config: { default_connector: defaultConnectorId },
          });
        }),
        http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
          HttpResponse.json([
            {
              id: defaultConnectorId,
              connector_type: 'traction',
              endpoint_url: 'https://traction.example.test/api',
              active: true,
            },
          ]),
        ),
      );
      const client = createMockAuthClient();
      await client.login();
      const { queryClient } = renderWithAuth(
        [{ path: '/connectors', element: <ConnectorsPage /> }],
        { client, initialEntries: ['/connectors'] },
      );

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Could not load tenant details.',
      );
      await waitFor(() => {
        expect(
          queryClient.getQueryState(
            connectorKeys.list(mockTenants[0]?.id ?? ''),
          )?.status,
        ).toBe('success');
      });
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'No connectors yet' }),
      ).not.toBeInTheDocument();

      await userEvent.click(
        screen.getByRole('button', { name: 'Retry tenant details' }),
      );

      const table = await screen.findByRole('table', { name: 'Connectors' });
      expect(within(table).getByText('Default')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(requestCount).toBe(2);
    },
  );

  it.each(['Primary issuer', null])(
    'shows the Default badge beneath the configured connector name %p only',
    async (name) => {
      const defaultConnectorId = 'connector-id';
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) => {
          const tenant = mockTenants.find((item) => item.id === params.id);
          return HttpResponse.json({
            ...tenant,
            config: { default_connector: defaultConnectorId },
          });
        }),
        http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
          HttpResponse.json([
            {
              id: defaultConnectorId,
              name,
              connector_type: 'traction',
              endpoint_url: 'https://traction.example.test/api',
              active: true,
            },
            {
              id: 'other-connector-id',
              connector_type: 'credo',
              endpoint_url: 'https://credo.example.test/api',
              active: true,
            },
          ]),
        ),
      );
      const client = createMockAuthClient();
      await client.login();
      renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
        client,
        initialEntries: ['/connectors'],
      });

      const table = await screen.findByRole('table', { name: 'Connectors' });
      const defaultRow = within(table).getByRole('row', { name: /traction/ });
      const otherRow = within(table).getByRole('row', { name: /credo/ });
      const nameCell = within(defaultRow).getAllByRole('cell')[0];
      expect(within(nameCell).getByText(name ?? 'Unnamed')).toBeInTheDocument();
      expect(within(nameCell).getByText('Default').parentElement).toHaveClass(
        'blue',
      );
      expect(within(defaultRow).getAllByRole('cell')[1]).not.toHaveTextContent(
        'Default',
      );
      expect(within(otherRow).queryByText('Default')).not.toBeInTheDocument();
    },
  );

  it('shows loading feedback while the connector list request is pending', async () => {
    let finishRequest = () => {};
    const responseReady = new Promise<void>((resolve) => {
      finishRequest = resolve;
    });
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, async () => {
        await responseReady;
        return HttpResponse.json([]);
      }),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
      client,
      initialEntries: ['/connectors'],
    });

    expect(await screen.findByText('Loading connectors...')).toHaveAttribute(
      'role',
      'status',
    );
    finishRequest();
    expect(
      await screen.findByRole('heading', { name: 'No connectors yet' }),
    ).toBeInTheDocument();
  });

  it('shows a list error and retries the failed request', async () => {
    let requestCount = 0;
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () => {
        requestCount += 1;
        return requestCount === 1
          ? HttpResponse.json({ message: 'Request failed' }, { status: 500 })
          : HttpResponse.json([
              {
                id: 'connector-id',
                connector_type: 'traction',
                endpoint_url: 'https://traction.example.test/api',
                active: true,
              },
            ]);
      }),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
      client,
      initialEntries: ['/connectors'],
    });

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(
      await screen.findByRole('table', { name: 'Connectors' }),
    ).toBeInTheDocument();
    expect(requestCount).toBe(2);
  });

  it.each(['Primary issuer', null])(
    'identifies a connector with name %p before deletion and refreshes the list',
    async (name) => {
      const tenantId = mockTenants[0]?.id ?? '';
      const connector = {
        id: 'connector-id',
        name,
        connector_type: 'traction',
        endpoint_url: 'https://traction.example.test/api',
        active: true,
      };
      let isDeleted = false;
      const requestedDelete = vi.fn();
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
          HttpResponse.json(isDeleted ? [] : [connector]),
        ),
        http.delete(
          `${API_BASE_PATH}/tenants/:tenantId/connectors/:connectorId`,
          ({ params }) => {
            requestedDelete(params.tenantId, params.connectorId);
            isDeleted = true;
            return new HttpResponse(null, { status: 204 });
          },
        ),
      );
      const client = createMockAuthClient();
      await client.login();
      const { queryClient } = renderWithAuth(
        [{ path: '/connectors', element: <ConnectorsPage /> }],
        { client, initialEntries: ['/connectors'] },
      );

      const table = await screen.findByRole('table', { name: 'Connectors' });
      await userEvent.click(
        within(table).getByRole('button', {
          name: 'Actions for traction connector at https://traction.example.test/api',
        }),
      );
      await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
      expect(
        screen.getByRole('alertdialog', { name: 'Delete connector?' }),
      ).toHaveTextContent(
        `Delete ${name ?? 'Unnamed'}, the traction connector at https://traction.example.test/api?`,
      );
      expect(
        within(screen.getByRole('alertdialog')).getByText(name ?? 'Unnamed'),
      ).toHaveClass('capitalize');

      await userEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Delete',
        }),
      );

      await waitFor(() => {
        expect(requestedDelete).toHaveBeenCalledWith(tenantId, connector.id);
        expect(
          queryClient.getQueryData(connectorKeys.list(tenantId)),
        ).toMatchObject({ data: [] });
      });
      expect(
        screen.getByRole('heading', { name: 'No connectors yet' }),
      ).toBeInTheDocument();
    },
  );

  it.each([true, false])(
    'opens connector details with matching status when active=%s',
    async (active) => {
      const tenantId = mockTenants[0]?.id ?? '';
      const connector = {
        id: 'connector-id',
        name: active ? 'Primary issuer' : null,
        connector_type: 'traction',
        endpoint_url: 'https://traction.example.test/api',
        active,
      };
      const requestedDetails = vi.fn();
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
          HttpResponse.json([connector]),
        ),
        http.get(
          `${API_BASE_PATH}/tenants/:tenantId/connectors/:connectorId`,
          ({ params }) => {
            requestedDetails(params.tenantId, params.connectorId);
            return HttpResponse.json({
              ...connector,
              created_at: '2026-10-01T12:00:00.000Z',
              updated_at: '2026-10-02T12:00:00.000Z',
            });
          },
        ),
      );
      const client = createMockAuthClient();
      await client.login();
      renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
        client,
        initialEntries: ['/connectors'],
      });

      const table = await screen.findByRole('table', { name: 'Connectors' });
      await userEvent.click(
        within(table).getByRole('button', {
          name: 'Actions for traction connector at https://traction.example.test/api',
        }),
      );
      await userEvent.click(
        screen.getByRole('menuitem', { name: 'View details' }),
      );

      expect(
        (
          await screen.findByRole('dialog', { name: 'Connector details' })
        ).closest('.drawer-panel'),
      ).toBeInTheDocument();
      expect(
        await screen.findByText(
          new Date('2026-10-01T12:00:00.000Z').toLocaleString('en'),
        ),
      ).toBeInTheDocument();
      expect(requestedDetails).toHaveBeenCalledWith(tenantId, connector.id);
      const statusText = active ? 'Connected' : 'Inactive';
      const tableStatus = within(table).getByText(statusText);
      const drawerStatus = within(
        screen.getByRole('dialog', { name: 'Connector details' }),
      ).getByText(statusText);
      expect(drawerStatus.parentElement).toHaveClass('static-tag');
      expect(drawerStatus.parentElement?.className).toBe(
        tableStatus.parentElement?.className,
      );
      expect(
        within(
          screen.getByRole('dialog', { name: 'Connector details' }),
        ).getByText(connector.endpoint_url),
      ).toBeInTheDocument();
      expect(
        within(
          screen.getByRole('dialog', { name: 'Connector details' }),
        ).getByText(connector.name ?? 'Unnamed'),
      ).toHaveClass('capitalize');
      expect(screen.queryByLabelText(/api key/i)).not.toBeInTheDocument();
    },
  );

  it('saves connector edits, tests the saved connector, then closes', async () => {
    const tenantId = mockTenants[0]?.id ?? '';
    let connector = {
      id: 'connector-id',
      name: 'Primary issuer',
      connector_type: 'traction',
      endpoint_url: 'https://traction.example.test/api',
      active: true,
    };
    const requests: string[] = [];
    const updateBody = vi.fn();
    const testConnector = vi.fn();
    let finishTest = () => {};
    const testResponse = new Promise<void>((resolve) => {
      finishTest = resolve;
    });
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json([connector]),
      ),
      http.patch(
        `${API_BASE_PATH}/tenants/:tenantId/connectors/:connectorId`,
        async ({ request, params }) => {
          requests.push('update');
          const body = (await request.json()) as {
            endpoint_url: string;
            name: string;
          };
          updateBody(params.tenantId, params.connectorId, body);
          connector = {
            ...connector,
            name: body.name,
            endpoint_url: body.endpoint_url,
          };
          return HttpResponse.json(connector);
        },
      ),
      http.post(
        `${API_BASE_PATH}/tenants/:tenantId/connectors/:connectorId/test`,
        async ({ params }) => {
          requests.push('test');
          testConnector(params.tenantId, params.connectorId);
          await testResponse;
          return HttpResponse.json({ status: 'healthy', latency_ms: 12 });
        },
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    const { queryClient } = renderWithAuth(
      [{ path: '/connectors', element: <ConnectorsPage /> }],
      { client, initialEntries: ['/connectors'] },
    );

    const table = await screen.findByRole('table', { name: 'Connectors' });
    await userEvent.click(
      within(table).getByRole('button', {
        name: 'Actions for traction connector at https://traction.example.test/api',
      }),
    );
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(
      screen
        .getByRole('dialog', { name: 'Edit connector' })
        .closest('.drawer-panel'),
    ).toBeInTheDocument();
    const endpointInput = screen.getByRole('textbox', {
      name: /^Endpoint URL/,
    });
    const nameInput = screen.getByRole('textbox', { name: 'Name (optional)' });
    expect(nameInput).toHaveValue('Primary issuer');
    expect(
      nameInput.closest('.bcds-react-aria-TextField')?.parentElement,
    ).toHaveClass('[&_input]:capitalize');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Updated issuer');
    await userEvent.clear(endpointInput);
    await userEvent.type(endpointInput, 'https://traction.example.test/v2');
    await userEvent.type(
      screen.getByLabelText('Traction tenant ID (optional)'),
      'traction-tenant-test-id',
    );
    await userEvent.type(
      screen.getByLabelText('New webhook secret (optional)'),
      'test-only-webhook-placeholder',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(testConnector).toHaveBeenCalledWith(tenantId, connector.id),
    );
    expect(requests).toEqual(['update', 'test']);
    expect(updateBody).toHaveBeenCalledWith(tenantId, connector.id, {
      name: 'Updated issuer',
      endpoint_url: 'https://traction.example.test/v2',
      credentials: {
        traction_tenant_id: 'traction-tenant-test-id',
        webhook_secret: 'test-only-webhook-placeholder',
      },
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Testing connection...',
    );
    expect(screen.getByRole('button', { name: 'Testing...' })).toBeDisabled();
    expect(endpointInput).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(
      screen.getByRole('dialog', { name: 'Edit connector' }),
    ).toBeInTheDocument();

    finishTest();
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Edit connector' }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        queryClient.getQueryData(connectorKeys.list(tenantId)),
      ).toMatchObject({
        data: [
          {
            name: 'Updated issuer',
            endpoint_url: 'https://traction.example.test/v2',
          },
        ],
      }),
    );
  });

  it.each([
    {
      current: 'Primary issuer',
      next: 'Updated issuer',
      expected: 'Updated issuer',
    },
    { current: 'Primary issuer', next: '', expected: null },
    { current: null, next: 'New issuer', expected: 'New issuer' },
  ])(
    'saves a name-only update from $current to $expected without testing connectivity',
    async ({ current, next, expected }) => {
      const tenantId = mockTenants[0]?.id ?? '';
      let connector = {
        id: 'connector-id',
        name: current,
        connector_type: 'traction',
        endpoint_url: 'https://traction.example.test/api',
        active: true,
      };
      const updateBody = vi.fn();
      const testConnector = vi.fn();
      server.use(
        http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
          HttpResponse.json([connector]),
        ),
        http.patch(
          `${API_BASE_PATH}/tenants/:tenantId/connectors/:connectorId`,
          async ({ request, params }) => {
            const body = (await request.json()) as { name: string | null };
            updateBody(params.tenantId, params.connectorId, body);
            connector = { ...connector, name: body.name };
            return HttpResponse.json(connector);
          },
        ),
        http.post(
          `${API_BASE_PATH}/tenants/:tenantId/connectors/:connectorId/test`,
          () => {
            testConnector();
            return HttpResponse.json({ status: 'healthy', latency_ms: 12 });
          },
        ),
      );
      const client = createMockAuthClient();
      await client.login();
      renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
        client,
        initialEntries: ['/connectors'],
      });

      const table = await screen.findByRole('table', { name: 'Connectors' });
      await userEvent.click(
        within(table).getByRole('button', {
          name: 'Actions for traction connector at https://traction.example.test/api',
        }),
      );
      await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
      const input = screen.getByRole('textbox', { name: 'Name (optional)' });
      expect(input).toHaveValue(current ?? '');
      expect(
        screen.getByRole('button', { name: 'Save changes' }),
      ).toBeDisabled();
      await userEvent.clear(input);
      if (next) await userEvent.type(input, next);
      await userEvent.click(
        screen.getByRole('button', { name: 'Save changes' }),
      );

      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: 'Edit connector' }),
        ).not.toBeInTheDocument(),
      );
      expect(updateBody).toHaveBeenCalledExactlyOnceWith(
        tenantId,
        connector.id,
        {
          name: expected,
        },
      );
      expect(testConnector).not.toHaveBeenCalled();
      expect(
        await within(table).findByText(expected ?? 'Unnamed'),
      ).toBeInTheDocument();
    },
  );

  it('rejects names longer than 255 characters before saving', async () => {
    const requestedUpdate = vi.fn();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json([
          {
            id: 'connector-id',
            connector_type: 'traction',
            endpoint_url: 'https://traction.example.test/api',
            active: true,
          },
        ]),
      ),
      http.patch(
        `${API_BASE_PATH}/tenants/:tenantId/connectors/:connectorId`,
        () => {
          requestedUpdate();
          return HttpResponse.json({});
        },
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
      client,
      initialEntries: ['/connectors'],
    });
    const table = await screen.findByRole('table', { name: 'Connectors' });
    await userEvent.click(
      within(table).getByRole('button', {
        name: 'Actions for traction connector at https://traction.example.test/api',
      }),
    );
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name (optional)' }), {
      target: { value: 'a'.repeat(256) },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(
      await screen.findByText('Name must be at most 255 characters.'),
    ).toBeInTheDocument();
    expect(requestedUpdate).not.toHaveBeenCalled();
  });

  it('still retries an unverified connection after a name-only edit', async () => {
    let connector = {
      id: 'connector-id',
      name: 'Primary issuer',
      connector_type: 'traction',
      endpoint_url: 'https://traction.example.test/api',
      active: true,
    };
    const updateBodies: object[] = [];
    let testCalls = 0;
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json([connector]),
      ),
      http.patch(
        `${API_BASE_PATH}/tenants/:tenantId/connectors/:connectorId`,
        async ({ request }) => {
          const body = (await request.json()) as Partial<typeof connector>;
          updateBodies.push(body);
          connector = { ...connector, ...body };
          return HttpResponse.json(connector);
        },
      ),
      http.post(
        `${API_BASE_PATH}/tenants/:tenantId/connectors/:connectorId/test`,
        () => {
          testCalls += 1;
          return HttpResponse.json(
            testCalls === 1
              ? { status: 'unhealthy', message: 'Unavailable' }
              : { status: 'healthy', latency_ms: 12 },
          );
        },
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth([{ path: '/connectors', element: <ConnectorsPage /> }], {
      client,
      initialEntries: ['/connectors'],
    });

    const table = await screen.findByRole('table', { name: 'Connectors' });
    await userEvent.click(
      within(table).getByRole('button', {
        name: 'Actions for traction connector at https://traction.example.test/api',
      }),
    );
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    const endpoint = screen.getByRole('textbox', { name: /^Endpoint URL/ });
    await userEvent.clear(endpoint);
    await userEvent.type(endpoint, 'https://traction.example.test/v2');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Changes were saved, but the connector test failed: Unavailable',
    );

    const name = screen.getByRole('textbox', { name: 'Name (optional)' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Renamed issuer');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Edit connector' }),
      ).not.toBeInTheDocument(),
    );
    expect(updateBodies).toEqual([
      { endpoint_url: 'https://traction.example.test/v2' },
      { name: 'Renamed issuer' },
    ]);
    expect(testCalls).toBe(2);
  });
});
