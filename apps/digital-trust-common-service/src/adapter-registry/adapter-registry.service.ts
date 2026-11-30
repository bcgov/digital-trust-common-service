import {
  AgentAdapter,
  ConnectorContext,
  ConnectorSelectionAmbiguousError,
  ConnectorSelectionInvalidError,
  ConnectorUnavailableError,
  CredentialFormat,
  FormatNotSupportedError,
  ConnectorType as PortConnectorType,
} from '@app/credential-ports';
import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { EncryptionService } from '../common/crypto/encryption.service';
import { BusinessMetricsService } from '../common/telemetry/business-metrics.service';
import { ConnectorType } from '../connection/connection.entity';
import { Connector } from '../connector/connector.entity';
import { ConnectorService } from '../connector/connector.service';
import { TenantService } from '../tenant/tenant.service';

import { ResolveOptions, ResolvedAdapter } from './adapter-registry.types';
import { instrumentAdapter } from './instrumented-adapter';

/**
 * Maps the `connector_type` stored on entities onto the port-layer enum. The
 * two enums carry identical string values but are distinct TypeScript types.
 * Returns undefined for a value the port layer does not know.
 */
export function toPortConnectorType(
  connectorType: ConnectorType,
): PortConnectorType | undefined {
  const candidate: string = connectorType;

  return Object.values(PortConnectorType).find(
    (value) => (value as string) === candidate,
  );
}

/**
 * Runtime registry mapping a connector type to the adapter that implements it,
 * plus the resolution logic that picks an adapter for a given tenant.
 *
 * Resolution order:
 *   1. platform-admin `adapterOverride` (gated by `ADAPTER_OVERRIDE_ENABLED`)
 *   2. explicit `connectorId` (e.g. an issuance profile's connector)
 *   3. `tenant.config.default_connector`
 *   4. the tenant's single active connector
 */
@Injectable()
export class AdapterRegistry {
  private readonly logger = new Logger(AdapterRegistry.name);

  private readonly adapters = new Map<PortConnectorType, AgentAdapter>();

  public constructor(
    private readonly tenantService: TenantService,
    private readonly connectorCredentialService: ConnectorService,
    private readonly configService: ConfigService,
    private readonly encryptionService: EncryptionService,
    private readonly businessMetrics: BusinessMetricsService,
  ) {}

  /**
   * Called by adapter modules at startup. The key comes from the adapter's own
   * `connectorType` rather than a separate argument, so an adapter cannot be
   * filed under a type it does not implement.
   *
   * What is stored is the adapter wrapped for metrics, not the adapter itself:
   * every consumer goes through `resolve()` or `getByConnectorType()`, so
   * instrumenting once here covers all of them and leaves no path that reaches
   * an agent uncounted.
   *
   * Both failures here are startup misconfiguration and throw rather than
   * degrade: a duplicate would silently replace a working adapter, and an
   * adapter with no formats would resolve to an undefined primary format on
   * the first request instead of at boot.
   */
  public register(adapter: AgentAdapter): void {
    const connectorType = adapter.connectorType;

    if (this.adapters.has(connectorType)) {
      throw new Error(
        `An adapter is already registered for connector type '${connectorType}'`,
      );
    }

    if (adapter.supportedFormats.length === 0) {
      throw new Error(
        `Adapter for connector type '${connectorType}' declares no supported formats`,
      );
    }

    this.adapters.set(
      connectorType,
      instrumentAdapter(adapter, this.businessMetrics),
    );
    this.logger.log(`Registered adapter for connector type '${connectorType}'`);
  }

  public getByConnectorType(connectorType: PortConnectorType): AgentAdapter {
    const adapter = this.adapters.get(connectorType);

    if (!adapter) {
      throw new ConnectorUnavailableError(
        `No adapter is registered for connector type '${connectorType}'`,
        { connectorType },
      );
    }

    return adapter;
  }

  public list(): PortConnectorType[] {
    return [...this.adapters.keys()];
  }

  /** Clears all registrations. Test seam only. */
  public reset(): void {
    this.adapters.clear();
  }

  public async resolve(
    tenantId: string,
    format?: CredentialFormat,
    options: ResolveOptions = {},
  ): Promise<ResolvedAdapter> {
    const override = this.resolveOverride(options);

    // Check registration before touching the database: an override naming an
    // unregistered connector can never succeed, so fail without a round trip.
    if (override) {
      const adapter = this.getByConnectorType(override);
      const connector = await this.findSoleActiveConnector(tenantId, override);

      return {
        adapter,
        connector,
        context: this.buildContext(connector),
        format: this.selectFormat(adapter, format),
      };
    }

    const connector = await this.findConnector(
      tenantId,
      options.connectorId,
      options.connectorType,
      options.callerSelectedConnector === true,
    );
    const connectorType = toPortConnectorType(connector.connectorType);

    if (!connectorType) {
      throw new ConnectorUnavailableError(
        `Unknown connector type '${connector.connectorType}'`,
        { tenantId, connectorId: connector.id },
      );
    }

    const adapter = this.getByConnectorType(connectorType);

    return {
      adapter,
      connector,
      context: this.buildContext(connector),
      format: this.selectFormat(adapter, format),
    };
  }

