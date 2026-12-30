import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

describe('tracing', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    jest.unmock('dotenv/config');
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  function mockTelemetryDependencies(loadEnv?: () => void): {
    readonly sdk: { readonly shutdown: jest.Mock; readonly start: jest.Mock };
    readonly constructors: {
      readonly defaultResource: jest.Mock;
      readonly nodeSdk: jest.Mock;
      readonly resourceFromAttributes: jest.Mock;
    };
    readonly getNodeAutoInstrumentations: jest.Mock;
  } {
    const sdk = {
      shutdown: jest.fn().mockResolvedValue(undefined),
      start: jest.fn(),
    };

    jest.doMock('dotenv/config', () => {
      loadEnv?.();
      return {};
    });
    jest.doMock('@opentelemetry/auto-instrumentations-node', () => ({
      getNodeAutoInstrumentations: jest.fn(() => ['instrumentations']),
    }));
    jest.doMock('@opentelemetry/resources', () => ({
      defaultResource: jest.fn(() => ({
        merge: jest.fn(() => 'resource'),
      })),
      resourceFromAttributes: jest.fn(() => 'environment-resource'),
    }));
    jest.doMock('@opentelemetry/sdk-node', () => ({
      NodeSDK: jest.fn(() => sdk),
    }));

    return {
      constructors: {
        defaultResource: jest.requireMock('@opentelemetry/resources')
          .defaultResource as jest.Mock,
        nodeSdk: jest.requireMock('@opentelemetry/sdk-node')
          .NodeSDK as jest.Mock,
        resourceFromAttributes: jest.requireMock('@opentelemetry/resources')
          .resourceFromAttributes as jest.Mock,
      },
      getNodeAutoInstrumentations: jest.requireMock(
        '@opentelemetry/auto-instrumentations-node',
      ).getNodeAutoInstrumentations as jest.Mock,
      sdk,
    };
  }

  function loadTracing(): typeof import('./tracing') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- reload module side effects
    return require('./tracing') as typeof import('./tracing');
  }

  it('does not initialize telemetry when disabled', async () => {
    process.env.OTEL_ENABLED = 'false';
    const { constructors, getNodeAutoInstrumentations, sdk } =
      mockTelemetryDependencies();

    const { shutdownTelemetry } = loadTracing();

    expect(getNodeAutoInstrumentations).not.toHaveBeenCalled();
    expect(constructors.nodeSdk).not.toHaveBeenCalled();

    await shutdownTelemetry();

    expect(sdk.shutdown).not.toHaveBeenCalled();
  });

  it('does not initialize telemetry when importing the common barrel', () => {
    process.env.OTEL_ENABLED = 'true';
    const { constructors } = mockTelemetryDependencies();

    // eslint-disable-next-line @typescript-eslint/no-require-imports -- load barrel side effects
    require('@app/common');

    expect(constructors.nodeSdk).not.toHaveBeenCalled();
  });

  it('starts and shuts down telemetry when enabled', async () => {
    process.env.NODE_ENV = 'test';
    process.env.OTEL_ENABLED = 'true';
    process.env.OTEL_SERVICE_NAME = 'test-service';
    const { constructors, getNodeAutoInstrumentations, sdk } =
      mockTelemetryDependencies();

    const { shutdownTelemetry } = loadTracing();

    expect(getNodeAutoInstrumentations).toHaveBeenCalledTimes(1);
    expect(constructors.nodeSdk).toHaveBeenCalledWith({
      instrumentations: [['instrumentations']],
      resource: 'resource',
      views: [
        {
          instrumentName: 'db.client.operation.duration',
          // jest.resetModules() gives tracing.ts its own copy of the module, so
          // match on shape; the test below proves the wired one normalizes.
          attributesProcessors: [
            expect.objectContaining({ process: expect.any(Function) }),
          ],
        },
      ],
      serviceName: 'test-service',
    });
    expect(sdk.start).toHaveBeenCalledTimes(1);

    await shutdownTelemetry();

    expect(sdk.shutdown).toHaveBeenCalledTimes(1);
  });

  it('registers a view that normalizes db.operation.name', () => {
    process.env.OTEL_ENABLED = 'true';
    const { constructors } = mockTelemetryDependencies();

    loadTracing();

    const options = constructors.nodeSdk.mock.calls[0][0] as {
      views: {
        instrumentName: string;
        attributesProcessors: {
          process: (a: Record<string, unknown>) => Record<string, unknown>;
        }[];
      }[];
    };
    const [view] = options.views;

    expect(view.instrumentName).toBe('db.client.operation.duration');
    expect(
      view.attributesProcessors[0].process({ 'db.operation.name': 'SELECT\n' }),
    ).toEqual({
      'db.operation.name': 'SELECT',
    });
  });

  it('loads telemetry configuration before checking whether telemetry is enabled', () => {
    const { constructors, sdk } = mockTelemetryDependencies(() => {
      process.env.OTEL_ENABLED = 'true';
      process.env.OTEL_SERVICE_NAME = 'env-service';
    });

    loadTracing();

    expect(constructors.nodeSdk).toHaveBeenCalledWith({
      instrumentations: [['instrumentations']],
      resource: 'resource',
      views: [
        {
          instrumentName: 'db.client.operation.duration',
          // jest.resetModules() gives tracing.ts its own copy of the module, so
          // match on shape; the test below proves the wired one normalizes.
          attributesProcessors: [
            expect.objectContaining({ process: expect.any(Function) }),
          ],
        },
      ],
      serviceName: 'env-service',
    });
    expect(sdk.start).toHaveBeenCalledTimes(1);
  });

  it('preserves SDK resource defaults when the service name is not configured', () => {
    process.env.OTEL_ENABLED = 'true';
    delete process.env.OTEL_SERVICE_NAME;
    const { constructors } = mockTelemetryDependencies();

    loadTracing();

    expect(constructors.defaultResource).toHaveBeenCalledTimes(1);
    expect(constructors.resourceFromAttributes).toHaveBeenCalledWith({
      'deployment.environment.name': expect.any(String),
    });
    expect(constructors.nodeSdk).toHaveBeenCalledWith({
      instrumentations: [['instrumentations']],
      resource: 'resource',
      views: [
        {
          instrumentName: 'db.client.operation.duration',
          // jest.resetModules() gives tracing.ts its own copy of the module, so
          // match on shape; the test below proves the wired one normalizes.
          attributesProcessors: [
            expect.objectContaining({ process: expect.any(Function) }),
          ],
        },
      ],
      serviceName: undefined,
    });
  });
  // Trace-to-log correlation has no application code behind it: the pino
  // instrumentation injects trace_id/span_id/trace_flags as a side effect of
  // being registered here. Disabling it would break correlation silently,
  // since logging itself keeps working. The fields themselves are asserted
  // end-to-end in trace-log-correlation.e2e-spec.ts, which needs a real Node
  // process — Jest's module registry bypasses the loader hook that patches
  // pino, so it cannot be proven in this tier.
  it('leaves the pino instrumentation enabled so logs carry trace context', () => {
    process.env.OTEL_ENABLED = 'true';
    const { getNodeAutoInstrumentations } = mockTelemetryDependencies();

    loadTracing();

    const config = getNodeAutoInstrumentations.mock.calls[0][0] as Record<
      string,
      { enabled?: boolean } | undefined
    >;

    expect(config['@opentelemetry/instrumentation-pino']?.enabled).not.toBe(
      false,
    );
  });

  it('remembers the server span for incoming requests only', () => {
    process.env.OTEL_ENABLED = 'true';
    const { getNodeAutoInstrumentations } = mockTelemetryDependencies();

    loadTracing();

    const { getServerSpan } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- module reloaded per test
      require('./server-span') as typeof import('./server-span');
    const { IncomingMessage } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- module reloaded per test
      require('node:http') as typeof import('node:http');
    const { Socket } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- module reloaded per test
      require('node:net') as typeof import('node:net');

    const config = getNodeAutoInstrumentations.mock.calls[0][0] as Record<
      string,
      { requestHook: (span: unknown, request: unknown) => void }
    >;
    const { requestHook } = config['@opentelemetry/instrumentation-http'];
    const span = { setAttribute: jest.fn() };

    const incoming = new IncomingMessage(new Socket());
    requestHook(span, incoming);

    expect(getServerSpan(incoming)).toBe(span);

    // The same hook fires for outgoing calls, where the request is a
    // ClientRequest and there is no server span to remember.
    const outgoing = { getHeader: jest.fn() };
    requestHook(span, outgoing);

    expect(getServerSpan(outgoing)).toBeUndefined();
  });

  it('exports HTTP spans without invitation bearer codes while retaining other request paths', () => {
    const tenantId = '123e4567-e89b-42d3-a456-426614174001';
    const code = 'bearer-code-must-not-be-exported';
    const invitationPath = `/api/v1/tenants/${tenantId}/invitation-id`;
    const paths = [
      `${invitationPath}/${code}`,
      `${invitationPath}/${code}/?copy=${code}`,
      `${invitationPath.toUpperCase()}/${code}`,
      `http://localhost${invitationPath}/${code}`,
      '/health/live',
    ];
    const env = Object.fromEntries(
      Object.entries(originalEnv).filter(([key]) => !key.startsWith('OTEL_')),
    );

    // Node's real module loader is needed for HTTP auto-instrumentation.
    const output = execFileSync(
      process.execPath,
      [
        '--require',
        'ts-node/register/transpile-only',
        '--eval',
        `
          const exported = [];
          console.dir = (span) => exported.push(span);
          const { shutdownTelemetry } = require('./libs/common/src/telemetry/tracing.ts');
          const { createServer } = require('node:http');
          const { connect } = require('node:net');

          (async () => {
            const server = createServer((request, response) => response.end());
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            try {
              for (const path of JSON.parse(process.env.TELEMETRY_TEST_PATHS)) {
                await new Promise((resolve, reject) => {
                  // A raw client avoids creating a separate outgoing bearer-URL span.
                  const socket = connect(server.address().port, '127.0.0.1');
                  socket.on('error', reject);
                  socket.on('data', () => {});
                  socket.on('end', resolve);
                  socket.on('connect', () => socket.write(
                    'GET ' + path + ' HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n'
                  ));
                });
              }
            } finally {
              await new Promise((resolve, reject) => server.close(
                (error) => error ? reject(error) : resolve()
              ));
              await shutdownTelemetry();
            }
            // The console exporter can finish after SDK shutdown resolves.
            process.once('beforeExit', () => process.stdout.write(JSON.stringify(exported)));
          })().catch((error) => {
            process.stderr.write(error.stack);
            process.exitCode = 1;
          });
        `,
      ],
      {
        cwd: resolve(__dirname, '../../../..'),
        encoding: 'utf8',
        timeout: 15000,
        env: {
          ...env,
          DOTENV_CONFIG_PATH: resolve(
            __dirname,
            '../../../../apps/digital-trust-common-service/test/support/empty.env',
          ),
          OTEL_ENABLED: 'true',
          OTEL_NODE_ENABLED_INSTRUMENTATIONS: 'http',
          OTEL_TRACES_EXPORTER: 'console',
          OTEL_METRICS_EXPORTER: 'none',
          OTEL_LOGS_EXPORTER: 'none',
          TELEMETRY_TEST_PATHS: JSON.stringify(paths),
        },
      },
    );
    const spans = JSON.parse(output) as {
      attributes: Record<string, unknown>;
    }[];

    expect(spans).toHaveLength(paths.length);
    expect(JSON.stringify(spans)).not.toContain(code);
    expect(spans.map((span) => span.attributes['url.path'])).toEqual([
      `${invitationPath}/:code`,
      `${invitationPath}/:code`,
      `${invitationPath.toUpperCase()}/:code`,
      `${invitationPath}/:code`,
      '/health/live',
    ]);
    expect(spans.every((span) => !('url.query' in span.attributes))).toBe(true);
  });
});
