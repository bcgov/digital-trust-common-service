# Hosted environments

Bootstrap a hosted environment and obtain API client tokens.

Back to the [developer guide](../DEVELOPER.md).

## Bootstrapping a hosted environment

The seed is demo data for local development and PR previews. A hosted
environment (dev, test, prod) starts from an empty database and gets these
rows from the bootstrap CLI instead — the minimum for real sign-in and
for administering everything else through the API:

| Created | Details |
|---------|---------|
| Tenant | The operator's own tenant (`--tenant-slug`, `--tenant-name`). Left untouched if it already exists. |
| UI client | The SPA's public client `dtsc-ui`, owned by that tenant, with redirect URIs on `APP_PUBLIC_URL`'s origin (`/auth/callback`, `/login`). Re-registered in place on every run, so a changed public URL is picked up by running it again. |
| Grafana client (optional) | `dtsc-grafana`: a public PKCE client for the tenant log viewer, created only when `--grafana-url https://<grafana host>` is given. It is owned by the same tenant, with the single redirect URI `<grafana host>/login/generic_oauth`. Its scopes are only `openid tenant offline_access`: every tenant shares one Grafana org, so Grafana keeps no names or emails. Any member can sign in, and the log gateway decides what each token may read: by default `owner` (through `tenants:admin`) and `admin` see their tenant's logs, and a role without `logs:read` sees an error on each panel. |
| Platform-admin client | `dtsc-platform-admin`: a confidential `client_credentials` client with the `platform-admin` role and the `tenants:admin` scope. Its secret is printed **once**, on creation, and stored only as a hash; keep it with the environment's other secrets. A re-run leaves an existing one alone; `--rotate-admin-secret` mints and prints a new secret — also the recovery path when the only platform-admin secret is lost, since nothing can then authenticate to rotate it through the API. |

Run it once per environment from a running API pod, which already has the
database credentials and `APP_PUBLIC_URL` in its environment:

```bash
oc -n <namespace> exec deploy/digital-trust-common-service -- \
  node dist/apps/digital-trust-common-service/src/bootstrap/run-bootstrap.js \
  --tenant-slug dts-platform --tenant-name "Digital Trust Services"
```

Locally the same thing is `npm run bootstrap -- --tenant-slug ... --tenant-name ...`.

From there, everything is API work with the platform-admin client's token
(`POST /oidc/token`, `grant_type=client_credentials`): further tenants,
invitations, consumers' clients. Sign-in is tenant-scoped through the UI
client, so a person with no membership yet lands in the bootstrap tenant as
`readonly` on first login and is promoted from there.

### Obtain an API client token in Swagger UI

Open `/api/docs` (or an audience-specific Swagger UI: `/api/docs/admin`,
`/api/docs/tenant`, or `/api/docs/dc`), select **Authorize**, and
enter the confidential API client's ID and secret under `oidcClientBasic`.
Under **OIDC**, select `POST /oidc/token`, then **Try it out**, and enter the
desired space-separated client scopes. Execute the request, then copy the
returned `access_token` into the bearer authorization to call the API.

Use a trusted HTTPS connection. Swagger's generated curl command contains the
client secret in its Basic authorization header; do not share or save it, the
secret, or the token. Clear the response and log out of the Swagger
authorizations when finished.

Alternatively, the tenant overview's **Get auth token** button displays the
current signed-in user's access token and its expiry for use with Swagger's
bearer authorization. This token has the user's permissions and active tenant,
not an API client's. It may already be expired; opening the dialog does not
refresh the session. Use **Refresh token** in the dialog to renew the session's
access token. Treat it as a secret and clear Swagger authorization when finished.
