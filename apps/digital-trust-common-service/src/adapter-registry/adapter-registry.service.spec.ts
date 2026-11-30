import {
  ConnectorSelectionAmbiguousError,
  ConnectorSelectionInvalidError,
  ConnectorUnavailableError,
  CredentialFormat,
  FormatNotSupportedError,
  MockAdapter,
  ConnectorType as PortConnectorType,
} from '@app/credential-ports';
import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';

import { EncryptionService } from '../common/crypto/encryption.service';
import { BusinessMetricsService } from '../common/telemetry/business-metrics.service';
import { ConnectorType } from '../connection/connection.entity';
import { Connector } from '../connector/connector.entity';
import { ConnectorService } from '../connector/connector.service';
import { Tenant } from '../tenant/tenant.entity';
import { TenantService } from '../tenant/tenant.service';

import { AdapterRegistry } from './adapter-registry.service';
import { unwrapAdapter } from './instrumented-adapter';

const TENANT_A = '11111111-1111-1111-1111-111111111111';
const TENANT_B = '22222222-2222-2222-2222-222222222222';
const CONNECTOR_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CONNECTOR_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

function buildTenant(config: Record<string, unknown> = {}): Tenant {
  return { id: TENANT_A, config } as Tenant;
}

function buildConnector(overrides: Partial<Connector> = {}) {
  return {
    id: CONNECTOR_A,
    tenantId: TENANT_A,
    connectorType: ConnectorType.TRACTION,
    endpointUrl: 'https://traction.example.com',
    credentialsEncrypted: Buffer.from('ciphertext'),
    keyVersion: 1,
    active: true,
    ...overrides,
  } as Connector;
}

