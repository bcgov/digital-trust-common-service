import { http, HttpResponse } from 'msw';

import { API_BASE_PATH } from '@/lib/api/constants';
import type {
  ApiClient,
  CreateApiClient,
  UpdateApiClient,
} from '@/lib/api/resources/api-clients';
import type {
  Connection,
  CreateInvitationRequest,
} from '@/lib/api/resources/connections';
import type { Connector } from '@/lib/api/resources/connectors';
import type {
  CreateCredentialDefinitionRequest,
  CredentialDefinitionRegistrationOperation,
  CredentialDefinition,
  UpdateCredentialDefinitionRequest,
} from '@/lib/api/resources/credential-definitions';
import type { TenantRoleMapping } from '@/lib/api/resources/tenant-roles';
import type {
  CreateIssuanceProfileRequest,
  IssuanceProfile,
  UpdateIssuanceProfileRequest,
} from '@/lib/api/resources/issuance-profiles';
import type { TenantUser } from '@/lib/api/resources/tenant-users';
import type { Tenant, TenantOnboarding } from '@/lib/api/resources/tenants';
import { MOCK_AUTH_TENANTS } from '@/lib/auth/mock-auth';
import { DEFAULT_ROLE_SCOPES, TENANT_ROLES } from '@/lib/tenant/roles';

// Also bundled into the mock-mode browser build (browser.ts): keep vitest and
// node-only imports out of this file.

export const mockTenants: Tenant[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Acme Ministry',
    slug: 'acme-ministry',
    description: 'First mock tenant',
    status: 'active',
    created_at: '2026-01-15T10:00:00.000Z',
    updated_at: '2026-01-15T10:00:00.000Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Example Agency',
    slug: 'example-agency',
    description: null,
    status: 'active',
    created_at: '2026-02-20T10:00:00.000Z',
    updated_at: '2026-02-20T10:00:00.000Z',
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Suspended Society',
    slug: 'suspended-society',
    description: 'Suspended tenant for lifecycle testing',
    status: 'suspended',
    created_at: '2026-03-10T10:00:00.000Z',
    updated_at: '2026-03-10T10:00:00.000Z',
  },
];

export const mockTenantOnboarding: TenantOnboarding = {
  steps: [
    { name: 'configure-connector', completed: true, blocked_by: [] },
    {
      name: 'register-credential-definition',
      completed: true,
      blocked_by: [],
    },
    { name: 'create-issuance-profile', completed: false, blocked_by: [] },
    { name: 'register-api-client', completed: false, blocked_by: [] },
  ],
  progress_percent: 50,
};

// Two definitions and one connection, so a count can only match one fixture.
export const mockCredentialDefinitions: CredentialDefinition[] = [
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    tenant_id: '11111111-1111-4111-8111-111111111111',
    name: 'Employee badge',
    format: 'anoncreds',
    options: {
      format: 'anoncreds',
      tag: 'default',
      status: { revocation: { enabled: true } },
    },
    version: '1.0',
    status: 'published',
    connector_type: 'traction',
    connector_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    registration_state: 'ready',
    external_id: 'employee-badge-1-0',
    issuer: { id: null },
    schema: { id: null },
    cred_def: { id: 'employee-badge-1-0' },
    schema_definition: {
      properties: {
        employee_id: { type: 'string' },
        department: { type: 'string' },
      },
      schema_name: 'Employee badge',
      schema_version: '1.0',
      version: '1.0',
    },
    metadata: { description: 'Employee identity and department' },
    is_active: true,
    created_at: '2026-04-01T10:00:00.000Z',
    updated_at: '2026-04-01T10:00:00.000Z',
  },
  {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    tenant_id: '11111111-1111-4111-8111-111111111111',
    name: 'Visitor pass',
    format: 'anoncreds',
    options: {
      format: 'anoncreds',
      tag: 'default',
      status: { revocation: { enabled: true } },
    },
    version: '1.0',
    status: 'draft',
    connector_type: 'traction',
    connector_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    registration_state: 'unverified',
    external_id: null,
    issuer: { id: null },
    schema: { id: null },
    cred_def: { id: null },
    schema_definition: {
      properties: { visitor_name: { type: 'string' } },
      schema_name: 'Visitor pass',
      schema_version: '1.0',
      version: '1.0',
    },
    metadata: { description: 'Visitor access credential' },
    is_active: true,
    created_at: '2026-04-02T10:00:00.000Z',
    updated_at: '2026-04-02T10:00:00.000Z',
  },
];

