import 'reflect-metadata';

import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { Response } from 'express';

/* eslint-disable @typescript-eslint/unbound-method */

// Mock modules before importing the service
jest.mock('@nestjs/swagger', () => {
  const decorator = (): (() => void) => () => undefined;
  const mockDocumentBuilder = {
    setTitle: jest.fn().mockReturnThis(),
    setDescription: jest.fn().mockReturnThis(),
    setVersion: jest.fn().mockReturnThis(),
    addTag: jest.fn().mockReturnThis(),
    addBearerAuth: jest.fn().mockReturnThis(),
    addApiKey: jest.fn().mockReturnThis(),
    build: jest.fn().mockReturnValue({
      openapi: '3.0.0',
    }),
  };

  return {
    DocumentBuilder: jest.fn(() => mockDocumentBuilder),
    SwaggerModule: {
      createDocument: jest.fn(),
      setup: jest.fn(),
    },
    ApiProperty: decorator,
    ApiPropertyOptional: decorator,
    ApiHideProperty: decorator,
    ApiBearerAuth: decorator,
    ApiUnauthorizedResponse: decorator,
    ApiOperation: decorator,
    ApiResponse: decorator,
    ApiOkResponse: decorator,
    ApiForbiddenResponse: decorator,
    ApiParam: decorator,
    ApiQuery: decorator,
    ApiTags: decorator,
    ApiSecurity: decorator,
    ApiHeader: decorator,
    ApiBody: decorator,
  };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { SwaggerService } = require('./swagger.service');

describe('SwaggerService', () => {
  let mockGetHttpAdapter: jest.Mock;
  let mockHttpAdapterGet: jest.Mock;
  let mockConfigServiceGet: jest.Mock;
  let mockApp: INestApplication;
  let mockConfigService: ConfigService;

  beforeEach((): void => {
    jest.clearAllMocks();

    mockHttpAdapterGet = jest.fn();
    mockGetHttpAdapter = jest.fn().mockReturnValue({
      get: mockHttpAdapterGet,
    });

    mockConfigServiceGet = jest.fn(
      (key: string, defaultValue: unknown) => defaultValue,
    );

    mockApp = {
      getHttpAdapter: mockGetHttpAdapter,
    } as unknown as INestApplication;

    mockConfigService = {
      get: mockConfigServiceGet,
    } as unknown as ConfigService;

    (SwaggerModule.createDocument as jest.Mock).mockImplementation(() => ({
      openapi: '3.0.0',
      info: { title: 'Test API' },
      // Tagged for every audience so each document keeps it.
      paths: {
        '/existing': {
          get: {
            tags: ['Admin', 'Tenant Settings', 'Credentials'],
            responses: {},
          },
        },
      },
      components: {
        securitySchemes: {
          existingBearer: { type: 'http', scheme: 'bearer' },
        },
      },
    }));

    (SwaggerModule.setup as jest.Mock).mockReturnValue(undefined);
  });

  describe('setupSwagger', () => {
    it.each([true, false])(
      'includes the client token operation in all documents with UI enabled: %s',
      (uiEnabled): void => {
        mockConfigServiceGet.mockImplementation((key: string): string => {
          if (key === 'SWAGGER_ENABLED') return String(uiEnabled);
          return 'true';
        });

        SwaggerService.setupSwagger(mockApp, mockConfigService);

        const calls = mockHttpAdapterGet.mock.calls as Array<
          [string, (...args: unknown[]) => void]
        >;
        expect(calls).toHaveLength(4);
        for (const [, callback] of calls) {
          const json = jest.fn();
          callback(null, { json });
          const document = json.mock.calls[0][0];
          expect(document.paths['/existing']).toBeDefined();
          expect(document.components.securitySchemes.existingBearer).toEqual({
            type: 'http',
            scheme: 'bearer',
          });
          expect(document.components.securitySchemes.oidcClientBasic).toEqual(
            expect.objectContaining({ type: 'http', scheme: 'basic' }),
          );
          expect(document.paths['/oidc/token'].post).toEqual(
            expect.objectContaining({
              tags: ['OIDC'],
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
                        scope: expect.objectContaining({ type: 'string' }),
                      },
                    },
                  },
                },
              },
            }),
          );
        }

        if (uiEnabled) {
          for (const [, , document] of (SwaggerModule.setup as jest.Mock).mock
            .calls) {
            expect(document.paths['/oidc/token'].post).toBeDefined();
          }
        } else {
          expect(SwaggerModule.setup).not.toHaveBeenCalled();
        }
      },
    );

    it('should setup full documentation when SWAGGER_ENABLED is true (default)', (): void => {
      mockConfigServiceGet.mockImplementation(
        (_key: string, defaultValue: unknown) => defaultValue,
      );

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      expect(SwaggerModule.createDocument).toHaveBeenCalled();
      expect(SwaggerModule.setup).toHaveBeenCalledTimes(4);
      expect(mockHttpAdapterGet).toHaveBeenCalledTimes(4);
    });

    it('should setup full documentation when SWAGGER_ENABLED is explicitly true', (): void => {
      mockConfigServiceGet.mockImplementation((key: string): unknown => {
        if (key === 'SWAGGER_ENABLED') return 'true';
        if (key === 'SWAGGER_JSON_ENABLED') return 'false';
        return undefined;
      });

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      expect(SwaggerModule.createDocument).toHaveBeenCalled();
      expect(SwaggerModule.setup).toHaveBeenCalledTimes(4);
      expect(mockHttpAdapterGet).toHaveBeenCalledTimes(4);
    });

    it('should skip setup when SWAGGER_ENABLED is false and SWAGGER_JSON_ENABLED is not set', (): void => {
      mockConfigServiceGet.mockImplementation((key: string): unknown => {
        if (key === 'SWAGGER_ENABLED') return 'false';
        if (key === 'SWAGGER_JSON_ENABLED') return 'false';
        return undefined;
      });

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      expect(SwaggerModule.createDocument).not.toHaveBeenCalled();
      expect(SwaggerModule.setup).not.toHaveBeenCalled();
      expect(mockHttpAdapterGet).not.toHaveBeenCalled();
    });

    it('should setup only JSON endpoints when SWAGGER_JSON_ENABLED is true and SWAGGER_ENABLED is false', (): void => {
      mockConfigServiceGet.mockImplementation((key: string): unknown => {
        if (key === 'SWAGGER_ENABLED') return 'false';
        if (key === 'SWAGGER_JSON_ENABLED') return 'true';
        return undefined;
      });

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      expect(SwaggerModule.createDocument).toHaveBeenCalled();
      expect(SwaggerModule.setup).not.toHaveBeenCalled();
      expect(mockHttpAdapterGet).toHaveBeenCalledTimes(4);
    });

    it('should setup full documentation when SWAGGER_JSON_ENABLED is true and SWAGGER_ENABLED is true', (): void => {
      mockConfigServiceGet.mockImplementation((key: string): unknown => {
        if (key === 'SWAGGER_ENABLED') return 'true';
        if (key === 'SWAGGER_JSON_ENABLED') return 'true';
        return undefined;
      });

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      expect(SwaggerModule.createDocument).toHaveBeenCalled();
      expect(SwaggerModule.setup).toHaveBeenCalledTimes(4);
      expect(mockHttpAdapterGet).toHaveBeenCalledTimes(4);
    });
  });

  describe('audience documents', () => {
    type JsonHandler = (
      req: unknown,
      res: { json: (body: unknown) => void },
    ) => void;

    const operation = (...tags: string[]): Record<string, unknown> =>
      tags.length > 0 ? { tags, responses: {} } : { responses: {} };

    // Both the UI and the JSON-only modes serve every document as JSON.
    const servedDocuments = (): Record<string, OpenAPIObject> => {
      const documents: Record<string, OpenAPIObject> = {};
      for (const [path, handler] of mockHttpAdapterGet.mock.calls as Array<
        [string, JsonHandler]
      >) {
        handler(null, {
          json: (body: unknown): void => {
            documents[path] = body as OpenAPIObject;
          },
        });
      }
      return documents;
    };

    const operationsOf = (document: OpenAPIObject): string[] =>
      Object.entries(document.paths).flatMap(([path, item]) =>
        Object.entries(item).map(([method, op]) => {
          const tags = (op as { tags?: string[] }).tags ?? [];
          return `${method.toUpperCase()} ${path} [${tags.join(', ')}]`;
        }),
      );

    it.each([true, false])(
      'lists each operation in the documents its tags select with UI enabled: %s',
      (uiEnabled): void => {
        mockConfigServiceGet.mockImplementation((key: string): string =>
          key === 'SWAGGER_ENABLED' ? String(uiEnabled) : 'true',
        );
        (SwaggerModule.createDocument as jest.Mock).mockImplementation(() => ({
          openapi: '3.0.0',
          info: { title: 'Test API' },
          paths: {
            '/tenants': { post: operation('Tenants') },
            '/tenants/{id}': {
              get: operation('Tenants', 'Tenant Settings'),
              patch: operation('Tenants', 'Tenant Settings'),
            },
            '/tenants/{id}/config': { patch: operation('Tenant Settings') },
            '/connectors/{id}/webhooks': {
              post: operation('Webhook Ingestion'),
            },
            '/credentials/offer': { post: operation('Credentials') },
            '/health/live': { get: operation('Health') },
            '/untagged': { get: operation() },
          },
        }));

        SwaggerService.setupSwagger(mockApp, mockConfigService);
        const documents = servedDocuments();

        expect(operationsOf(documents['/api/docs/admin/json'])).toEqual([
          'POST /tenants [Tenants]',
          'GET /tenants/{id} [Tenants]',
          'PATCH /tenants/{id} [Tenants]',
          'POST /connectors/{id}/webhooks [Webhook Ingestion]',
          'POST /oidc/token [OIDC]',
        ]);
        expect(operationsOf(documents['/api/docs/tenant/json'])).toEqual([
          'GET /tenants/{id} [Tenant Settings]',
          'PATCH /tenants/{id} [Tenant Settings]',
          'PATCH /tenants/{id}/config [Tenant Settings]',
          'POST /connectors/{id}/webhooks [Webhook Ingestion]',
          'POST /oidc/token [OIDC]',
        ]);
        expect(operationsOf(documents['/api/docs/dc/json'])).toEqual([
          'POST /credentials/offer [Credentials]',
          'POST /oidc/token [OIDC]',
        ]);
        expect(operationsOf(documents['/api/docs/json'])).toEqual([
          'POST /tenants [Tenants]',
          'GET /tenants/{id} [Tenants, Tenant Settings]',
          'PATCH /tenants/{id} [Tenants, Tenant Settings]',
          'PATCH /tenants/{id}/config [Tenant Settings]',
          'POST /connectors/{id}/webhooks [Webhook Ingestion]',
          'POST /credentials/offer [Credentials]',
          'GET /health/live [Health]',
          'GET /untagged []',
          'POST /oidc/token [OIDC]',
        ]);
      },
    );

    it('drops schemas that no remaining operation reaches', (): void => {
      mockConfigServiceGet.mockImplementation(
        (_key: string, defaultValue: unknown) => defaultValue,
      );
      (SwaggerModule.createDocument as jest.Mock).mockImplementation(() => ({
        openapi: '3.0.0',
        info: { title: 'Test API' },
        paths: {
          '/tenants': {
            post: {
              tags: ['Tenants'],
              responses: {
                '201': {
                  description: 'Created',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/TenantDto' },
                    },
                  },
                },
              },
            },
          },
          '/credential-definitions': {
            post: {
              tags: ['Credential Definitions'],
              requestBody: {
                content: {
                  'application/json': {
                    schema: {
                      oneOf: [
                        { $ref: '#/components/schemas/AnonCredsOptionsDto' },
                      ],
                      discriminator: {
                        propertyName: 'format',
                        mapping: {
                          'sd-jwt': '#/components/schemas/SdJwtOptionsDto',
                        },
                      },
                    },
                  },
                },
              },
              responses: {},
            },
          },
        },
        components: {
          schemas: {
            TenantDto: {
              type: 'object',
              properties: {
                config: { $ref: '#/components/schemas/TenantConfigDto' },
              },
            },
            TenantConfigDto: { type: 'object' },
            AnonCredsOptionsDto: { type: 'object' },
            SdJwtOptionsDto: { type: 'object' },
            UnusedDto: { type: 'object' },
          },
        },
      }));

      SwaggerService.setupSwagger(mockApp, mockConfigService);
      const documents = servedDocuments();
      const schemaNames = (path: string): string[] =>
        Object.keys(documents[path].components?.schemas ?? {});

      expect(schemaNames('/api/docs/admin/json')).toEqual([
        'TenantDto',
        'TenantConfigDto',
      ]);
      expect(schemaNames('/api/docs/tenant/json')).toEqual([
        'AnonCredsOptionsDto',
        'SdJwtOptionsDto',
      ]);
      expect(schemaNames('/api/docs/dc/json')).toEqual([]);
      expect(schemaNames('/api/docs/json')).toHaveLength(5);
    });
  });

  describe('JSON endpoints', () => {
    it('should register /api/docs/json endpoint', (): void => {
      mockConfigServiceGet.mockImplementation(
        (_key: string, defaultValue: unknown) => defaultValue,
      );

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      const calls = mockHttpAdapterGet.mock.calls as Array<
        [string, (...args: unknown[]) => void]
      >;
      const jsonCall = calls.find((call) => call[0] === '/api/docs/json');

      expect(jsonCall).toBeDefined();
    });

    it('should register /api/docs/tenant/json endpoint', (): void => {
      mockConfigServiceGet.mockImplementation(
        (_key: string, defaultValue: unknown) => defaultValue,
      );

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      const calls = mockHttpAdapterGet.mock.calls as Array<
        [string, (...args: unknown[]) => void]
      >;
      const tenantJsonCall = calls.find(
        (call) => call[0] === '/api/docs/tenant/json',
      );

      expect(tenantJsonCall).toBeDefined();
    });

    it('should register /api/docs/admin/json endpoint', (): void => {
      mockConfigServiceGet.mockImplementation(
        (_key: string, defaultValue: unknown) => defaultValue,
      );

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      const calls = mockHttpAdapterGet.mock.calls as Array<
        [string, (...args: unknown[]) => void]
      >;
      const adminJsonCall = calls.find(
        (call) => call[0] === '/api/docs/admin/json',
      );

      expect(adminJsonCall).toBeDefined();
    });

    it('JSON endpoint callback should call res.json with document', (): void => {
      mockConfigServiceGet.mockImplementation(
        (_key: string, defaultValue: unknown) => defaultValue,
      );

      const mockRes = { json: jest.fn() } as unknown as Response;
      const document = { openapi: '3.0.0', paths: {} };
      (SwaggerModule.createDocument as jest.Mock).mockReturnValue(document);

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      const calls = mockHttpAdapterGet.mock.calls as Array<
        [string, (...args: unknown[]) => void]
      >;
      const jsonCall = calls.find((call) => call[0] === '/api/docs/json');

      expect(jsonCall).toBeDefined();
      if (jsonCall !== undefined) {
        const callback = jsonCall[1];
        callback(null, mockRes);
        expect(mockRes.json).toHaveBeenCalledWith(document);
      }
    });
  });

  describe('environment variable parsing', () => {
    it('should parse SWAGGER_ENABLED as boolean', (): void => {
      mockConfigServiceGet.mockImplementation(
        (key: string, defaultValue: unknown): unknown => {
          if (key === 'SWAGGER_ENABLED') return true;
          return defaultValue;
        },
      );

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      expect(mockConfigServiceGet).toHaveBeenCalledWith(
        'SWAGGER_ENABLED',
        'true',
      );
    });

    it('should parse SWAGGER_JSON_ENABLED as boolean with true default', (): void => {
      mockConfigServiceGet.mockImplementation(
        (key: string, defaultValue: unknown): unknown => {
          if (key === 'SWAGGER_JSON_ENABLED') return false;
          return defaultValue;
        },
      );

      SwaggerService.setupSwagger(mockApp, mockConfigService);

      expect(mockConfigServiceGet).toHaveBeenCalledWith(
        'SWAGGER_JSON_ENABLED',
        'true',
      );
    });
  });
});
