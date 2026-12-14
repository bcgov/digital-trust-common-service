import { APP_JWT_BEARER_SCHEME } from '@app/auth/constants/app-jwt-bearer.constants';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DocumentBuilder,
  OpenAPIObject,
  PathItemObject,
  PathsObject,
  SwaggerDocumentOptions,
  SwaggerModule,
} from '@nestjs/swagger';
import { Response } from 'express';

import { API_BASE_PATH } from '../common/constants/api-version.constants';

const FULL_DOC_TITLE = 'Digital Credential Common Service API';

/**
 * Description shared by the full-documentation `DocumentBuilder` instances
 * (UI and JSON-only paths). Kept as a single constant so the two builders
 * cannot drift out of sync. `${API_BASE_PATH}` is interpolated so the stated
 * base path always tracks the API version constants.
 */
const FULL_DOC_DESCRIPTION =
  'A comprehensive API for managing Digital Credential Common Service models. Provides functionality for credential lifecycle management, schema validation, and multi-tenant support. ' +
  `All business routes are served under the versioned base path ${API_BASE_PATH}; the OpenAPI document version below (1.0) is this document's own revision, distinct from the URL version segment.`;

const FULL_DOC_VERSION = '1.0';

function addOidcTokenEndpoint(document: OpenAPIObject): OpenAPIObject {
  document.components ??= {};
  document.components.securitySchemes ??= {};
  document.components.securitySchemes.oidcClientBasic = {
    type: 'http',
    scheme: 'basic',
    description:
      'API client ID and secret for the client_credentials grant. Use only on a trusted connection.',
  };
  document.paths['/oidc/token'] = {
    post: {
      tags: ['OIDC'],
      summary: 'Obtain an API client access token',
      description:
        'Authenticate with the API client ID and secret using HTTP Basic authentication. Copy the returned access token into the bearer authorization for API requests.',
      security: [{ oidcClientBasic: [] }],
      requestBody: {
        required: true,
        content: {
          'application/x-www-form-urlencoded': {
            schema: {
              type: 'object',
              required: ['grant_type'],
              properties: {
                grant_type: {
                  type: 'string',
                  enum: ['client_credentials'],
                  default: 'client_credentials',
                },
                scope: {
                  type: 'string',
                  description: 'Space-separated scopes granted to the client.',
                },
              },
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Access token issued.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  access_token: { type: 'string' },
                  token_type: { type: 'string' },
                  expires_in: { type: 'integer' },
                  scope: { type: 'string' },
                },
              },
            },
          },
        },
        '400': { description: 'Invalid token request or scope.' },
        '401': { description: 'Invalid client credentials.' },
      },
    },
  };
  return document;
}

const HTTP_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

const SCHEMA_REF_PREFIX = '#/components/schemas/';

/**
 * Tags come only from `@ApiTags`. Otherwise Nest tags every route of a
 * controller without a class-level `@ApiTags` with the class name, adding a
 * stray `Tenant` tag to TenantController's per-route tags.
 */
const DOCUMENT_OPTIONS: SwaggerDocumentOptions = { autoTagControllers: false };

/**
 * Keeps the operations carrying one of the audience's tags. A shared
 * operation keeps only this audience's tags so it is listed once, and
 * schemas the remaining operations no longer reach are dropped.
 */
function filterDocumentByTags(
  document: OpenAPIObject,
  tags: ReadonlySet<string>,
): OpenAPIObject {
  const paths: PathsObject = {};

  for (const [path, pathItem] of Object.entries(document.paths)) {
    const filtered: PathItemObject = { ...pathItem };
    let operationCount = 0;

    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!operation) {
        continue;
      }

      const audienceTags = (operation.tags ?? []).filter((tag) =>
        tags.has(tag),
      );
      if (audienceTags.length === 0) {
        delete filtered[method];
        continue;
      }

      filtered[method] = { ...operation, tags: audienceTags };
      operationCount += 1;
    }

    if (operationCount > 0) {
      paths[path] = filtered;
    }
  }

  return pruneUnreachableSchemas({ ...document, paths });
}