export const mockConnectors: Connector[] = [
  {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    tenant_id: '11111111-1111-4111-8111-111111111111',
    connector_type: 'traction',
    endpoint_url: 'https://traction.example.test/api',
    active: true,
  },
];

let credentialDefinitions = structuredClone(mockCredentialDefinitions);
let issuanceProfiles: IssuanceProfile[] = [];

export function resetIssuanceProfileMocks() {
  issuanceProfiles = [];
}

export function resetCredentialDefinitionMocks() {
  credentialDefinitions = structuredClone(mockCredentialDefinitions);
}

export const mockConnections: Connection[] = [
  {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    tenant_id: '11111111-1111-4111-8111-111111111111',
    their_label: 'Alice',
    their_did: 'did:example:alice',
    state: 'active',
    connector_type: 'traction',
    protocol: 'didcomm-v1',
    created_at: '2026-05-01T10:00:00.000Z',
    updated_at: '2026-05-01T10:00:00.000Z',
  },
];

let connections = structuredClone(mockConnections);

export function resetConnectionMocks() {
  connections = structuredClone(mockConnections);
}

// The first row's id is the mock auth client's `sub`, so the users page sees
// its own membership. The disabled row has no display name on purpose.
export const mockTenantUsers: TenantUser[] = [
  {
    id: 'mock-user',
    tenant_id: '11111111-1111-4111-8111-111111111111',
    email: 'mock.user@example.com',
    display_name: 'Mock User',
    role: 'owner',
    status: 'active',
    created_at: '2026-01-15T10:00:00.000Z',
  },
  {
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    tenant_id: '11111111-1111-4111-8111-111111111111',
    email: 'ada@example.com',
    display_name: 'Ada Admin',
    role: 'admin',
    status: 'active',
    created_at: '2026-02-01T10:00:00.000Z',
  },
  {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    tenant_id: '11111111-1111-4111-8111-111111111111',
    email: 'dormant@example.com',
    display_name: null,
    role: 'member',
    status: 'disabled',
    created_at: '2026-03-01T10:00:00.000Z',
  },
  {
    id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    tenant_id: '11111111-1111-4111-8111-111111111111',
    email: 'invited@example.com',
    display_name: null,
    role: 'member',
    status: 'invited',
    created_at: '2026-04-01T10:00:00.000Z',
  },
];

// The platform defaults, with no tenant overrides.
const mockTenantRoles = TENANT_ROLES.map((id): TenantRoleMapping => ({
  name: id,
  scopes: [...DEFAULT_ROLE_SCOPES[id]],
  source: 'default',
}));