describe('AdapterRegistry', () => {
  let registry: AdapterRegistry;
  let tenantService: { findById: jest.Mock };
  let connectorService: { findByTenant: jest.Mock };
  let configService: { get: jest.Mock };
  let encryptionService: { decrypt: jest.Mock };
  let adapter: MockAdapter;
  let businessMetrics: { recordAdapterCall: jest.Mock };

  beforeEach(async () => {
    tenantService = { findById: jest.fn() };
    businessMetrics = { recordAdapterCall: jest.fn() };
    connectorService = { findByTenant: jest.fn() };
    configService = { get: jest.fn().mockReturnValue(undefined) };
    encryptionService = {
      decrypt: jest.fn().mockReturnValue({ apiKey: 'secret' }),
    };
    adapter = new MockAdapter({
      connectorType: PortConnectorType.Traction,
      supportedFormats: [CredentialFormat.AnonCreds],
    });

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        AdapterRegistry,
        { provide: TenantService, useValue: tenantService },
        { provide: ConnectorService, useValue: connectorService },
        { provide: ConfigService, useValue: configService },
        { provide: EncryptionService, useValue: encryptionService },
        { provide: BusinessMetricsService, useValue: businessMetrics },
      ],
    }).compile();

    registry = moduleRef.get(AdapterRegistry);
  });

  describe('register', () => {
    it('should return a registered adapter by connector type', () => {
      registry.register(adapter);

      expect(
        unwrapAdapter(registry.getByConnectorType(PortConnectorType.Traction)),
      ).toBe(adapter);
    });

    it('should throw when the same connector type is registered twice', () => {
      registry.register(adapter);

      expect(() => registry.register(adapter)).toThrow(/already registered/i);
    });

    it('should throw ConnectorUnavailableError for an unregistered connector type', () => {
      expect(() =>
        registry.getByConnectorType(PortConnectorType.Credo),
      ).toThrow(ConnectorUnavailableError);
    });

    it('should list registered connector types', () => {
      registry.register(adapter);

      expect(registry.list()).toEqual([PortConnectorType.Traction]);
    });

    it('should key the map on the adapter own connector type', () => {
      const credo = new MockAdapter({
        connectorType: PortConnectorType.Credo,
        supportedFormats: [CredentialFormat.SdJwtVc],
      });

      registry.register(credo);

      // The key cannot disagree with the adapter, because there is no second
      // argument to disagree with.
      expect(
        unwrapAdapter(registry.getByConnectorType(PortConnectorType.Credo)),
      ).toBe(credo);
      expect(() =>
        registry.getByConnectorType(PortConnectorType.Traction),
      ).toThrow(ConnectorUnavailableError);
    });

    it('should reject an adapter declaring no supported formats', () => {
      // Only reachable from untyped callers; the tuple type blocks it at
      // compile time. Rejecting at startup beats an undefined primary format
      // surfacing on the first request.
      const formatless = {
        connectorType: PortConnectorType.Credo,
        supportedFormats: [],
      } as unknown as MockAdapter;

      expect(() => registry.register(formatless)).toThrow(
        /no supported formats/i,
      );
      expect(registry.list()).toEqual([]);
    });
  });

  describe('instrumentation', () => {
    // The registry is the only place adapters are handed out, so wrapping on
    // register is what makes adapter.calls cover every consumer. Asserting the
    // recorded call — not just that something came back — is what keeps a
    // revert of the wrapping from passing silently.
    it('should count a port call made through a registered adapter', async () => {
      registry.register(adapter);

      await registry
        .getByConnectorType(PortConnectorType.Traction)
        .list({} as never, {});

      expect(businessMetrics.recordAdapterCall).toHaveBeenCalledWith(
        PortConnectorType.Traction,
        'list',
        'success',
      );
    });

    it('should hand out the instrumented adapter rather than the raw one', () => {
      registry.register(adapter);

      expect(registry.getByConnectorType(PortConnectorType.Traction)).not.toBe(
        adapter,
      );
    });
  });

  describe('format resolution', () => {
    beforeEach(() => {
      registry.register(adapter);
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: CONNECTOR_A }),
      );
      connectorService.findByTenant.mockResolvedValue([buildConnector()]);
    });

    it("should fall back to the connector's primary format when omitted", async () => {
      const resolved = await registry.resolve(TENANT_A);

      expect(resolved.format).toBe(CredentialFormat.AnonCreds);
      expect(unwrapAdapter(resolved.adapter)).toBe(adapter);
    });

    it('builds a ConnectorContext from the decrypted connector credentials', async () => {
      const resolved = await registry.resolve(TENANT_A);

      expect(encryptionService.decrypt).toHaveBeenCalledWith(
        resolved.connector.credentialsEncrypted,
        resolved.connector.keyVersion,
      );
      expect(resolved.context).toEqual({
        connectorId: CONNECTOR_A,
        tenantId: TENANT_A,
        endpointUrl: 'https://traction.example.com',
        credentials: { apiKey: 'secret' },
      });
    });

    it('should resolve a supported format', async () => {
      const resolved = await registry.resolve(
        TENANT_A,
        CredentialFormat.AnonCreds,
      );

      expect(resolved.format).toBe(CredentialFormat.AnonCreds);
    });

    it('should throw FormatNotSupportedError for an unsupported format', async () => {
      await expect(
        registry.resolve(TENANT_A, CredentialFormat.SdJwtVc),
      ).rejects.toMatchObject({
        code: 'FORMAT_NOT_SUPPORTED',
        context: { format: CredentialFormat.SdJwtVc },
      });

      await expect(
        registry.resolve(TENANT_A, CredentialFormat.SdJwtVc),
      ).rejects.toBeInstanceOf(FormatNotSupportedError);
    });
  });

  describe('tenant connector resolution', () => {
    beforeEach(() => {
      registry.register(adapter);
    });

    it('should resolve via tenant.config.default_connector', async () => {
      const connector = buildConnector();
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: CONNECTOR_A }),
      );
      connectorService.findByTenant.mockResolvedValue([connector]);

      const resolved = await registry.resolve(TENANT_A);

      expect(connectorService.findByTenant).toHaveBeenCalledWith(TENANT_A);
      expect(resolved.connector).toBe(connector);
      expect(unwrapAdapter(resolved.adapter)).toBe(adapter);
    });

    it('should refuse a default_connector owned by another tenant', async () => {
      // Tenant A's config names a connector that exists, but belongs to B.
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: CONNECTOR_B }),
      );
      // The lookup is tenant-scoped, so B's connector is never a candidate.
      connectorService.findByTenant.mockResolvedValue([
        buildConnector({ id: CONNECTOR_A, tenantId: TENANT_A }),
      ]);

      await expect(registry.resolve(TENANT_A)).rejects.toBeInstanceOf(
        ConnectorUnavailableError,
      );
      expect(connectorService.findByTenant).toHaveBeenCalledWith(TENANT_A);
      expect(connectorService.findByTenant).not.toHaveBeenCalledWith(TENANT_B);
    });

    it('should refuse an inactive connector', async () => {
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: CONNECTOR_A }),
      );
      connectorService.findByTenant.mockResolvedValue([
        buildConnector({ active: false }),
      ]);

      await expect(registry.resolve(TENANT_A)).rejects.toBeInstanceOf(
        ConnectorUnavailableError,
      );
    });

    it('should treat a missing default_connector record as unavailable', async () => {
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: CONNECTOR_A }),
      );
      connectorService.findByTenant.mockResolvedValue([]);

      await expect(registry.resolve(TENANT_A)).rejects.toBeInstanceOf(
        ConnectorUnavailableError,
      );
    });

    it('should propagate an infrastructure failure instead of reporting it as unavailable', async () => {
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: CONNECTOR_A }),
      );
      const outage = new Error('read ECONNRESET');
      connectorService.findByTenant.mockRejectedValue(outage);

      // Reporting a database outage as "connector not found" sends whoever is
      // on call after a config problem that does not exist.
      await expect(registry.resolve(TENANT_A)).rejects.toBe(outage);
    });

    it('should fall back to the single active connector when no default is set', async () => {
      const connector = buildConnector();
      tenantService.findById.mockResolvedValue(buildTenant());
      connectorService.findByTenant.mockResolvedValue([
        connector,
        buildConnector({ id: 'other', active: false }),
      ]);

      const resolved = await registry.resolve(TENANT_A);

      expect(resolved.connector).toBe(connector);
    });

    it('should throw when the tenant has no active connector', async () => {
      tenantService.findById.mockResolvedValue(buildTenant());
      connectorService.findByTenant.mockResolvedValue([]);

      await expect(registry.resolve(TENANT_A)).rejects.toBeInstanceOf(
        ConnectorUnavailableError,
      );
    });

    it('should throw when the fallback is ambiguous', async () => {
      tenantService.findById.mockResolvedValue(buildTenant());
      connectorService.findByTenant.mockResolvedValue([
        buildConnector(),
        buildConnector({ id: 'second', connectorType: ConnectorType.CREDO }),
      ]);

      await expect(registry.resolve(TENANT_A)).rejects.toMatchObject({
        code: 'CONNECTOR_SELECTION_AMBIGUOUS',
        message: expect.stringContaining('set default_connector'),
        context: expect.objectContaining({ connectorCount: 2 }),
      });
    });

    it('should treat a malformed default_connector as absent', async () => {
      const connector = buildConnector();
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: 42 }),
      );
      connectorService.findByTenant.mockResolvedValue([connector]);

      const resolved = await registry.resolve(TENANT_A);

      expect(tenantService.findById).toHaveBeenCalledWith(TENANT_A);
      expect(resolved.connector).toBe(connector);
    });

    it('should throw when no adapter is registered for the connector type', async () => {
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: CONNECTOR_A }),
      );
      connectorService.findByTenant.mockResolvedValue([
        buildConnector({ connectorType: ConnectorType.CREDO }),
      ]);

      await expect(registry.resolve(TENANT_A)).rejects.toBeInstanceOf(
        ConnectorUnavailableError,
      );
    });

    it('should honour an explicit connectorId over the tenant default', async () => {
      const connector = buildConnector({ id: 'explicit' });
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: CONNECTOR_A }),
      );
      connectorService.findByTenant.mockResolvedValue([
        buildConnector(),
        connector,
      ]);

      const resolved = await registry.resolve(TENANT_A, undefined, {
        connectorId: 'explicit',
      });

      expect(resolved.connector).toBe(connector);
    });

    it.each([
      ['missing', [buildConnector()]],
      [
        'inactive',
        [buildConnector(), buildConnector({ id: CONNECTOR_B, active: false })],
      ],
    ])(
      'reports a caller-selected %s connector as an invalid selection',
      async (_label, connectors) => {
        connectorService.findByTenant.mockResolvedValue(connectors);

        await expect(
          registry.resolve(TENANT_A, undefined, {
            connectorId: CONNECTOR_B,
            callerSelectedConnector: true,
          }),
        ).rejects.toBeInstanceOf(ConnectorSelectionInvalidError);
        expect(connectorService.findByTenant).toHaveBeenCalledWith(TENANT_A);
        expect(tenantService.findById).not.toHaveBeenCalled();
        expect(encryptionService.decrypt).not.toHaveBeenCalled();
      },
    );

    it('keeps a stored connectorId that no longer resolves as unavailable', async () => {
      connectorService.findByTenant.mockResolvedValue([buildConnector()]);

      await expect(
        registry.resolve(TENANT_A, undefined, { connectorId: CONNECTOR_B }),
      ).rejects.toBeInstanceOf(ConnectorUnavailableError);
    });
  });

  describe('platform-admin adapter override', () => {
    let credoAdapter: MockAdapter;

    beforeEach(() => {
      credoAdapter = new MockAdapter({
        connectorType: PortConnectorType.Credo,
        supportedFormats: [CredentialFormat.SdJwtVc],
      });
      registry.register(adapter);
      registry.register(credoAdapter);
      tenantService.findById.mockResolvedValue(
        buildTenant({ default_connector: CONNECTOR_A }),
      );
    });

    it('should use the override when enabled and the caller is platform-admin', async () => {
      configService.get.mockReturnValue(true);
      const credoConnector = buildConnector({
        id: 'credo-connector',
        connectorType: ConnectorType.CREDO,
      });
      connectorService.findByTenant.mockResolvedValue([credoConnector]);

      const resolved = await registry.resolve(TENANT_A, undefined, {
        adapterOverride: PortConnectorType.Credo,
        isPlatformAdmin: true,
      });

      expect(unwrapAdapter(resolved.adapter)).toBe(credoAdapter);
      expect(resolved.connector).toBe(credoConnector);
      expect(resolved.format).toBe(CredentialFormat.SdJwtVc);
    });

    it('should blame the connector type, not tenant config, when the override is ambiguous', async () => {
      configService.get.mockReturnValue(true);
      connectorService.findByTenant.mockResolvedValue([
        buildConnector({ id: 'credo-1', connectorType: ConnectorType.CREDO }),
        buildConnector({ id: 'credo-2', connectorType: ConnectorType.CREDO }),
      ]);

      await expect(
        registry.resolve(TENANT_A, undefined, {
          adapterOverride: PortConnectorType.Credo,
          isPlatformAdmin: true,
        }),
      ).rejects.toBeInstanceOf(ConnectorSelectionAmbiguousError);
    });

    it('should reject the override when the feature flag is off', async () => {
      configService.get.mockReturnValue(false);

      await expect(
        registry.resolve(TENANT_A, undefined, {
          adapterOverride: PortConnectorType.Credo,
          isPlatformAdmin: true,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should reject the override for a non-platform-admin caller', async () => {
      configService.get.mockReturnValue(true);

      await expect(
        registry.resolve(TENANT_A, undefined, {
          adapterOverride: PortConnectorType.Credo,
          isPlatformAdmin: false,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should throw ConnectorUnavailableError when the override names an unregistered connector', async () => {
      configService.get.mockReturnValue(true);
      registry.reset();
      registry.register(adapter);

      await expect(
        registry.resolve(TENANT_A, undefined, {
          adapterOverride: PortConnectorType.Credo,
          isPlatformAdmin: true,
        }),
      ).rejects.toBeInstanceOf(ConnectorUnavailableError);
    });
  });
});