  /**
   * Decrypts the connector's stored credentials into the untyped bag the
   * port layer expects. Adapters never resolve a connector or decrypt
   * credentials themselves — every port method call is addressed through
   * this context instead, per `ConnectorContext`'s contract.
   */
  private buildContext(connector: Connector): ConnectorContext {
    const credentials = this.encryptionService.decrypt<Record<string, unknown>>(
      connector.credentialsEncrypted,
      connector.keyVersion,
    );

    return {
      connectorId: connector.id,
      tenantId: connector.tenantId,
      endpointUrl: connector.endpointUrl,
      credentials,
    };
  }

  /**
   * Returns the overridden connector type, or undefined when no override was
   * requested. Rejects rather than ignoring a disallowed override — silently
   * dropping it would hide a privilege failure from the caller.
   */
  private resolveOverride(
    options: ResolveOptions,
  ): PortConnectorType | undefined {
    if (!options.adapterOverride) {
      return undefined;
    }

    if (!this.overrideEnabled()) {
      throw new ForbiddenException('Adapter override is disabled');
    }

    if (!options.isPlatformAdmin) {
      throw new ForbiddenException(
        'Adapter override requires the platform-admin role',
      );
    }

    return options.adapterOverride;
  }

  /**
   * Read and coerce the gate once. ConfigService yields the raw string from the
   * environment but a boolean when set programmatically, so both are accepted;
   * anything else is off.
   */
  private overrideEnabled(): boolean {
    const configured = this.configService.get<boolean | string>(
      'ADAPTER_OVERRIDE_ENABLED',
    );

    return configured === true || configured === 'true';
  }

  private async findConnector(
    tenantId: string,
    connectorId?: string,
    connectorType?: PortConnectorType,
    callerSelected = false,
  ): Promise<Connector> {
    const explicitId =
      connectorId ?? (await this.readDefaultConnector(tenantId));

    if (!explicitId) {
      return await this.findSoleActiveConnector(tenantId, connectorType);
    }

    // Selected from the tenant's own connectors rather than fetched by id.
    // findById() is the HTTP-caller entry point: it demands an AuthContext and
    // answers "not found" without one, which no internal caller can satisfy.
    // Scoping the query by tenant also makes isolation structural — another
    // tenant's connector is simply not in the list to be picked.
    const connector = (
      await this.connectorCredentialService.findByTenant(tenantId)
    ).find((candidate) => candidate.id === explicitId);

    // One generic error for missing, inactive, and cross-tenant selections so
    // the response never confirms another tenant's connector exists.
    if (
      callerSelected &&
      connectorId !== undefined &&
      (!connector || !connector.active)
    ) {
      throw new ConnectorSelectionInvalidError();
    }

    if (!connector) {
      throw new ConnectorUnavailableError(
        `Connector '${explicitId}' was not found for tenant '${tenantId}'`,
        { tenantId, connectorId: explicitId },
      );
    }

    if (!connector.active) {
      throw new ConnectorUnavailableError(
        `Connector '${explicitId}' is not active`,
        { tenantId, connectorId: explicitId },
      );
    }

    return connector;
  }

  private async readDefaultConnector(
    tenantId: string,
  ): Promise<string | undefined> {
    const tenant = await this.tenantService.findById(tenantId);
    const configured = tenant.config?.default_connector;

    return typeof configured === 'string' && configured.length > 0
      ? configured
      : undefined;
  }

  /**
   * Picks the tenant's only active connector, optionally narrowed to one
   * connector type. Ambiguity is an error rather than a pick: guessing which
   * connector a tenant meant could issue a credential from the wrong agent,
   * and nothing about that failure is visible afterwards.
   */
  private async findSoleActiveConnector(
    tenantId: string,
    connectorType?: PortConnectorType,
  ): Promise<Connector> {
    const connectors = (
      await this.connectorCredentialService.findByTenant(tenantId)
    ).filter(
      (candidate) =>
        candidate.active &&
        (!connectorType ||
          toPortConnectorType(candidate.connectorType) === connectorType),
    );

    if (connectors.length === 0) {
      throw new ConnectorUnavailableError(
        `Tenant '${tenantId}' has no active connector${
          connectorType ? ` of type '${connectorType}'` : ''
        }`,
        { tenantId, connectorType },
      );
    }

    if (connectors.length > 1) {
      // The cause differs by path: filtered means several connectors share the
      // requested type, unfiltered means the tenant has no default configured.
      throw new ConnectorSelectionAmbiguousError(
        connectorType
          ? `Multiple active connectors of type '${connectorType}' are configured; select a connector explicitly.`
          : 'Multiple active connectors are configured; set default_connector or select a connector explicitly.',
        { tenantId, connectorType, connectorCount: connectors.length },
      );
    }

    return connectors[0];
  }

  private selectFormat(
    adapter: AgentAdapter,
    format?: CredentialFormat,
  ): CredentialFormat {
    if (!format) {
      return adapter.supportedFormats[0];
    }

    if (!adapter.supportedFormats.includes(format)) {
      throw new FormatNotSupportedError(format, {
        connectorType: adapter.connectorType,
        supportedFormats: [...adapter.supportedFormats],
      });
    }

    return format;
  }
}