/**
 * Drops component schemas that no operation references, directly or through
 * other schemas. Any string with the schema prefix counts as a reference,
 * which covers `$ref` and `discriminator.mapping` values.
 */
function pruneUnreachableSchemas(document: OpenAPIObject): OpenAPIObject {
  const schemas = document.components?.schemas;
  if (!schemas) {
    return document;
  }

  const reachable = new Set<string>();
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      if (!node.startsWith(SCHEMA_REF_PREFIX)) {
        return;
      }
      const name = node.slice(SCHEMA_REF_PREFIX.length);
      if (!reachable.has(name)) {
        reachable.add(name);
        visit(schemas[name]);
      }
      return;
    }
    if (typeof node === 'object' && node !== null) {
      Object.values(node).forEach(visit);
    }
  };
  visit(document.paths);

  return {
    ...document,
    components: {
      ...document.components,
      schemas: Object.fromEntries(
        Object.entries(schemas).filter(([name]) => reachable.has(name)),
      ),
    },
  };
}

function createAudienceDocument(
  app: INestApplication,
  config: Omit<OpenAPIObject, 'paths'>,
  tags: readonly string[],
): OpenAPIObject {
  return addOidcTokenEndpoint(
    filterDocumentByTags(
      SwaggerModule.createDocument(app, config, DOCUMENT_OPTIONS),
      new Set(tags),
    ),
  );
}

/**
 * Audience documents select operations by tag rather than by module, so a
 * module serving several audiences can be split per route. Tag names follow
 * docs/openapi.yaml, where Webhooks, Events and Discovery are designed but not
 * built yet. Operations tagged only App, Health or OIDC stay in the full
 * document; a controller with none of these tags is in no audience document.
 */
const swaggerApps = [
  {
    name: 'tenant',
    title: 'Tenant API',
    description:
      'API endpoints tenant administrators use to manage their tenant: settings, users, roles and scopes, connectors, credential definitions, profiles, API clients, and audit logs',
    version: '1.0',
    tags: [
      'Auth',
      'Tenant Settings',
      'Tenant Users',
      'Connectors',
      'Credential Definitions',
      'Issuance Profiles',
      'Verification Profiles',
      'Clients',
      'Webhooks',
      'Audit Logs',
      'Events',
      'Webhook Ingestion',
    ],
  },
  {
    name: 'dc',
    title: 'Digital Credential Operations API',
    description: 'API endpoints for Digital Credential operations',
    version: '1.0',
    tags: [
      'Credentials',
      'Presentations',
      'Connections',
      'Operations',
      'Discovery',
    ],
  },
  {
    name: 'admin',
    title: 'Platform Administration API',
    description:
      'Cross-tenant platform administration endpoints for platform operators and internal tooling',
    version: '1.0',
    tags: ['Tenants', 'Admin', 'Webhook Ingestion'],
  },
];

function addAppJwtBearerAuth(configBuilder: DocumentBuilder): DocumentBuilder {
  return configBuilder.addBearerAuth(
    {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description:
        'App-issued access token from POST /oidc/token (client_credentials or user login)',
    },
    APP_JWT_BEARER_SCHEME,
  );
}

function buildDocumentConfig(
  title: string,
  description: string,
  version: string,
  options: {
    includeAppJwtBearerAuth?: boolean;
  } = {},
): ReturnType<DocumentBuilder['build']> {
  let configBuilder = new DocumentBuilder()
    .setTitle(title)
    .setDescription(description)
    .setVersion(version);

  if (options.includeAppJwtBearerAuth) {
    configBuilder = addAppJwtBearerAuth(configBuilder);
  }

  return configBuilder.build();
}

