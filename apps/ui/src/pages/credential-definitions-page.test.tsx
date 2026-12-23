import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { API_BASE_PATH } from '@/lib/api/constants';
import type { CredentialDefinition } from '@/lib/api/resources/credential-definitions';
import { notify } from '@/components/common/sonner';
import { createMockAuthClient, MOCK_AUTH_TENANTS } from '@/lib/auth/mock-auth';
import { server } from '@/mocks/server';
import { renderWithAuth } from '@/test/render-with-auth';

import { CreateCredentialDefinitionPage } from './create-credential-definition-page';
import { CredentialDefinitionsPage } from './credential-definitions-page';

const tenantId = MOCK_AUTH_TENANTS[0]?.id ?? '';
const connector = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  connector_type: 'traction',
  endpoint_url: 'https://traction.example.test/api',
  active: true,
};
const anonCredsOptions = {
  format: 'anoncreds' as const,
  tag: 'default',
  status: { revocation: { enabled: true } },
};

describe('CredentialDefinitionsPage', () => {
  it('shows connector names instead of types in the table', async () => {
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/credential-definitions`, () =>
        HttpResponse.json([
          {
            id: 'named',
            name: 'Named definition',
            connector_id: connector.id,
            connector_type: 'traction',
          },
          {
            id: 'unnamed',
            name: 'Unnamed definition',
            connector_id: 'unnamed-connector',
            connector_type: 'traction',
          },
          {
            id: 'missing',
            name: 'Missing definition',
            connector_id: 'missing-connector',
            connector_type: 'traction',
          },
        ]),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({
          data: [
            { ...connector, name: 'primary issuer' },
            { ...connector, id: 'unnamed-connector', name: null },
          ],
        }),
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions`,
          element: <CredentialDefinitionsPage />,
        },
      ],
      {
        client,
        initialEntries: [`/tenants/${tenantId}/credential-definitions`],
      },
    );

    const namedRow = (await screen.findByText('Named definition')).closest(
      'tr',
    );
    expect(namedRow).not.toBeNull();
    const connectorName = await within(namedRow!).findByText('primary issuer');
    expect(connectorName).toHaveClass('capitalize');
    expect(within(namedRow!).getByText(connector.endpoint_url)).toBeVisible();
    expect(within(namedRow!).queryByText('traction')).not.toBeInTheDocument();

    const unnamedRow = screen.getByText('Unnamed definition').closest('tr');
    expect(unnamedRow).not.toBeNull();
    expect(within(unnamedRow!).getByText('Unnamed')).toBeVisible();
    const missingRow = screen.getByText('Missing definition').closest('tr');
    expect(missingRow).not.toBeNull();
    expect(
      within(missingRow!).getByText('Unknown', { selector: 'div' }),
    ).toBeVisible();
  });

  it('shows access denied and skips draft queries without the admin scope', async () => {
    const client = createMockAuthClient();
    await client.login();
    const adminTenantId = MOCK_AUTH_TENANTS[1]?.id;
    if (!adminTenantId) throw new Error('Expected mock admin tenant');
    await client.switchTenant(adminTenantId);

    const requestedDraft = vi.fn();
    server.use(
      http.get(
        `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
        () => {
          requestedDraft();
          return HttpResponse.json({});
        },
      ),
    );

    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [
          `/tenants/${tenantId}/credential-definitions/create-or-edit?id=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`,
        ],
      },
    );

    expect(
      screen.getByText(/need the tenants:admin scope/i),
    ).toBeInTheDocument();
    expect(requestedDraft).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/^Credential name/)).not.toBeInTheDocument();
  });

  it.each(['sd-jwt', 'mdl', 'w3c-vc'] as const)(
    'does not open or save a %s draft in the Anoncreds wizard',
    async (format) => {
      const errorToast = vi.spyOn(notify, 'danger');
      const mutationRequest = vi.fn();
      const definitionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      server.use(
        http.get(
          `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
          () =>
            HttpResponse.json({
              id: definitionId,
              tenant_id: tenantId,
              name: 'Unsupported draft',
              format,
              status: 'draft',
              version: '1.0',
              connector_type: 'traction',
              connector_id: connector.id,
              options: { format } as CredentialDefinition['options'],
              external_id: 'unsupported-draft',
              issuer: { id: null },
              schema: { id: null },
              cred_def: { id: null },
              schema_definition: { properties: { name: { type: 'string' } } },
            } satisfies CredentialDefinition),
        ),
        http.post(`${API_BASE_PATH}/tenants/:id/credential-definitions`, () => {
          mutationRequest();
          return new HttpResponse(null, { status: 400 });
        }),
        http.patch(
          `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
          () => {
            mutationRequest();
            return new HttpResponse(null, { status: 400 });
          },
        ),
      );
      const client = createMockAuthClient();
      await client.login();
      const { router } = renderWithAuth(
        [
          {
            path: `/tenants/${tenantId}/credential-definitions`,
            element: <CredentialDefinitionsPage />,
          },
          {
            path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
            element: <CreateCredentialDefinitionPage />,
          },
        ],
        {
          client,
          initialEntries: [
            `/tenants/${tenantId}/credential-definitions/create-or-edit?id=${definitionId}`,
          ],
        },
      );

      try {
        await waitFor(() => {
          expect(errorToast).toHaveBeenCalledWith(
            'This wizard currently supports only Anoncreds credential configurations.',
          );
          expect(router.state.location.pathname).toBe(
            `/tenants/${tenantId}/credential-definitions`,
          );
        });
        expect(
          screen.queryByLabelText(/^Credential name/),
        ).not.toBeInTheDocument();
        expect(mutationRequest).not.toHaveBeenCalled();
      } finally {
        errorToast.mockRestore();
      }
    },
  );

  it('opens draft details from row actions without navigating to edit', async () => {
    const user = userEvent.setup();
    const client = createMockAuthClient();
    await client.login();
    const { router } = renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions`,
          element: <CredentialDefinitionsPage />,
        },
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [`/tenants/${tenantId}/credential-definitions`],
      },
    );
    const row = await screen.findByRole('row', {
      name: 'Edit draft credential definition Visitor pass',
    });
    await user.click(
      within(row).getByRole('button', {
        name: 'Actions for Visitor pass (1.0)',
      }),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: 'View details' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Credential definition details',
    });
    expect(await within(dialog).findByText('visitor_name')).toBeVisible();
    expect(router.state.location.pathname).toBe(
      `/tenants/${tenantId}/credential-definitions`,
    );
    await user.click(within(dialog).getByText('Close', { selector: 'button' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it('edits, publishes and deletes a draft using only the shared mock handlers', async () => {
    const user = userEvent.setup();
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions`,
          element: <CredentialDefinitionsPage />,
        },
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [`/tenants/${tenantId}/credential-definitions`],
      },
    );

    const draftRow = await screen.findByRole('row', {
      name: 'Edit draft credential definition Visitor pass',
    });
    await user.click(draftRow);
    const nameInput = await screen.findByLabelText(/^Credential name/);
    expect(nameInput).toHaveValue('Visitor pass');
    expect(screen.getByLabelText('Attribute 1 name')).toHaveValue(
      'visitor_name',
    );
    await user.clear(nameInput);
    await user.type(nameInput, 'Shared visitor pass');
    await user.click(screen.getByRole('button', { name: 'Next: Attributes' }));
    await user.click(screen.getByRole('button', { name: 'Next: Review' }));
    await user.click(screen.getByRole('button', { name: 'Save and exit' }));

    await user.click(
      await screen.findByRole('row', {
        name: 'Edit draft credential definition Shared visitor pass',
      }),
    );
    expect(await screen.findByLabelText(/^Credential name/)).toHaveValue(
      'Shared visitor pass',
    );
    await user.click(screen.getByRole('button', { name: 'Next: Attributes' }));
    await user.click(screen.getByRole('button', { name: 'Next: Review' }));
    await user.click(
      screen.getByRole('button', { name: 'Publish configuration' }),
    );
    const publishConfirmation = await screen.findByRole('alertdialog', {
      name: 'Publish credential configuration?',
    });
    expect(
      within(publishConfirmation).getByText(
        "Once this credential configuration is published, you won't be able to edit it. Do you want to proceed?",
      ),
    ).toBeVisible();
    await user.click(
      within(publishConfirmation).getByRole('button', { name: 'Cancel' }),
    );
    await waitFor(() => expect(publishConfirmation).not.toBeInTheDocument());
    expect(
      screen.getByRole('button', { name: 'Publish configuration' }),
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: 'Publish configuration' }),
    );
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish',
      }),
    );

    const publishedRow = await screen.findByRole('row', {
      name: /Shared visitor pass.*Pending/,
    });
    expect(within(publishedRow).getByText('Pending')).toBeVisible();
    await user.click(
      screen.getByRole('button', {
        name: 'Actions for Shared visitor pass (1.0)',
      }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete definition' }));
    await waitFor(() =>
      expect(screen.queryByText('Shared visitor pass')).not.toBeInTheDocument(),
    );
  });

  it('refreshes a pending registration until it reaches a terminal state', async () => {
    const pendingDefinition: CredentialDefinition = {
      issuer: { id: null },
      schema: { id: null },
      cred_def: { id: null },
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tenant_id: tenantId,
      name: 'Registration in progress',
      format: 'anoncreds',
      version: '1.0',
      status: 'published',
      registration_state: 'pending',
      connector_type: 'traction',
      connector_id: connector.id,
      options: anonCredsOptions,
      is_active: true,
    };
    let listRequests = 0;
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/credential-definitions`, () => {
        listRequests += 1;
        return HttpResponse.json([
          listRequests === 1
            ? pendingDefinition
            : { ...pendingDefinition, registration_state: 'failed' },
        ]);
      }),
    );

    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions`,
          element: <CredentialDefinitionsPage />,
        },
      ],
      {
        client,
        initialEntries: [`/tenants/${tenantId}/credential-definitions`],
      },
    );

    expect(
      await screen.findByRole('row', {
        name: /Registration in progress.*pending/i,
      }),
    ).toBeVisible();
    let failedRow: HTMLElement;
    await waitFor(
      () => {
        failedRow = screen.getByRole('row', {
          name: /Registration in progress.*failed/i,
        });
        expect(failedRow).toBeVisible();
        expect(
          within(failedRow).getByText('Failed').closest('.bcds-react-aria-Tag'),
        ).toHaveClass('red');
      },
      { timeout: 8_000 },
    );
    expect(listRequests).toBeGreaterThan(1);
  }, 12_000);

  it('saves a draft from the setup step without attributes', async () => {
    const user = userEvent.setup();
    const successToast = vi.spyOn(notify, 'success');
    const createdDefinition: CredentialDefinition = {
      issuer: { id: null },
      schema: { id: null },
      cred_def: { id: null },
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tenant_id: tenantId,
      name: 'Visitor pass',
      format: 'anoncreds',
      version: '2.1.0',
      status: 'draft',
      connector_type: 'traction',
      connector_id: connector.id,
      options: anonCredsOptions,
      is_active: true,
    };
    const createdRequest = vi.fn();

    server.use(
      http.post(
        `${API_BASE_PATH}/tenants/:id/credential-definitions`,
        async ({ request }) => {
          createdRequest(await request.json());
          return HttpResponse.json(createdDefinition, { status: 201 });
        },
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/credential-definitions`, () =>
        HttpResponse.json([]),
      ),
      http.get(
        `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
        () => HttpResponse.json(createdDefinition),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({ data: [connector] }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
        HttpResponse.json({
          id: params.id,
          name: 'Tenant',
          config: { default_connector: connector.id },
        }),
      ),
    );

    const client = createMockAuthClient();
    await client.login();
    const { router } = renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions`,
          element: <CredentialDefinitionsPage />,
        },
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [
          `/tenants/${tenantId}/credential-definitions/create-or-edit`,
        ],
      },
    );

    const saveDraft = screen.getByRole('button', { name: 'Save draft' });
    const nextStep = screen.getByRole('button', { name: 'Next: Attributes' });
    const nameInput = screen.getByLabelText(/^Credential name/);
    const versionInput = screen.getByLabelText(/^Version/);

    expect(
      screen.getByText(
        'Enter your credential configuration details, and choose a credential format.',
      ),
    ).toBeVisible();
    expect(versionInput).toHaveAccessibleDescription('Example: 1.0, 1.0.0');
    expect(nameInput).toBeRequired();
    expect(versionInput).toBeRequired();
    expect(saveDraft).toBeDisabled();
    expect(nextStep).toBeEnabled();

    await user.type(nameInput, 'Visitor pass');
    expect(saveDraft).toBeDisabled();
    expect(nextStep).toBeEnabled();
    await user.type(versionInput, '   ');
    expect(saveDraft).toBeDisabled();
    expect(nextStep).toBeEnabled();
    for (const invalidVersion of [
      '1',
      '1..0',
      '01.2.3',
      '1.2.3.4',
      '2.1.0-beta.1',
      'latest',
    ]) {
      await user.clear(versionInput);
      await user.type(versionInput, invalidVersion);
      expect(versionInput).toHaveAttribute('aria-invalid', 'true');
      expect(versionInput).toHaveAccessibleDescription(
        'Example: 1.0, 1.0.0 A version number is required',
      );
      expect(saveDraft).toBeDisabled();
      expect(nextStep).toBeEnabled();
    }
    for (const validVersion of ['1.0', '2.1', '2.10.3']) {
      await user.clear(versionInput);
      await user.type(versionInput, validVersion);
      expect(versionInput).not.toHaveAttribute('aria-invalid');
      expect(saveDraft).toBeEnabled();
      expect(nextStep).toBeEnabled();
    }
    await user.clear(versionInput);
    await user.type(versionInput, '2.1.0');
    await waitFor(() => {
      expect(saveDraft).toBeEnabled();
      expect(nextStep).toBeEnabled();
    });
    await user.clear(nameInput);
    await user.type(nameInput, '   ');
    expect(saveDraft).toBeDisabled();
    expect(nextStep).toBeEnabled();
    await user.clear(nameInput);
    await user.type(nameInput, 'Visitor pass');
    await user.type(screen.getByLabelText('Description'), 'Pass');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => {
      expect(createdRequest).toHaveBeenCalledWith({
        name: 'Visitor pass',
        connector_id: connector.id,
        status: 'draft',
        schema: {
          definition: {
            attributes: {},
            schema_name: 'Visitor pass',
            schema_version: '2.1.0',
            version: '2.1.0',
          },
        },
        options: anonCredsOptions,
        metadata: { description: 'Pass' },
      });
    });
    expect(successToast).toHaveBeenCalledWith(
      'Credential definition saved as a draft.',
    );
    expect(router.state.location.pathname).toBe(
      `/tenants/${tenantId}/credential-definitions/create-or-edit`,
    );
    successToast.mockRestore();
  });

  it('keeps Next enabled and validates required details on attempt', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({ data: [connector] }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
        HttpResponse.json({
          id: params.id,
          name: 'Tenant',
          config: { default_connector: connector.id },
        }),
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [
          `/tenants/${tenantId}/credential-definitions/create-or-edit`,
        ],
      },
    );

    const next = await screen.findByRole('button', {
      name: 'Next: Attributes',
    });
    const name = screen.getByLabelText(/^Credential name/);
    const version = screen.getByLabelText(/^Version/);

    expect(version).toHaveAccessibleDescription('Example: 1.0, 1.0.0');
    expect(next).toBeEnabled();
    expect(
      screen.queryByText('Missing required fields'),
    ).not.toBeInTheDocument();
    await user.click(next);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Missing required fields');
    expect(alert).toHaveTextContent(
      'A name, version and active connector are required to save a draft or continue.',
    );
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(version).toHaveAttribute('aria-invalid', 'true');
    const nameField = name.closest('.bcds-react-aria-TextField');
    const versionField = version.closest('.bcds-react-aria-TextField');
    expect(nameField).toHaveClass('bcds-react-aria-TextField');
    expect(versionField).toHaveClass('bcds-react-aria-TextField');
    expect(
      nameField?.querySelector('.bcds-react-aria-TextField--ErrorIcon'),
    ).toBeInTheDocument();
    expect(
      versionField?.querySelector('.bcds-react-aria-TextField--ErrorIcon'),
    ).toBeInTheDocument();
    expect(screen.getByText('A credential name is required')).toBeVisible();
    expect(screen.getByText('A version number is required')).toBeVisible();

    await user.type(name, 'Visitor pass');
    await user.type(version, '1.0');

    expect(
      screen.queryByText('Missing required fields'),
    ).not.toBeInTheDocument();
    expect(name).not.toHaveAttribute('aria-invalid');
    expect(version).not.toHaveAttribute('aria-invalid');
    await user.click(next);
    expect(
      screen.getByRole('heading', { name: 'Add attributes' }),
    ).toBeVisible();
  });

  it('shows a connector error when no active connector is available', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({ data: [] }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
        HttpResponse.json({ id: params.id, name: 'Tenant', config: {} }),
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [
          `/tenants/${tenantId}/credential-definitions/create-or-edit`,
        ],
      },
    );

    const next = await screen.findByRole('button', {
      name: 'Next: Attributes',
    });
    expect(next).toBeEnabled();
    await user.click(next);
    expect(screen.getByText('Select an active connector.')).toBeVisible();
  });

  it('requires an attribute before continuing to review', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({ data: [connector] }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
        HttpResponse.json({
          id: params.id,
          name: 'Tenant',
          config: { default_connector: connector.id },
        }),
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [
          `/tenants/${tenantId}/credential-definitions/create-or-edit`,
        ],
      },
    );

    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveClass('tertiary');
    expect(cancel.nextElementSibling).toBe(
      screen.getByRole('button', { name: 'Save draft' }),
    );
    await user.type(await screen.findByLabelText(/^Credential name/), 'Badge');
    await user.type(screen.getByLabelText(/^Version/), '1.0');
    await user.click(screen.getByRole('button', { name: 'Next: Attributes' }));

    expect(cancel.nextElementSibling).toBe(
      screen.getByRole('button', { name: 'Save draft' }),
    );
    const next = screen.getByRole('button', { name: 'Next: Review' });
    expect(next).toBeEnabled();
    await user.click(next);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Minimum of 1 attribute required');
    expect(alert).toHaveTextContent(
      'You need to add at least 1 attribute before you can continue.',
    );
    expect(
      screen.getByRole('heading', { name: 'Add attributes' }),
    ).toBeVisible();

    await user.type(screen.getByLabelText('Attribute 1 name'), 'employee_id');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(cancel.nextElementSibling).toBe(
      screen.getByRole('button', { name: 'Save and exit' }),
    );
    expect(
      screen.getByRole('heading', { name: 'Review & publish' }),
    ).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 3, name: 'Credential details' }),
    ).toBeVisible();
    expect(screen.getByRole('cell', { name: 'Connector' })).toBeVisible();
    expect(screen.getByText(connector.endpoint_url)).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 3, name: 'Attributes (1)' }),
    ).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Type' })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'employee_id' })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'String' })).toBeVisible();
  });

  it.each([false, true])(
    'blocks duplicate attribute names in the wizard (embedded: %s)',
    async (embedded) => {
      const user = userEvent.setup();
      const createdRequest = vi.fn();
      const onExit = vi.fn();
      server.use(
        http.post(
          `${API_BASE_PATH}/tenants/:id/credential-definitions`,
          async ({ request }) => {
            createdRequest(await request.json());
            return HttpResponse.json(
              {
                id: 'operation-registration',
                type: 'credential-definition.register',
                state: 'pending',
                steps: [],
              },
              { status: 202 },
            );
          },
        ),
        http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
          HttpResponse.json({ data: [connector] }),
        ),
        http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
          HttpResponse.json({
            id: params.id,
            name: 'Tenant',
            config: { default_connector: connector.id },
          }),
        ),
      );
      const client = createMockAuthClient();
      await client.login();
      renderWithAuth(
        [
          {
            path: `/tenants/${tenantId}/credential-definitions`,
            element: <CredentialDefinitionsPage />,
          },
          {
            path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
            element: (
              <CreateCredentialDefinitionPage
                embedded={embedded}
                onExit={onExit}
              />
            ),
          },
        ],
        {
          client,
          initialEntries: [
            `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          ],
        },
      );

      await user.type(screen.getByLabelText(/^Credential name/), 'Badge');
      await user.type(screen.getByLabelText(/^Version/), '1.0');
      await user.click(
        await screen.findByRole('button', { name: 'Next: Attributes' }),
      );
      await user.type(screen.getByLabelText('Attribute 1 name'), 'name');
      await user.click(screen.getByRole('button', { name: 'Add attribute' }));
      await user.click(
        screen.getByRole('button', { name: /Attribute 2 type/ }),
      );
      await user.click(screen.getByRole('option', { name: 'Integer' }));
      await user.type(screen.getByLabelText('Attribute 2 name'), 'name');
      expect(screen.getByLabelText('Attribute 1 name')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(screen.getByLabelText('Attribute 2 name')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
      expect(
        screen.getByRole('button', { name: 'Next: Review' }),
      ).toBeDisabled();
      await user.clear(screen.getByLabelText('Attribute 2 name'));
      await user.type(screen.getByLabelText('Attribute 2 name'), ' name ');
      await user.click(screen.getByRole('button', { name: 'Add attribute' }));
      await user.type(screen.getByLabelText('Attribute 3 name'), '   ');

      expect(screen.getByLabelText('Attribute 1 name')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(
        screen.getByLabelText('Attribute 2 name'),
      ).toHaveAccessibleDescription(
        /Remove or rename duplicate attribute names before saving or continuing\./,
      );
      const field = screen
        .getByLabelText('Attribute 1 name')
        .closest('.bcds-react-aria-TextField');
      const secondField = screen
        .getByLabelText('Attribute 2 name')
        .closest('.bcds-react-aria-TextField');
      expect(field).toHaveAttribute('data-invalid');
      expect(
        field?.querySelector('.bcds-react-aria-TextField--ErrorIcon'),
      ).toBeInTheDocument();
      expect(
        field?.querySelector('.bcds-react-aria-TextField--Error'),
      ).toHaveTextContent('Attribute names must be unique.');
      expect(
        secondField?.querySelector('.bcds-react-aria-TextField--Error'),
      ).toHaveTextContent('Attribute names must be unique.');
      expect(screen.getByLabelText('Attribute 3 name')).not.toHaveAttribute(
        'aria-invalid',
      );
      const duplicateAlert = screen.getByRole('alert');
      expect(duplicateAlert).toHaveTextContent('Duplicate attribute names');
      expect(duplicateAlert).toHaveTextContent(
        'Remove or rename duplicate attribute names before saving or continuing.',
      );
      expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
      expect(
        screen.getByRole('button', { name: 'Next: Review' }),
      ).toBeDisabled();
      if (embedded) {
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      }
      await user.click(screen.getByRole('button', { name: 'Previous' }));
      expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
      expect(
        screen.getByRole('button', { name: 'Next: Attributes' }),
      ).toBeEnabled();
      expect(createdRequest).not.toHaveBeenCalled();
      expect(onExit).not.toHaveBeenCalled();
      await user.click(
        screen.getByRole('button', { name: 'Next: Attributes' }),
      );
      await user.clear(screen.getByLabelText('Attribute 2 name'));
      await user.type(screen.getByLabelText('Attribute 2 name'), 'Name');
      expect(screen.getByLabelText('Attribute 1 name')).not.toHaveAttribute(
        'aria-invalid',
      );
      expect(
        screen.queryByText(
          'Remove or rename duplicate attribute names before saving or continuing.',
        ),
      ).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Next: Review' }));
      await user.click(
        screen.getByRole('button', { name: 'Publish configuration' }),
      );
      await user.click(
        within(
          await screen.findByRole('alertdialog', {
            name: 'Publish credential configuration?',
          }),
        ).getByRole('button', { name: 'Publish' }),
      );
      await waitFor(() =>
        expect(createdRequest).toHaveBeenCalledWith(
          expect.objectContaining({
            schema: {
              definition: expect.objectContaining({
                attributes: { name: 'string', Name: 'integer' },
              }),
            },
          }),
        ),
      );
    },
  );

  it('requires duplicate names in a loaded draft to be fixed before saving', async () => {
    const user = userEvent.setup();
    const updatedRequest = vi.fn();
    const definitionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    server.use(
      http.get(
        `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
        () =>
          HttpResponse.json({
            id: definitionId,
            tenant_id: tenantId,
            name: 'Badge',
            format: 'anoncreds',
            version: '1.0',
            status: 'draft',
            connector_id: connector.id,
            schema_definition: { attr_names: ['name', ' name '] },
          }),
      ),
      http.patch(
        `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
        async ({ request }) => {
          updatedRequest(await request.json());
          return HttpResponse.json({ id: definitionId });
        },
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({ data: [connector] }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
        HttpResponse.json({
          id: params.id,
          name: 'Tenant',
          config: { default_connector: connector.id },
        }),
      ),
    );
    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [
          `/tenants/${tenantId}/credential-definitions/create-or-edit?id=${definitionId}`,
        ],
      },
    );
    expect(
      await screen.findByRole('button', { name: 'Save draft' }),
    ).toBeDisabled();
    expect(
      screen.getByText(
        'Remove or rename duplicate attribute names before saving or continuing.',
      ),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Next: Attributes' }));
    await user.click(
      screen.getByRole('button', { name: 'Delete attribute 2' }),
    );
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() =>
      expect(updatedRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          schema_definition: expect.objectContaining({
            attributes: { name: 'string' },
          }),
        }),
      ),
    );
  });

  it.each(['attributes', 'review'] as const)(
    'saves a draft with attributes from the %s step',
    async (saveStep) => {
      const user = userEvent.setup();
      const createdRequest = vi.fn();

      server.use(
        http.post(
          `${API_BASE_PATH}/tenants/:id/credential-definitions`,
          async ({ request }) => {
            createdRequest(await request.json());
            return HttpResponse.json(
              {
                id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                tenant_id: tenantId,
                name: 'Employee badge',
                format: 'anoncreds',
                version: '2.0.0',
                status: 'draft',
                connector_type: 'traction',
                connector_id: connector.id,
                options: anonCredsOptions,
                is_active: true,
              },
              { status: 201 },
            );
          },
        ),
        http.get(
          `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
          () =>
            HttpResponse.json({
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              tenant_id: tenantId,
              name: 'Employee badge',
              format: 'anoncreds',
              version: '2.0.0',
              status: 'draft',
              connector_type: 'traction',
              connector_id: connector.id,
              is_active: true,
              schema_definition: {
                properties: { employee_id: { type: 'string' } },
                schema_name: 'Employee badge',
                schema_version: '2.0.0',
                version: '2.0.0',
              },
            }),
        ),
        http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
          HttpResponse.json({ data: [connector] }),
        ),
        http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
          HttpResponse.json({
            id: params.id,
            name: 'Tenant',
            config: { default_connector: connector.id },
          }),
        ),
      );

      const client = createMockAuthClient();
      await client.login();
      const { router } = renderWithAuth(
        [
          {
            path: `/tenants/${tenantId}/credential-definitions`,
            element: <CredentialDefinitionsPage />,
          },
          {
            path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
            element: <CreateCredentialDefinitionPage />,
          },
        ],
        {
          client,
          initialEntries: [
            `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          ],
        },
      );

      const progress = screen.getByRole('navigation', { name: 'Progress' });
      expect(progress.querySelector('[aria-current="step"]')).toHaveTextContent(
        'Credential details',
      );
      await user.type(
        screen.getByLabelText(/^Credential name/),
        'Employee badge',
      );
      await user.type(screen.getByLabelText(/^Version/), '2.0.0');
      await user.click(
        screen.getByRole('button', { name: 'Next: Attributes' }),
      );
      expect(progress.querySelector('[aria-current="step"]')).toHaveTextContent(
        'Add attributes',
      );
      const attributesGroup = screen.getByRole('group', {
        name: 'Attributes',
      });
      const addAttributeButton = screen.getByRole('button', {
        name: 'Add attribute',
      });
      expect(attributesGroup).toContainElement(addAttributeButton);
      expect(attributesGroup.lastElementChild).toBe(addAttributeButton);
      const firstAttribute = screen.getByLabelText('Attribute 1 name');
      expect(firstAttribute).toHaveAttribute(
        'placeholder',
        'Enter attribute name',
      );
      const firstAttributeRow = firstAttribute.closest('li');
      expect(firstAttributeRow).toHaveClass(
        'bg-(--surface-color-background-light-gray)',
        'border-(--surface-color-border-default)',
        'rounded-(--layout-border-radius-large)',
      );
      await user.type(firstAttribute, 'employee_id');
      await user.click(
        screen.getByRole('button', { name: /Attribute 1 type/ }),
      );
      await user.click(screen.getByRole('option', { name: 'Integer' }));
      expect(firstAttributeRow).toHaveClass(
        'bg-(--surface-color-background-light-gray)',
        'border-(--surface-color-border-default)',
      );
      await user.click(screen.getByRole('button', { name: 'Add attribute' }));
      expect(screen.getByLabelText('Attribute 2 name')).toHaveValue('');
      expect(
        screen.getByLabelText('Attribute 2 name').closest('li'),
      ).toHaveClass('bg-(--surface-color-background-light-gray)');
      if (saveStep === 'review') {
        await user.click(screen.getByRole('button', { name: 'Next: Review' }));
        expect(
          progress.querySelector('[aria-current="step"]'),
        ).toHaveTextContent('Review & publish');
        expect(
          screen.getByRole('button', { name: 'Cancel' }),
        ).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Previous' }));
        expect(screen.getByLabelText('Attribute 1 name')).toHaveValue(
          'employee_id',
        );
        await user.click(screen.getByRole('button', { name: 'Next: Review' }));
      }
      await user.click(
        screen.getByRole('button', {
          name: saveStep === 'review' ? 'Save and exit' : 'Save draft',
        }),
      );

      await waitFor(() => {
        expect(createdRequest).toHaveBeenCalledWith(
          expect.objectContaining({
            status: 'draft',
            schema: {
              definition: expect.objectContaining({
                attributes: { employee_id: 'integer' },
              }),
            },
          }),
        );
      });
      if (saveStep === 'review') {
        await waitFor(() => {
          expect(router.state.location.pathname).toBe(
            `/tenants/${tenantId}/credential-definitions`,
          );
        });
      }
    },
  );

  it('opens a draft from its row and saves changes from the setup step', async () => {
    const user = userEvent.setup();
    const successToast = vi.spyOn(notify, 'success');
    const draft: CredentialDefinition = {
      issuer: { id: null },
      schema: { id: null },
      cred_def: { id: null },
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tenant_id: tenantId,
      name: 'Employee badge',
      format: 'anoncreds',
      version: '1.0.0',
      status: 'draft',
      connector_type: 'traction',
      connector_id: connector.id,
      options: anonCredsOptions,
      is_active: true,
      schema_definition: {
        properties: { legal_name: { type: 'string' } },
        schema_name: 'Employee badge',
        schema_version: '1.0.0',
        version: '1.0.0',
      },
      metadata: { description: 'Current description' },
    };
    const updateRequest = vi.fn();

    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/credential-definitions`, () =>
        HttpResponse.json([draft]),
      ),
      http.get(
        `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
        () => HttpResponse.json(draft),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({ data: [connector] }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
        HttpResponse.json({
          id: params.id,
          name: 'Tenant',
          config: { default_connector: connector.id },
        }),
      ),
      http.patch(
        `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
        async ({ request }) => {
          updateRequest(await request.json());
          return HttpResponse.json({
            ...draft,
            name: 'Updated employee badge',
            version: '2.0.0',
          });
        },
      ),
    );

    const client = createMockAuthClient();
    await client.login();
    const { router } = renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions`,
          element: <CredentialDefinitionsPage />,
        },
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [`/tenants/${tenantId}/credential-definitions`],
      },
    );

    const table = await screen.findByRole('table', {
      name: 'Credential definitions',
    });
    const draftRow = within(table).getByRole('row', {
      name: /Edit draft credential definition Employee badge/,
    });
    expect(within(draftRow).getByText('Current description')).toHaveClass(
      'text-label',
      'text-(--typography-color-secondary)',
    );
    expect(
      await within(draftRow).findByText(connector.endpoint_url),
    ).toHaveClass('text-label', 'text-(--typography-color-secondary)');
    await user.click(draftRow);

    expect(router.state.location.pathname).toBe(
      `/tenants/${tenantId}/credential-definitions/create-or-edit`,
    );
    expect(router.state.location.search).toBe(`?id=${draft.id}`);
    expect(
      await screen.findByRole('heading', {
        name: 'Edit credential configuration',
      }),
    ).toBeInTheDocument();
    const nameInput = screen.getByLabelText(/^Credential name/);
    const versionInput = screen.getByLabelText(/^Version/);
    expect(nameInput).toHaveValue('Employee badge');
    expect(versionInput).toHaveValue('1.0.0');
    expect(screen.getByLabelText('Attribute 1 name')).toHaveValue('legal_name');

    await user.clear(nameInput);
    await user.type(nameInput, 'Updated employee badge');
    await user.clear(versionInput);
    await user.type(versionInput, '2.0.0');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => {
      expect(updateRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Updated employee badge',
          status: 'draft',
          connector_id: connector.id,
          schema_definition: expect.objectContaining({
            attributes: { legal_name: 'string' },
            schema_name: 'Updated employee badge',
            schema_version: '2.0.0',
            version: '2.0.0',
          }),
        }),
      );
    });
    expect(successToast).toHaveBeenCalledWith('Draft changes saved.');
    expect(router.state.location.pathname).toBe(
      `/tenants/${tenantId}/credential-definitions/create-or-edit`,
    );
    successToast.mockRestore();
  });

  it('shows a toast instead of an inline alert when saving a draft fails', async () => {
    const user = userEvent.setup();
    const errorToast = vi.spyOn(notify, 'danger');

    server.use(
      http.post(`${API_BASE_PATH}/tenants/:id/credential-definitions`, () =>
        HttpResponse.json(
          { message: 'Draft could not be saved.' },
          { status: 500 },
        ),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({ data: [connector] }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
        HttpResponse.json({
          id: params.id,
          name: 'Tenant',
          config: { default_connector: connector.id },
        }),
      ),
    );

    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [
          `/tenants/${tenantId}/credential-definitions/create-or-edit`,
        ],
      },
    );

    await user.type(screen.getByLabelText(/^Credential name/), 'Visitor pass');
    await user.type(screen.getByLabelText(/^Version/), '2.1.0');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(errorToast).toHaveBeenCalledOnce());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    errorToast.mockRestore();
  });

  it('confirms and deletes a credential definition from its row', async () => {
    const user = userEvent.setup();
    const definition: CredentialDefinition = {
      issuer: { id: null },
      schema: { id: null },
      cred_def: { id: null },
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tenant_id: tenantId,
      name: 'Employee badge',
      format: 'anoncreds',
      version: '1.0.0',
      status: 'published',
      registration_state: 'ready',
      connector_type: 'traction',
      connector_id: connector.id,
      options: anonCredsOptions,
      is_active: true,
    };
    let isDeleted = false;
    const deleteRequest = vi.fn();

    server.use(
      http.get(`${API_BASE_PATH}/tenants/:id/credential-definitions`, () =>
        HttpResponse.json(isDeleted ? [] : [definition]),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({ data: [connector] }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
        HttpResponse.json({
          id: params.id,
          name: 'Tenant',
          config: { default_connector: connector.id },
        }),
      ),
      http.delete(
        `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
        ({ params }) => {
          deleteRequest(params.definitionId);
          isDeleted = true;
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );

    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions`,
          element: <CredentialDefinitionsPage />,
        },
      ],
      {
        client,
        initialEntries: [`/tenants/${tenantId}/credential-definitions`],
      },
    );

    await screen.findByRole('table', { name: 'Credential definitions' });
    await user.click(
      screen.getByRole('button', {
        name: 'Actions for Employee badge (1.0.0)',
      }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(
      'Delete the Employee badge credential definition?',
    );

    await user.click(screen.getByRole('button', { name: 'Delete definition' }));

    await waitFor(() => {
      expect(deleteRequest).toHaveBeenCalledWith(definition.id);
    });
    expect(
      await screen.findByRole('heading', { name: 'No credential definitions' }),
    ).toBeInTheDocument();
  });

  it('lists lifecycle details and links to the new definition wizard', async () => {
    const user = userEvent.setup();
    const existingDefinition: CredentialDefinition = {
      issuer: { id: null },
      schema: { id: null },
      cred_def: { id: null },
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tenant_id: tenantId,
      name: 'Employee badge',
      format: 'anoncreds',
      version: '1.0.0',
      status: 'published',
      registration_state: 'ready',
      connector_type: 'traction',
      connector_id: connector.id,
      options: anonCredsOptions,
      is_active: true,
    };

    const createdRequest = vi.fn();

    server.use(
      http.post(
        `${API_BASE_PATH}/tenants/:id/credential-definitions`,
        async ({ request }) => {
          createdRequest(await request.json());
          return HttpResponse.json(
            {
              id: 'operation-registration',
              type: 'credential-definition.register',
              state: 'pending',
              steps: [{ type: 'register', state: 'pending' }],
              created_at: '2026-04-03T10:00:00.000Z',
              updated_at: '2026-04-03T10:00:00.000Z',
              result: { credential_definition_id: existingDefinition.id },
            },
            { status: 202 },
          );
        },
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/credential-definitions`, () =>
        HttpResponse.json([existingDefinition]),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id/connectors`, () =>
        HttpResponse.json({
          data: [
            {
              ...connector,
              id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              name: null,
              connector_type: 'credo',
              endpoint_url: 'https://credo.example.test/api',
            },
            { ...connector, name: 'primary issuer' },
          ],
        }),
      ),
      http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
        HttpResponse.json({
          id: params.id,
          name: 'Tenant',
          config: { default_connector: connector.id },
        }),
      ),
    );

    const client = createMockAuthClient();
    await client.login();
    renderWithAuth(
      [
        {
          path: `/tenants/${tenantId}/credential-definitions`,
          element: <CredentialDefinitionsPage />,
        },
        {
          path: `/tenants/${tenantId}/credential-definitions/create-or-edit`,
          element: <CreateCredentialDefinitionPage />,
        },
      ],
      {
        client,
        initialEntries: [`/tenants/${tenantId}/credential-definitions`],
      },
    );

    const table = await screen.findByRole('table', {
      name: 'Credential definitions',
    });
    const existingRow = within(table).getByRole('row', {
      name: /Employee badge/,
    });
    expect(within(existingRow).getByText('1.0.0')).toBeInTheDocument();
    expect(within(existingRow).getByText('Published')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Create credential' }));
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'New credential configuration',
      }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Credential name/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Version/)).toBeInTheDocument();
    expect(screen.getByLabelText('Description')).toBeInTheDocument();
    const connectorSelect = await screen.findByRole('button', {
      name: /choose a connector/i,
    });
    expect(connectorSelect).toHaveTextContent('primary issuer — Traction');
    expect(within(connectorSelect).getByText('primary issuer')).toHaveClass(
      'font-bold',
      'capitalize',
    );
    expect(
      within(connectorSelect).getByText('Default').parentElement,
    ).toHaveClass('static-tag', 'blue');
    await user.click(connectorSelect);
    const listbox = await screen.findByRole('listbox');
    const defaultOption = within(listbox).getByRole('option', {
      name: 'primary issuer — Traction Default',
    });
    expect(defaultOption).toHaveTextContent(connector.endpoint_url);
    expect(within(defaultOption).getByText('primary issuer')).toHaveClass(
      'font-bold',
      'capitalize',
    );
    expect(
      within(defaultOption).getByText('Default').parentElement,
    ).toHaveClass('static-tag', 'blue');
    await user.click(
      within(listbox).getByRole('option', { name: 'Unnamed — Credo' }),
    );
    expect(connectorSelect).toHaveTextContent('Unnamed — Credo');
    expect(
      within(connectorSelect).queryByText('Default'),
    ).not.toBeInTheDocument();
    await user.click(connectorSelect);
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(connectorSelect).toHaveTextContent('primary issuer — Traction');
    expect(within(connectorSelect).getByText('Default')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Anoncreds/ })).toBeChecked();
    expect(
      screen.getByRole('navigation', { name: 'Progress' }),
    ).toHaveTextContent('1Credential details2Add attributes3Review & publish');
    expect(
      screen.getByRole('link', { name: 'Credential configurations' }),
    ).toHaveAttribute('href', `/tenants/${tenantId}/credential-definitions`);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    await user.type(screen.getByLabelText(/^Credential name/), 'Visitor pass');
    await user.type(screen.getByLabelText(/^Version/), '2.1.0');
    await user.type(screen.getByLabelText('Description'), 'Pass');
    await user.click(screen.getByRole('button', { name: 'Next: Attributes' }));
    expect(
      screen.getByRole('heading', { name: 'Add attributes' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(
      screen.getByRole('heading', { name: 'Credential details' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next: Attributes' }));
    await user.click(screen.getByRole('button', { name: 'Add attribute' }));
    await user.type(screen.getByLabelText('Attribute 1 name'), 'first');
    await user.type(screen.getByLabelText('Attribute 2 name'), 'second');
    screen.getByRole('button', { name: 'Reorder attribute 2' }).focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByLabelText('Attribute 1 name')).toHaveValue('second');
    await user.click(
      screen.getByRole('button', { name: 'Delete attribute 1' }),
    );
    expect(screen.queryByLabelText('Attribute 2 name')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Attribute 1 name')).toHaveValue('first');
    await user.click(screen.getByRole('button', { name: 'Next: Review' }));
    expect(
      screen.getByRole('heading', { name: 'Review & publish' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Review the configuration details below. Publishing sends this information to the selected connector and permantely registers the credential configuration.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: 'Credential details' }),
    ).toBeVisible();
    expect(screen.getByRole('cell', { name: 'Connector' })).toBeVisible();
    expect(screen.getByText(connector.endpoint_url)).toBeVisible();
    expect(screen.getByText('Visitor pass')).toBeVisible();
    expect(screen.getByRole('cell', { name: 'Anoncreds' })).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 3, name: 'Attributes (1)' }),
    ).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Type' })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'first' })).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: 'Edit credential details' }),
    );
    expect(
      screen.getByRole('heading', { name: 'Credential details' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next: Attributes' }));
    await user.click(screen.getByRole('button', { name: 'Next: Review' }));
    await user.click(screen.getByRole('button', { name: 'Edit attributes' }));
    expect(screen.getByLabelText('Attribute 1 name')).toHaveValue('first');
    await user.click(screen.getByRole('button', { name: 'Next: Review' }));
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByLabelText('Attribute 1 name')).toHaveValue('first');
    expect(
      within(screen.getByRole('navigation', { name: 'Progress' })).getByText(
        'Add attributes',
      ),
    ).toHaveClass('font-bold');
    await user.click(screen.getByRole('button', { name: 'Next: Review' }));

    await user.click(
      screen.getByRole('button', { name: 'Publish configuration' }),
    );
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish',
      }),
    );
    await waitFor(() => {
      expect(createdRequest).toHaveBeenCalledWith({
        name: 'Visitor pass',
        connector_id: connector.id,
        status: 'published',
        schema: {
          definition: {
            attributes: { first: 'string' },
            schema_name: 'Visitor pass',
            schema_version: '2.1.0',
            version: '2.1.0',
          },
        },
        options: anonCredsOptions,
        metadata: { description: 'Pass' },
      });
    });
    expect(
      await screen.findByRole('heading', { name: 'Credential configurations' }),
    ).toBeInTheDocument();
  });
});