function encodeJwtSegment(value: Record<string, unknown>): string {
  const json = JSON.stringify(value);
  const base64 =
    typeof btoa === 'function'
      ? btoa(json)
      : Buffer.from(json, 'utf8').toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** JWT-shaped (unsigned) mock AT so the OIDC client can decode its claims. */
export function mockAccessToken(claims: Record<string, unknown>): string {
  return [
    encodeJwtSegment({ alg: 'none', typ: 'JWT' }),
    encodeJwtSegment(claims),
    'sig',
  ].join('.');
}

/** What a switch mints: the admin role of the mock tenant and its scopes. */
export function mockSwitchedAccessToken(tenantId: string | undefined): string {
  return mockAccessToken({
    tenant_id: tenantId,
    roles: ['admin'],
    scope: [
      'openid profile email tenant offline_access',
      ...DEFAULT_ROLE_SCOPES.admin,
    ].join(' '),
  });
}

const mockApiClients = new Map<string, ApiClient[]>();

export const handlers = [
  http.get(`${API_BASE_PATH}/scopes`, () =>
    HttpResponse.json({
      data: [...new Set(Object.values(DEFAULT_ROLE_SCOPES).flat())].map(
        (name) => ({ name }),
      ),
    }),
  ),
  http.get(`${API_BASE_PATH}/tenants/:id/clients`, ({ params }) =>
    HttpResponse.json(mockApiClients.get(String(params.id)) ?? []),
  ),
  http.post(
    `${API_BASE_PATH}/tenants/:id/clients`,
    async ({ params, request }) => {
      const body = (await request.json()) as CreateApiClient;
      const tenantId = String(params.id);
      const client: ApiClient = {
        ...body,
        id: crypto.randomUUID(),
        client_id: body.client_id ?? `dtcs_${crypto.randomUUID()}`,
        tenant_id: tenantId,
        is_public: false,
        created_at: new Date().toISOString(),
        revoked_at: null,
      };
      mockApiClients.set(tenantId, [
        ...(mockApiClients.get(tenantId) ?? []),
        client,
      ]);
      return HttpResponse.json(
        { client, client_secret: crypto.randomUUID() + crypto.randomUUID() },
        { status: 201 },
      );
    },
  ),
  http.patch(
    `${API_BASE_PATH}/tenants/:id/clients/:clientId`,
    async ({ params, request }) => {
      const client = mockApiClients
        .get(String(params.id))
        ?.find((item) => item.client_id === params.clientId);
      if (!client || client.revoked_at)
        return new HttpResponse(null, { status: 404 });
      Object.assign(client, (await request.json()) as UpdateApiClient);
      return HttpResponse.json(client);
    },
  ),
  http.delete(
    `${API_BASE_PATH}/tenants/:id/clients/:clientId`,
    ({ params }) => {
      const client = mockApiClients
        .get(String(params.id))
        ?.find((item) => item.client_id === params.clientId);
      if (!client) return new HttpResponse(null, { status: 404 });
      client.revoked_at = new Date().toISOString();
      return new HttpResponse(null, { status: 204 });
    },
  ),
  http.post(
    `${API_BASE_PATH}/tenants/:id/clients/:clientId/reactivate`,
    ({ params }) => {
      const client = mockApiClients
        .get(String(params.id))
        ?.find((item) => item.client_id === params.clientId);
      if (!client) return new HttpResponse(null, { status: 404 });
      client.revoked_at = null;
      return HttpResponse.json(client);
    },
  ),
  http.post(
    `${API_BASE_PATH}/tenants/:id/clients/:clientId/rotate-secret`,
    ({ params }) => {
      const client = mockApiClients
        .get(String(params.id))
        ?.find((item) => item.client_id === params.clientId);
      if (!client || client.revoked_at || client.is_public)
        return new HttpResponse(null, { status: 404 });
      return HttpResponse.json({
        client,
        client_secret: crypto.randomUUID() + crypto.randomUUID(),
      });
    },
  ),
  // Bare array on purpose: mirrors the current (pre-envelope) implementation
  // so tests prove the client tolerates it.
  http.get(`${API_BASE_PATH}/tenants`, () => HttpResponse.json(mockTenants)),
  http.post(`${API_BASE_PATH}/tenants`, async ({ request }) => {
    const body = (await request.json()) as Partial<Tenant>;
    // Demo hook: a tenant named "fail" exercises the create-failure state.
    if (body.name?.trim().toLowerCase() === 'fail') {
      return HttpResponse.json(
        { statusCode: 500, message: 'Simulated failure', error: 'Error' },
        { status: 500 },
      );
    }
    return HttpResponse.json({ ...mockTenants[0], ...body }, { status: 201 });
  }),
  http.patch(`${API_BASE_PATH}/tenants/:id`, async ({ params, request }) => {
    const tenant = mockTenants.find((t) => t.id === params.id);
    if (!tenant) return new HttpResponse(null, { status: 404 });
    const body = (await request.json()) as Partial<Tenant>;
    return HttpResponse.json({ ...tenant, ...body });
  }),
  http.delete(`${API_BASE_PATH}/tenants/:id`, ({ params }) =>
    mockTenants.some((t) => t.id === params.id)
      ? new HttpResponse(null, { status: 204 })
      : new HttpResponse(null, { status: 404 }),
  ),
  http.get(`${API_BASE_PATH}/tenants/:id`, ({ params }) => {
    const tenant = mockTenants.find((t) => t.id === params.id);
    return tenant
      ? HttpResponse.json(tenant)
      : new HttpResponse(null, { status: 404 });
  }),
  http.get(`${API_BASE_PATH}/tenants/:id/onboarding`, ({ params }) =>
    mockTenants.some((tenant) => tenant.id === params.id)
      ? HttpResponse.json(mockTenantOnboarding)
      : new HttpResponse(null, { status: 404 }),
  ),
  http.get(`${API_BASE_PATH}/tenants/:id/profiles/issuance`, ({ params }) =>
    HttpResponse.json({
      data: issuanceProfiles.filter(
        (profile) => profile.tenant_id === params.id,
      ),
      pagination: { next_cursor: null, has_more: false },
    }),
  ),
  http.get(
    `${API_BASE_PATH}/tenants/:id/profiles/issuance/:profileId`,
    ({ params }) => {
      const profile = issuanceProfiles.find(
        (item) => item.tenant_id === params.id && item.id === params.profileId,
      );
      return profile
        ? HttpResponse.json(profile)
        : new HttpResponse(null, { status: 404 });
    },
  ),
  http.patch(
    `${API_BASE_PATH}/tenants/:id/profiles/issuance/:profileId`,
    async ({ params, request }) => {
      const profile = issuanceProfiles.find(
        (item) => item.tenant_id === params.id && item.id === params.profileId,
      );
      if (!profile) return new HttpResponse(null, { status: 404 });
      if (profile.status !== 'draft')
        return HttpResponse.json(
          { message: 'Profile is not a draft.' },
          { status: 409 },
        );
      const body = (await request.json()) as UpdateIssuanceProfileRequest;
      if (body.claims !== undefined) profile.claims = body.claims;
      if (body.delivery !== undefined) profile.delivery = body.delivery;
      if (body.description !== undefined)
        profile.description = body.description;
      if (body.display !== undefined) profile.display = body.display;
      if (body.metadata !== undefined) profile.metadata = body.metadata;
      profile.updated_at = new Date().toISOString();
      return HttpResponse.json(profile);
    },
  ),
  http.post(
    `${API_BASE_PATH}/tenants/:id/profiles/issuance`,
    async ({ params, request }) => {
      const body = (await request.json()) as CreateIssuanceProfileRequest;
      if (body.delivery?.protocol !== 'didcomm-v1') {
        return HttpResponse.json(
          { message: 'A supported delivery protocol is required.' },
          { status: 400 },
        );
      }
      const definition = credentialDefinitions.find(
        (item) =>
          item.id === body.credential_definition_id &&
          item.tenant_id === params.id &&
          item.is_active,
      );
      if (
        !definition ||
        definition.status !== 'published' ||
        definition.registration_state !== 'ready' ||
        !definition.connector_id ||
        !definition.external_id
      ) {
        return HttpResponse.json(
          { message: 'Credential definition is not ready for issuance.' },
          { status: 400 },
        );
      }
      if (
        issuanceProfiles.some(
          (profile) =>
            profile.tenant_id === params.id &&
            profile.name === body.name &&
            profile.version === body.version,
        )
      ) {
        return HttpResponse.json(
          { message: 'Issuance profile name and version already exist.' },
          { status: 409 },
        );
      }
      const profile: IssuanceProfile = {
        ...body,
        id: crypto.randomUUID(),
        tenant_id: String(params.id),
        status: 'draft',
        claims: body.claims ?? {},
        delivery: body.delivery ?? { protocol: 'didcomm-v1' },
        can_delete: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      issuanceProfiles.push(profile);
      return HttpResponse.json(profile, { status: 201 });
    },
  ),
  http.post(
    `${API_BASE_PATH}/tenants/:id/profiles/issuance/:profileId/publish`,
    ({ params }) => {
      const profile = issuanceProfiles.find(
        (item) => item.tenant_id === params.id && item.id === params.profileId,
      );
      if (!profile) return new HttpResponse(null, { status: 404 });
      if (profile.status !== 'draft') {
        return HttpResponse.json(
          {
            statusCode: 409,
            message: 'Issuance profile is not in draft status.',
          },
          { status: 409 },
        );
      }
      const definition = credentialDefinitions.find(
        (item) =>
          item.tenant_id === params.id &&
          item.id === profile.credential_definition_id &&
          item.is_active,
      );
      const connector = mockConnectors.find(
        (item) =>
          item.tenant_id === params.id &&
          item.id === definition?.connector_id &&
          item.active,
      );
      if (
        !definition ||
        definition.status !== 'published' ||
        definition.registration_state !== 'ready' ||
        !definition.external_id ||
        !connector
      ) {
        return HttpResponse.json(
          {
            statusCode: 400,
            message:
              'Credential definition or connector is not ready for issuance.',
          },
          { status: 400 },
        );
      }
      profile.status = 'published';
      profile.updated_at = new Date().toISOString();
      return HttpResponse.json(profile);
    },
  ),
  http.post(
    `${API_BASE_PATH}/tenants/:id/profiles/issuance/:profileId/deprecate`,
    ({ params }) => {
      const profile = issuanceProfiles.find(
        (item) => item.tenant_id === params.id && item.id === params.profileId,
      );
      if (!profile) return new HttpResponse(null, { status: 404 });
      if (profile.status !== 'published')
        return HttpResponse.json(
          { statusCode: 409, message: 'Issuance profile is not published.' },
          { status: 409 },
        );
      profile.status = 'deprecated';
      profile.updated_at = new Date().toISOString();
      return HttpResponse.json(profile);
    },
  ),
  http.delete(
    `${API_BASE_PATH}/tenants/:id/profiles/issuance/:profileId`,
    ({ params }) => {
      const profile = issuanceProfiles.find(
        (item) => item.tenant_id === params.id && item.id === params.profileId,
      );
      if (!profile) return new HttpResponse(null, { status: 404 });
      if (profile.can_delete !== true)
        return HttpResponse.json(
          {
            statusCode: 409,
            message: 'Profile has been used and must be archived instead.',
          },
          { status: 409 },
        );
      issuanceProfiles = issuanceProfiles.filter((item) => item !== profile);
      return new HttpResponse(null, { status: 204 });
    },
  ),
  // Bare array: mirrors the implemented endpoint. Scoped by tenant like the
  // API, so another tenant's overview never shows Acme's figures.
  http.get(
    `${API_BASE_PATH}/tenants/:id/credential-definitions`,
    ({ params }) =>
      HttpResponse.json(
        credentialDefinitions.filter(
          (definition) =>
            definition.tenant_id === params.id && definition.is_active,
        ),
      ),
  ),
  http.get(
    `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
    ({ params }) => {
      const definition = credentialDefinitions.find(
        (item) =>
          item.tenant_id === params.id &&
          item.id === params.definitionId &&
          item.is_active,
      );
      return definition
        ? HttpResponse.json(definition)
        : new HttpResponse(null, { status: 404 });
    },
  ),
  http.post(
    `${API_BASE_PATH}/tenants/:id/credential-definitions`,
    async ({ params, request }) => {
      const body = (await request.json()) as CreateCredentialDefinitionRequest;
      const connectorId = body.connector_id;
      const connector = mockConnectors.find(
        (item) =>
          item.tenant_id === params.id &&
          item.id === connectorId &&
          item.active,
      );
      if (!connector) {
        return HttpResponse.json(
          {
            message: 'Selected connector is not active for this tenant.',
          },
          { status: 400 },
        );
      }
      const schemaDefinition =
        'definition' in body.schema
          ? body.schema.definition
          : { id: body.schema.id };
      const existing = credentialDefinitions.find(
        (item) =>
          item.tenant_id === params.id &&
          item.is_active &&
          item.name === body.name &&
          item.format === body.options.format,
      );
      if (
        existing &&
        (body.status === 'draft' || existing.status !== 'draft')
      ) {
        return HttpResponse.json(
          {
            message:
              'Credential definition with this name and format already exists for this tenant.',
          },
          { status: 409 },
        );
      }
      const now = new Date().toISOString();
      const isDraft = body.status === 'draft';
      const definition: CredentialDefinition = existing ?? {
        id: crypto.randomUUID(),
        tenant_id: String(params.id),
        name: body.name,
        format: body.options.format,
        schema_definition: schemaDefinition,
        external_id: null,
        issuer: { id: null },
        schema: { id: null },
        cred_def: { id: null },
        connector_id: connector.id,
        connector_type: connector.connector_type,
        registration_state: isDraft ? 'unverified' : 'pending',
        registration_operation_id: null,
        options: body.options,
        version:
          typeof schemaDefinition.version === 'string' &&
          schemaDefinition.version.trim()
            ? schemaDefinition.version
            : typeof schemaDefinition.schema_version === 'string'
              ? schemaDefinition.schema_version
              : '1.0',
        status: isDraft ? 'draft' : 'published',
        metadata: body.metadata,
        is_active: true,
        created_at: now,
        updated_at: now,
      };
      if (existing) {
        existing.status = 'published';
        existing.registration_state = 'pending';
        existing.updated_at = now;
      } else {
        credentialDefinitions.push(definition);
      }
      if (isDraft) return HttpResponse.json(definition, { status: 201 });

      const operationId = crypto.randomUUID();
      definition.registration_operation_id = operationId;
      const operation: CredentialDefinitionRegistrationOperation = {
        id: operationId,
        batch_id: null,
        type: 'credential-definition.register',
        state: 'pending',
        steps: [{ type: 'register', state: 'pending' }],
        created_at: now,
        updated_at: now,
        result: {
          credential_definition_id: definition.id,
          cred_def: { id: null },
        },
      };
      return HttpResponse.json(operation, { status: 202 });
    },
  ),
  http.patch(
    `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
    async ({ params, request }) => {
      const body = (await request.json()) as UpdateCredentialDefinitionRequest;
      const definition = credentialDefinitions.find(
        (item) =>
          item.tenant_id === params.id &&
          item.id === params.definitionId &&
          item.is_active,
      );
      if (!definition) return new HttpResponse(null, { status: 404 });
      const changesSchema =
        body.schema_definition !== undefined || body.connector_id !== undefined;
      if (
        definition.status !== 'draft' &&
        (changesSchema || body.status === 'draft')
      ) {
        return HttpResponse.json(
          { message: 'Only draft credential definitions can be edited.' },
          { status: 400 },
        );
      }
      const connector =
        body.connector_id !== undefined
          ? mockConnectors.find(
              (item) =>
                item.tenant_id === params.id &&
                item.id === body.connector_id &&
                item.active,
            )
          : undefined;
      if (body.connector_id !== undefined && !connector) {
        return HttpResponse.json(
          { message: 'Selected connector is not active for this tenant.' },
          { status: 400 },
        );
      }
      if (
        credentialDefinitions.some(
          (item) =>
            item.tenant_id === params.id &&
            item.is_active &&
            item.id !== definition.id &&
            item.name === (body.name ?? definition.name) &&
            item.format === definition.format,
        )
      ) {
        return HttpResponse.json(
          {
            message:
              'Credential definition with this name and format already exists for this tenant.',
          },
          { status: 409 },
        );
      }
      if (body.name !== undefined) definition.name = body.name;
      if (body.status !== undefined) definition.status = body.status;
      if (body.metadata !== undefined) definition.metadata = body.metadata;
      if (body.schema_definition !== undefined) {
        definition.schema_definition = body.schema_definition;
        if (
          typeof body.schema_definition.version === 'string' &&
          body.schema_definition.version.trim()
        ) {
          definition.version = body.schema_definition.version;
        }
      }
      if (connector) {
        definition.connector_id = connector.id;
        definition.connector_type = connector.connector_type;
      }
      definition.updated_at = new Date().toISOString();
      return HttpResponse.json(definition);
    },
  ),
  http.delete(
    `${API_BASE_PATH}/tenants/:id/credential-definitions/:definitionId`,
    ({ params }) => {
      const definition = credentialDefinitions.find(
        (item) =>
          item.tenant_id === params.id &&
          item.id === params.definitionId &&
          item.is_active,
      );
      if (!definition) return new HttpResponse(null, { status: 404 });
      definition.is_active = false;
      definition.updated_at = new Date().toISOString();
      return new HttpResponse(null, { status: 204 });
    },
  ),
  // Envelope: mirrors the spec shape, so both list shapes stay exercised.
  http.get(`${API_BASE_PATH}/tenants/:id/connectors`, ({ params }) =>
    HttpResponse.json({
      data: mockConnectors.filter(
        (connector) => connector.tenant_id === params.id,
      ),
    }),
  ),
  http.get(
    `${API_BASE_PATH}/tenants/:id/connections`,
    ({ params, request }) => {
      const query = new URL(request.url).searchParams;
      return HttpResponse.json({
        data: connections
          .filter(
            (connection) =>
              connection.tenant_id === params.id &&
              (!query.has('state') || connection.state === query.get('state')),
          )
          .sort(
            (a, b) =>
              (b.created_at ?? '').localeCompare(a.created_at ?? '') ||
              (b.id ?? '').localeCompare(a.id ?? ''),
          ),
        pagination: { next_cursor: null, has_more: false },
      });
    },
  ),
  http.get(
    `${API_BASE_PATH}/tenants/:id/connections/:connectionId`,
    ({ params }) => {
      const connection = connections.find(
        (item) =>
          item.tenant_id === params.id && item.id === params.connectionId,
      );
      return connection
        ? HttpResponse.json(connection)
        : new HttpResponse(null, { status: 404 });
    },
  ),
  http.delete(
    `${API_BASE_PATH}/tenants/:id/connections/:connectionId`,
    ({ params }) => {
      const index = connections.findIndex(
        (item) =>
          item.tenant_id === params.id && item.id === params.connectionId,
      );
      if (index === -1) return new HttpResponse(null, { status: 404 });
      connections.splice(index, 1);
      return new HttpResponse(null, { status: 204 });
    },
  ),
  http.post(
    `${API_BASE_PATH}/tenants/:id/connections`,
    async ({ params, request }) => {
      const body = (await request.json()) as CreateInvitationRequest;
      const tenant = mockTenants.find((item) => item.id === params.id);
      if (!tenant) return new HttpResponse(null, { status: 404 });
      const active = mockConnectors.filter(
        (connector) => connector.tenant_id === params.id && connector.active,
      );
      const selectedId =
        body.connector_id && body.connector_id !== 'default'
          ? body.connector_id
          : tenant.config?.default_connector;
      const connector = selectedId
        ? active.find((item) => item.id === selectedId)
        : active.length === 1
          ? active[0]
          : undefined;
      if (!connector) {
        return HttpResponse.json(
          {
            error: {
              code: 'CONNECTOR_SELECTION_INVALID',
              message:
                'Select an active connector or configure a tenant default.',
            },
          },
          { status: 400 },
        );
      }
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const invitationUrl = `https://wallet.example.test/invite/${id}`;
      const shortInvitationUrl = `${window.location.origin}${API_BASE_PATH}/tenants/${String(params.id)}/invitation-id/${id}`;
      const shortInvitationExpiresAt = new Date(
        Date.now() + 24 * 60 * 60 * 1000,
      ).toISOString();
      connections.push({
        id,
        tenant_id: String(params.id),
        connector_id: connector.id,
        connector_type: connector.connector_type,
        protocol: 'didcomm-v1',
        state: 'invited',
        metadata: {
          ...body.metadata,
          invitationId: id,
          invitationUrl,
          shortInvitationUrl,
          shortInvitationExpiresAt,
          multiUse: body.metadata?.multiUse === true,
        },
        created_at: now,
        updated_at: now,
      });
      return HttpResponse.json({
        id: crypto.randomUUID(),
        batch_id: null,
        type: 'connection.create',
        state: 'completed',
        steps: [],
        created_at: now,
        updated_at: now,
        result: {
          connection_id: id,
          invitation_url: invitationUrl,
          short_invitation_url: shortInvitationUrl,
          short_invitation_expires_at: shortInvitationExpiresAt,
        },
      });
    },
  ),
  http.get(`${API_BASE_PATH}/tenants/:id/invitation-id/:code`, ({ params }) => {
    const invitation = connections.find(
      (connection) =>
        connection.tenant_id === params.id &&
        connection.metadata?.invitationId === params.code,
    );
    if (!invitation) return new HttpResponse(null, { status: 404 });
    const expiresAt = invitation.metadata?.shortInvitationExpiresAt;
    if (typeof expiresAt !== 'string' || Date.parse(expiresAt) <= Date.now()) {
      return new HttpResponse(null, { status: 410 });
    }
    return HttpResponse.json(
      {
        '@id': params.code,
        '@type': 'https://didcomm.org/out-of-band/1.1/invitation',
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }),
  // Envelope, scoped by tenant like the API. Mutations answer statically;
  // tests that need a body or a conflict override them.
  http.get(`${API_BASE_PATH}/tenants/:id/users`, ({ params }) =>
    HttpResponse.json({
      data: mockTenantUsers.filter((u) => u.tenant_id === params.id),
      pagination: { next_cursor: null, has_more: false },
      self_actions_allowed: false,
    }),
  ),
  http.post(
    `${API_BASE_PATH}/tenants/:id/users`,
    async ({ params, request }) => {
      const body = (await request.json()) as Pick<TenantUser, 'email' | 'role'>;
      return HttpResponse.json(
        {
          id: crypto.randomUUID(),
          tenant_id: String(params.id),
          email: body.email,
          display_name: null,
          role: body.role,
          status: 'invited',
          created_at: new Date().toISOString(),
        } satisfies TenantUser,
        { status: 201 },
      );
    },
  ),
  http.patch(
    `${API_BASE_PATH}/tenants/:id/users/:userId`,
    async ({ params, request }) => {
      const existing = mockTenantUsers.find((u) => u.id === params.userId);
      if (!existing) return new HttpResponse(null, { status: 404 });
      const body = (await request.json()) as Partial<TenantUser>;
      return HttpResponse.json({ ...existing, ...body });
    },
  ),
  http.delete(
    `${API_BASE_PATH}/tenants/:id/users/:userId`,
    () => new HttpResponse(null, { status: 204 }),
  ),
  http.get(`${API_BASE_PATH}/tenants/:id/roles`, () =>
    HttpResponse.json({ data: mockTenantRoles }),
  ),
  // Same fixture the mock auth client serves, so the two stay in lockstep.
  http.get(`${API_BASE_PATH}/auth/tenants`, () =>
    HttpResponse.json(MOCK_AUTH_TENANTS),
  ),
  http.post(`${API_BASE_PATH}/auth/switch-tenant`, async ({ request }) => {
    const body = (await request.json()) as { tenant_id?: string };
    const membership = MOCK_AUTH_TENANTS.find(
      (tenant) => tenant.id === body.tenant_id,
    );

    // Mirror the API: a known membership in a non-active tenant is refused.
    if (membership && membership.status !== 'active') {
      return HttpResponse.json(
        {
          error: {
            code: 'TENANT_NOT_ACTIVE',
            message: `Tenant is ${membership.status} and cannot perform this action`,
            tenant_status: membership.status,
          },
        },
        { status: 403 },
      );
    }

    return HttpResponse.json({
      access_token: mockSwitchedAccessToken(body.tenant_id),
      refresh_token: 'mock-refresh',
      token_type: 'Bearer',
      expires_in: 300,
    });
  }),
];