export class SwaggerService {
  /**
   * Setup Swagger documentation for the application
   */
  public static setupSwagger(
    app: INestApplication,
    configService: ConfigService,
  ): void {
    const swaggerEnabled: boolean =
      configService.get<string>('SWAGGER_ENABLED', 'true') === 'true';
    const swaggerJsonEnabled: boolean =
      configService.get<string>('SWAGGER_JSON_ENABLED', 'true') === 'true';

    // If JSON-only mode is enabled, setup only JSON endpoints
    if (swaggerJsonEnabled && !swaggerEnabled) {
      this.setupJsonEndpoints(app);
      return;
    }

    // If Swagger is disabled and JSON-only is not enabled, skip setup
    if (!swaggerEnabled) {
      return;
    }

    // Full setup: UI + JSON endpoints
    this.setupFullDocumentation(app);
    for (const swaggerApp of swaggerApps) {
      this.setupCustomDocumentation(
        app,
        swaggerApp.name,
        swaggerApp.title,
        swaggerApp.description,
        swaggerApp.version,
        swaggerApp.tags,
      );
    }
  }

  /**
   * Setup only the JSON endpoints for both full and tenant documentation
   */
  private static setupJsonEndpoints(app: INestApplication): void {
    this.setupFullDocumentationJson(app);
    for (const swaggerApp of swaggerApps) {
      this.setupCustomDocumentationJson(
        app,
        swaggerApp.name,
        swaggerApp.title,
        swaggerApp.description,
        swaggerApp.version,
        swaggerApp.tags,
      );
    }
  }

  /**
   * Setup the full API documentation
   */
  private static setupFullDocumentation(app: INestApplication): void {
    const config = addAppJwtBearerAuth(
      new DocumentBuilder()
        .setTitle(FULL_DOC_TITLE)
        .setDescription(FULL_DOC_DESCRIPTION)
        .setVersion(FULL_DOC_VERSION)
        .addTag('digital-trust-common-service'),
    ).build();

    const document = addOidcTokenEndpoint(
      SwaggerModule.createDocument(app, config, DOCUMENT_OPTIONS),
    );
    SwaggerModule.setup('api/docs', app, document);

    this.setupFullDocumentationJson(app, document);
  }

  /**
   * Setup the full API documentation JSON endpoint
   */
  private static setupFullDocumentationJson(
    app: INestApplication,
    document?: ReturnType<typeof SwaggerModule.createDocument>,
  ): void {
    const config = addAppJwtBearerAuth(
      new DocumentBuilder()
        .setTitle(FULL_DOC_TITLE)
        .setDescription(FULL_DOC_DESCRIPTION)
        .setVersion(FULL_DOC_VERSION)
        .addTag('digital-trust-common-service'),
    ).build();

    const docToUse =
      document ||
      addOidcTokenEndpoint(
        SwaggerModule.createDocument(app, config, DOCUMENT_OPTIONS),
      );

    // Expose JSON endpoint
    app
      .getHttpAdapter()
      .get('/api/docs/json', (_req: unknown, res: Response) => {
        res.json(docToUse);
      });
  }

  /**
   * Setup the tenant-specific API documentation
   */
  private static setupCustomDocumentation(
    app: INestApplication,
    name: string,
    title: string,
    description: string,
    version: string,
    tags: readonly string[],
  ): void {
    const config = buildDocumentConfig(title, description, version, {
      includeAppJwtBearerAuth:
        name === 'admin' || name === 'tenant' || name === 'dc',
    });

    const document = createAudienceDocument(app, config, tags);

    SwaggerModule.setup(`api/docs/${name}`, app, document);

    this.setupCustomDocumentationJson(
      app,
      name,
      title,
      description,
      version,
      tags,
      document,
    );
  }

  /**
   * Setup the tenant-specific API documentation JSON endpoint
   */
  private static setupCustomDocumentationJson(
    app: INestApplication,
    name: string,
    title: string,
    description: string,
    version: string,
    tags: readonly string[],
    document?: ReturnType<typeof SwaggerModule.createDocument>,
  ): void {
    const config = buildDocumentConfig(title, description, version, {
      includeAppJwtBearerAuth:
        name === 'admin' || name === 'tenant' || name === 'dc',
    });

    const docToUse = document || createAudienceDocument(app, config, tags);

    // Expose JSON endpoint
    app
      .getHttpAdapter()
      .get(`/api/docs/${name}/json`, (_req: unknown, res: Response) => {
        res.json(docToUse);
      });
  }
}
