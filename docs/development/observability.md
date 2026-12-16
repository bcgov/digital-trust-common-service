# Local Observability Stack

Run Grafana, Loki, Tempo and Mimir locally to verify traces, metrics and logs.

Back to the [developer guide](../DEVELOPER.md).

`grafana/otel-lgtm` packages Grafana, Loki, Tempo, Mimir, Pyroscope and an
OpenTelemetry Collector into one container — the same backends the deployed
stack runs. It exists so instrumentation can be proven on a laptop before it
reaches OpenShift. That matters more here than it might elsewhere: this is the
first service in the platform's OpenTelemetry rollout, so when a trace fails to
turn up in a cluster, having already watched it work locally is what separates
"our instrumentation is wrong" from "the cluster path is wrong".

## Start the stack

Start the development dependencies and observability stack:

```bash
docker compose --profile obs up -d db keycloak caddy lgtm
```

When running the API on the host, export and trust the Caddy certificate, then
apply the current schema:

```bash
docker compose cp \
  caddy:/data/caddy/pki/authorities/local/root.crt \
  ./caddy/root.crt
export NODE_EXTRA_CA_CERTS="$PWD/caddy/root.crt"
npm run build && npm run migrate:up
```

On macOS and Windows, add `app.localhost`, `keycloak.localhost`, and
`grafana.localhost` to the hosts file as described in
[Hosts entries (macOS and Windows)](local-https-and-sign-in.md#hosts-entries-macos-and-windows).

Copy the OpenTelemetry block from `.env.example` into `.env` and enable it:

```env
OTEL_ENABLED=true
OTEL_SERVICE_NAME=digital-trust-common-service
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_TRACES_EXPORTER=otlp
OTEL_METRICS_EXPORTER=otlp
```

The defaults target the host-run API. The Compose `app` service overrides the
endpoint to `http://lgtm:4318` when the API runs in a container. Telemetry is
disabled by default so tests and CI do not connect to an unavailable collector.

Start the API with `npm run start:dev`.

## Confirm it works

With the stack up and the API running, make a few requests, for example:

```bash
curl http://localhost:3000/health/live
```

Open <http://localhost:3001> (or <https://grafana.localhost>) and use
**Explore**:

- **Tempo** — traces for incoming HTTP requests, with NestJS handler and `pg`
  query spans nested underneath. A visible trace is the go/no-go signal that the
  SDK, the collector and the exporter are all wired correctly.
- **Prometheus** — HTTP, runtime, and database metrics. See
  [observability-metrics.md](../observability-metrics.md) for the full metric
  catalog, its dimensions, and the cardinality budget.
- **Loki** — structured stdout logs and trace correlation when available.

Telemetry exports are periodic; allow up to a minute for metrics to appear.
The local API currently exports traces and metrics, not continuous profiles.

The application instrumentation is the same locally and on OpenShift. Locally,
the LGTM container receives OTLP. In OpenShift, the platform Alloy collector
receives OTLP and ships stdout logs to Loki.

## Find one tenant's traces

Authenticated requests carry `tenant.id` on the HTTP server span, and
`operation.id` where the route has one. In **Explore → Tempo**, switch to
**TraceQL** and search:

```
{ .tenant.id = "<tenant uuid>" }
```

The attribute sits on the root `GET /api/v1/…` span, alongside `http.route`
and `http.response.status_code`, with the express, Nest, and `pg` spans nested
underneath.

Unauthenticated traffic carries no `tenant.id` at all; searching
`{ name = "GET /health/live" }` returns traces without it. Requests with no
trusted tenant context are deliberately left unattributed rather than assigned
to a placeholder tenant.

Invitation bearer-link requests retain HTTP spans, but their `url.path` replaces
the code with `:code` before span creation. Their query strings and legacy
`http.url`/`http.target` attributes are omitted to avoid exporting replayable
invitation codes. Other request paths are unchanged.

## Application logs

The service logs structured JSON to stdout — one object per line, from startup
onwards:

```json
{"level":"log","timestamp":1788464635181,"pid":22814,
 "service":"digital-trust-common-service","context":"NestFactory",
 "message":"Starting Nest application..."}
```

Alloy parses these fields, so the set is a contract rather than an
implementation detail. `log-contract.spec.ts` asserts it — including that the
logger adds nothing beyond it, so a pino upgrade cannot quietly reintroduce
`hostname` or rename `message` back to `msg`. These are the fields the logger
attaches on its own; a call site is free to log fields of its own alongside
them.

| Field | Always | Meaning |
| --- | --- | --- |
| `timestamp` | yes | Epoch milliseconds. |
| `level` | yes | Nest's name for the level — `verbose`, `debug`, `log`, `warn`, `error`, `fatal`. |
| `message` | yes | The log message. |
| `service` | yes | Always `digital-trust-common-service`. |
| `pid` | yes | Id of the emitting process. Not a way to tell API from worker — they are separate Deployments, and each container's process is usually PID 1. Use `source`, or the pod and workload labels. |
| `context` | no | The `Logger` name at the call site, e.g. `NestFactory`. |
| `source` | no | `api` for a request, `job:<queue>` for a job. Absent on startup. |
| `request_id` | no | Present for a request, and for a job enqueued by one. |
| `tenant_id` | no | Present once trusted context has resolved a tenant. |
| `operation_id` | no | Present once the line belongs to an operation. |
| `trace_id`, `span_id`, `trace_flags` | no | Injected by OpenTelemetry while a span is recording. |

The correlation fields come from the request context rather than from call
sites, so a line logged by code that knows nothing about the request still
carries them.

One further record has a contract of its own: the access log, emitted once per
logged request — liveness and readiness probes are deliberately excluded, since
the kubelet polls them continuously and they carry no signal. On top of the
fields above it carries exactly `method`, `route`, `status_code`, and
`duration_ms` — `route` is the matched pattern, never the request path, and is
omitted when nothing matched. That "exactly" is asserted too, because it is
what keeps request headers and bodies out of the log.

`LOG_LEVEL` sets the threshold (`trace`, `debug`, `info`, `warn`, `error`,
`fatal`, `silent`). It defaults to `info`, and an unrecognised value falls back
to `info` rather than failing startup. Locally it comes from `.env`; deployed it
comes from the Helm ConfigMap, which already carries it in every overlay.

### Making them readable locally

JSON one-liners are what Alloy parses, but they are hard to read while
developing. Set `LOG_PRETTY=true` in `.env` to render them through pino-pretty
instead:

```
[10:23:14.182] LOG: [NestFactory] Starting Nest application...
[10:23:14.311] WARN: [Db] slow query
    durationMs: 42
```

`docker compose` already defaults it on. Colour follows the terminal, so
redirecting to a file gives plain text.

This is local only. pino-pretty is a devDependency and the production image
installs with `--omit=dev`, so it is not present there; setting `LOG_PRETTY`
in a deployed environment logs one warning and stays on JSON. The Helm chart
does not expose it. Set `LOG_PRETTY=false` when you need to see exactly what
gets shipped — pretty output changes only the rendering, never the record, so
redaction and `trace_id` injection behave identically either way.

Sensitive values are redacted centrally in
`apps/digital-trust-common-service/src/logging/logger.config.ts` — tokens,
secrets, passwords, keys, cookies, and credential claim values. Redaction is a
backstop for mistakes, not the control: log identifiers and outcomes you have
chosen, never whole entities, upstream response bodies, or caught error
payloads. It matches a key by its exact spelling and only to a fixed nesting
depth, and it fails silently in both cases — `log-contract.spec.ts` pins where
those limits fall. See the redaction rules in
[ARCHITECTURE.md](../ARCHITECTURE.md#observability).

### Reading them in Grafana

Locally the OpenTelemetry SDK ships log records to the LGTM collector over OTLP
(`OTEL_LOGS_EXPORTER=otlp`), so they land in Loki with no log-shipping setup. In
OpenShift they go to stdout and the platform Alloy collector picks them up.

In **Explore → Loki**:

```
{service_name="digital-trust-common-service"}
```

`context`, `severity_text` and `deployment_environment_name` are available as
labels for filtering.

### Correlating a log line with its trace

When a log line is emitted inside an active span, the OpenTelemetry pino
instrumentation adds `trace_id`, `span_id` and `trace_flags` automatically —
there is no application code doing this, and
[trace-log-correlation.e2e-spec.ts](../../apps/digital-trust-common-service/test/trace-log-correlation.e2e-spec.ts)
locks the behaviour in. Expanding such a line in Grafana shows a **Trace: …**
button that opens it in Tempo.

**The query differs between local and deployed**, because the two send logs to
Loki by different routes. Using the wrong one returns nothing and looks
identical to broken correlation.

| | how the line reaches Loki | where `trace_id` ends up |
| --- | --- | --- |
| local | SDK pushes log records over OTLP (`OTEL_LOGS_EXPORTER=otlp`) | OTLP attribute → **structured metadata** |
| deployed | pod stdout → Alloy → Loki (`otel.logsExporter: none`) | a field inside the JSON **body** |

**This divergence is a gap in the local stack, not a design intent.** The local
stack runs no log shipper, so pushing records over OTLP is currently the only
way lines reach Grafana; deployed, the same push would duplicate what Alloy
already ships from stdout, which is why it is off there.

The consequence matters more than the cause: **confirming correlation locally
does not prove the deployed path works.** The two exercise different routes
into Loki, different query shapes, and different datasource matchers. Local is
useful for checking that the service *emits* trace fields; only the deployed
query below tells you whether an operator can actually follow them. Local
should eventually ship stdout through a collector the way OpenShift does, which
would collapse both rows into one.

Locally, `trace_id` is structured metadata, so filter for it *after* the
selector — putting it inside `{...}` matches nothing:

```
{service_name="digital-trust-common-service"} | trace_id != ""
```

Deployed, the whole JSON line is the log body, so the line must be parsed
first. **Without `| json` this returns nothing:**

```
{app="digital-trust-common-service"} | json | trace_id != ""
```

`app` selects the service but is identical for dev and every PR preview, so add
`instance` when you need one deployment — see
[Selecting one deployment](../observability-metrics.md#selecting-one-deployment).

### Validating correlation end to end

1. Run the query above for the environment you are in and confirm `trace_id` is
   present on a line.
2. Expand the line and confirm a **Trace: …** link is rendered. If `trace_id` is
   visible but no link appears, the log side is fine and the Loki datasource's
   derived field is the problem.
3. Click it and confirm Tempo opens that trace rather than an empty result.
4. From a span in that trace, confirm the link back returns the service's lines.

The deployed Loki datasource matches the trace ID with a regex over the raw
line, because the ID is part of the JSON body:

```yaml
matcherType: regex
matcherRegex: '"trace_id":\s*"([a-f0-9]{32})"'
```

`matcherType: label` is not unavailable — it is simply the wrong matcher for
this ingest path, since it matches against structured metadata, which deployed
lines do not carry. It would become the better choice only if the platform
collector gained a JSON parsing stage that promoted `trace_id`. That is a
shared collector configuration, so such a stage would need to be scoped to this
service's lines rather than applied to every log line on the platform.

**Do not read an empty result as broken without checking what is being logged.**
The service emits a per-request access log, so request handling should produce a
line per request rather than only the startup and background work that has no
active span. That makes this query more informative than it used to be: an
access log that appears *without* `trace_id` means correlation is broken for the
case operators care about most, not that there is simply little to correlate.
Either way, confirm the query returns *some* line before concluding the
datasource is misconfigured.

### Background job traces

Job spans exist to answer one question: **which tenant's background work is slow
or failing, and which request caused it?** Job failures are otherwise invisible —
nobody is waiting on a response to notice them.

Job handlers registered through `JobsService` run inside a span named
`<queue> process`, tagged with the queue, the pg-boss job id, and the tenant and
operation the job belongs to. The scheduled purge workers register with pg-boss
directly and do not appear. In Tempo:

```
{ span.messaging.system = "pg-boss" }
{ span.messaging.system = "pg-boss" && span.tenant.id = "<tenant-uuid>" }
{ span.messaging.destination.name = "audit.write" && duration > 5s }
```

To confirm a job is tied to the request that queued it:

1. Run the first query and open a job span.
2. Confirm it sits in the same trace as the HTTP request that enqueued it,
   rather than in a trace of its own. A job with no parent request — a cron
   schedule — correctly starts its own trace.
3. Take the `trace_id` from that trace and run the log query above with it. The
   worker's own lines should come back alongside the request's.
4. Confirm those worker lines carry `source` of `job:<queue>`, and the same
   `request_id` as the request.

A job span whose trace contains only the job means the trace context did not
survive the payload. A worker line with no `source` means the context was not
restored around the handler.

## Stop the stack

```bash
docker compose --profile obs down
```

Add `-v` to also remove local database and telemetry volumes. This also replaces
the Caddy CA, which must be exported and trusted again before restarting a
host-run API.
