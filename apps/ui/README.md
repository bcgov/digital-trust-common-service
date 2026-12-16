# Digital Trust Common Service — UI

React admin/management interface for the Common Service (issue [#82]).
Standalone npm package inside the monorepo — it has its own `package.json`,
lockfile and toolchain, and is **not** part of the root NestJS build.

## Stack

React 19 · Vite 8 (+ React Compiler) · TypeScript 6 · React Router 8 (data mode,
route-level code splitting) · Tailwind CSS 4 · shadcn/ui · TanStack Query ·
axios · zod · i18next · Vitest + Testing Library + MSW.

Styling follows the BC Design System (#180): `@bcgov/design-tokens` mapped
onto shadcn's token layer in `src/index.css`, BC Sans as the app font
(self-hosted `@font-face` from `@bcgov/bc-sans`), and the official
`@bcgov/design-system-react-components` header behind the app boundary in
`src/components/bc-gov-header.tsx`. **BCDS-first is the standing direction**:
where the BCDS package provides a component, prefer it; the vendored shadcn
primitives fill the gaps it doesn't cover.

The drawer is the worked example of that gap (#467): BCDS has no side sheet, so
`components/ui/drawer.tsx` is shadcn's vaul-based drawer restyled onto the BCDS
surface so it reads as the same family as the react-aria `Modal`. It is vendored
from the `radix-nova` registry deliberately — the Base UI variant shadcn also
publishes would add a third overlay primitive alongside `radix-ui` and
react-aria.

`components/ui/empty.tsx` is the same story for empty states: BCDS ships
only `Callout` and `InlineAlert`, which are messaging rather than empty states,
so the shadcn component is rebuilt on BCDS type and spacing tokens, stripped of
the surface the design does not call for, and bounded to the width in the design
instead of filling its container.

`components/common/sonner.tsx` fills the toast gap the same way: BCDS has no toast,
so Sonner supplies the stacking and timing while `notify.success()` (and
`info`, `warning`, `danger`) renders the dark BCDS-styled toast. Mount one
`<Toaster />` (already in `AppShell`) and call `notify` from anywhere.

## Development

```bash
cd apps/ui
npm install
npm run dev          # http://localhost:5173
```

The dev server proxies `/api`, `/oidc` and `/health` to the API
(`VITE_PROXY_TARGET`, default `http://localhost:3000` — run the backend via
`docker compose up` or `npm run start:dev` at the repo root). This mirrors the
production Caddy reverse proxy: the SPA only ever talks to its own origin, so
every URL in the app is relative and one build works in every environment.
The one baked-in value is `VITE_AUTH_MODE`, a build variant rather than
configuration (it decides which auth client ships); hosted images are built
with `oidc`. Everything that differs between deployments is
[runtime configuration](#runtime-configuration). The default `mock` auth mode
never touches the proxy — see [Auth](#auth).

### Same-origin HTTPS via Caddy (#181)

For flows that need the SPA, `/oidc` and cookies on one HTTPS origin (the
interactive PKCE flow), the Docker dev stack fronts everything at
`https://app.localhost`: Caddy sends `/api/*`, `/oidc/*` and `/health/*` to
the API on `:3000` and everything else to the Vite dev server on `:5173`.

```bash
# repo root: infra (db + caddy + keycloak). A bare `up` would also start the
# containerized API on :3000 — name the services you want when running the
# API on the host.
docker compose up -d db caddy keycloak

# dev server on the host (default) …
cd apps/ui && npm run dev

# … or containerized instead
docker compose --profile ui up ui
```

The containerized option is a convenience for running the stack without Node
on the host — first start runs `npm ci` (slow on bind mounts), and hot reload isn't guaranteed there (file events don't cross Windows bind mounts). For actual live-watching UI development, run the dev server on the host.

Then open `https://app.localhost` (see `docs/DEVELOPER.md` for trusting the
Caddy local CA). Plain `http://localhost:5173` still works for UI-only work.

## Runtime configuration

Settings that differ between deployments are read at startup from
`/config.json`, not from `VITE_*` variables — Vite inlines those into the
bundle, which is exactly what one-image-everywhere forbids.
`src/lib/config.ts` fetches and validates the file before anything renders; a
missing or invalid file is a full-page error rather than a silent fallback, so
a broken deployment says so instead of failing later on the provider's page.

| Key            | Default                                      | Purpose                                                                                                                                               |
| -------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oidcClientId` | `dtsc-ui`                                    | client_id the SPA presents to `/oidc`. Each environment registers a public client under this id on the provider side (the dev seed does it locally).  |
| `oidcScopes`   | `openid profile email tenant offline_access` | Scopes requested at sign-in — see the caveat under [Auth](#auth).                                                                                     |
| `logViewerUrl` | unset                                        | Origin of the tenant Grafana. The "View tenant logs" link is shown only when set, and opens Grafana's sign-in route so it picks up the active tenant. |

Locally the file is `public/config.json`: the dev server serves it and the
build copies it into `dist/`, so the image ships the same defaults. The Helm
chart renders `frontend.config.*` into a ConfigMap and mounts it over that
copy (`/srv/config.json`), served with `Cache-Control: no-cache` so a change
reaches the next page load. To add a per-environment value: extend the schema
in `src/lib/config.ts`, add the default to `public/config.json` and to the
chart's `frontend.config`, then read it through `getAppConfig()`.

## Auth

Tenant-scoped pages use `/tenants/:tenantId/...` URLs. Platform administrators
work in the tenant named by the URL without changing their signed-in token;
other users switch their token to an active membership. Old flat tenant-page
URLs are no longer supported.

Two implementations sit behind one `AuthClient` seam in `src/lib/auth/`,
selected by `VITE_AUTH_MODE`:

- **`mock` (default)** — the Sign in button creates a fake session in
  `sessionStorage`, and `oidc-client-ts` never reaches the entry chunk
  (`oidc-auth` is imported on demand). No backend is contacted: an MSW service
  worker answers every `/api` call from the same handlers the test suite uses
  (`src/mocks/handlers.ts`), because a real API would 401 the fake token
  and sign the mock user out. A call with no handler fails as `NOT_MOCKED`;
  credential configurations support tenant-scoped listing, detail reads, creation,
  draft editing, publication, and soft deletion with an active connector fixture.
  Configuration changes persist in memory until the page reloads, not in a database.
  A hard reload (Ctrl+Shift+R) bypasses
  service workers — reload normally to get the mocks back.
- **`oidc`** — real Authorization Code + PKCE against this origin's `/oidc`
  provider, which federates to Keycloak internally. The SPA never talks to
  Keycloak and never holds a client secret: it is registered as a public
  client (`dtsc-ui`).

The credential-configuration wizard currently supports only Anoncreds. Drafts using other
formats return to the configurations table with a notification; they cannot be edited or
published through this wizard. This UI restriction does not change the API's format model.
Attribute names must be unique after trimming whitespace before a draft can be saved or
the configuration can be reviewed and published.

The tenant's DIDComm connections page requires `connections:manage` and lists
DIDComm v1 connections newest first by creation time across cursor pages, showing
label, DID, state, and last updated time.
The list refreshes every two seconds while the page and browser tab are visible.
Polling stops when navigating away or hiding the tab. Returning to the page or
tab refreshes the cached list immediately, including any loaded cursor pages.
The Invitation column shows Single use or Multi use while invitation ID or URL
metadata remains, leaving the cell empty for other connections. Select the
outlined invitation button with its popup icon to
open its QR code and copyable URL without creating another invitation. If only
an invitation ID remains, the dialog reports that the URL is unavailable.
Invitation rows leave the label and DID cells empty.
Peer connections created from a multi-use invitation are not themselves
invitations.
The API does not expose a connection completion timestamp.
Each connection's actions menu opens a read-only details drawer with its current
label, DID, state, and creation time, fetched from the tenant-scoped detail API.
Opening the drawer always refreshes its details, even when cached data is fresh.
The same menu allows deleting a connection in any state after confirmation.
Successful deletion refreshes the tenant's list and clears its cached details.
Use Create invitation to generate a single-use invitation, or select Multi-use
invitation to allow multiple parties to connect using the same invitation.
Tenant administrators can select an active connector; other connection managers
use the server-resolved
tenant default (or the only active connector). The optional invitation label is
shown to the other party, not used as their connection label. The connector picker
shares the credential configuration wizard's styling, with connector names,
types, and endpoint descriptions. The result shows a
locally generated QR code and a copyable invitation URL, and refreshes the list.
Mock mode simulates invitation creation in memory; its URLs are for UI demos and
do not establish real connections.

The issuance profiles page (`/issuance-profiles`) requires
`profiles:manage`. It lists profiles across cursor pages, displaying `deprecated` profiles
as Archived. Credential definition names and formats require `tenants:admin`, matching
the definition API; other profile managers see definition IDs instead. Mock mode returns
an initially empty profile list and supports draft creation, publication, archival, and deletion
in memory. Readable definition names open a read-only drawer showing identity, format, status,
and schema details. Each profile's actions menu opens a details drawer showing its required
claims and value rules. Administrators can create
profiles using a three-step wizard for details, claims, and review.
Draft profiles can be edited in the same wizard: name, version and credential definition
remain fixed. Update draft saves changes; Publish profile saves them and then publishes.
If publication fails, it can be retried without updating the draft again.
After choosing a published, issuance-ready definition, select which claims are required;
the others remain optional. Claims required by the definition cannot be made optional.
For each claim, optionally enter allowed values or one specific value. These rules
validate supplied values and do not fill them in. For Boolean claims, select `true`
or `false`. For AnonCreds, an omitted optional claim is sent as an empty string and
must satisfy its value rule.
Choose Save draft to publish later, or Create profile to create and publish
immediately. If publication fails, the saved draft can be retried or published later.
In the setup wizard, the embedded form only offers Create profile and proceeds
directly to publication.
The server defaults delivery to `didcomm-v1`. Claim names and semantic types
remain on the definition; optional profile `claims` overlays can make claims
required or restrict them with `enum`/`const`. Create, update, publish, and
archive return the profile directly; delete remains a `204` response.
Name/version conflicts include archived records. Draft rows offer a separate Publish
profile action with confirmation. Publication rechecks the definition and connector
on the server before making the profile available for issuance. List responses include
`can_delete`, computed from persisted issuance requests in any state, including pending
and failed requests. Unused profiles offer Delete; used published profiles offer
Archive. Archived profiles remain in the list and retain their name/version reservation.
Delete always rechecks usage on the server. A stale deletion conflict refreshes
eligibility and offers archival when applicable. Missing eligibility hides these
actions rather than assuming a profile is unused.

In `oidc` mode the app **must** be reached at `https://app.localhost`, not
`http://localhost:5173` — the issuer in the discovery document points at the
Caddy origin, so the raw Vite origin would put authorize/token cross-origin
and drop the provider's session cookie.

One setting is load-bearing rather than optional (`docs/DEVELOPER.md` carries
the full reasoning): `oidcScopes` in the runtime config must stay within the
set every role holds. The provider rejects, rather than trims, a request for
scopes the user's role lacks, and `readonly` carries no API scopes at all.
The SPA needs no API scopes there: the provider stamps the signed-in user's
role scopes on the access token itself, at login and on every refresh.

The SPA sends no RFC 8707 `resource` parameter. It is the provider's
`useGrantedResource` that makes the access token an API-audience JWT rather
than a userinfo-only opaque token; a browser client cannot influence that from
its side, because oidc-client-ts puts `resource` on the authorize URL only and
the decision is made at the token endpoint.

Flow: `/login` → `/oidc/auth` → Keycloak → `/auth/callback` (a public route,
deliberately outside the guard — the redirect arrives before a session
exists) → the deep link the user was interrupted on, or `/` otherwise, which
sends platform admins and users with several memberships to `/tenants` and
everyone else into their tenant.
Platform admins can select any active tenant without a membership, switching
their signed-in tenant before opening it. Inactive tenants can still be viewed
for management without switching the token. Direct links to another tenant do
not switch the token.
The tenant overview's Details panel displays the active tenant ID and provides
a button to copy it; if clipboard access is unavailable, the ID can be selected
and copied manually. The tenant page identifies the tenant being viewed; Manage
Users uses the viewed tenant; tenant-scoped sections and the log-viewer link
use the signed-in tenant. To view logs, select the active tenant in the UI and
open the link again after each switch. The switcher lists all tenants for
platform admins and memberships for other users; inactive tenants cannot be
selected as the signed-in tenant.
Access tokens last 5 minutes; refresh is driven by the API client's 401
single-flight handler rather than a background timer.

## Scripts

| Script                                 | Purpose                                                        |
| -------------------------------------- | -------------------------------------------------------------- |
| `npm run dev` / `build` / `preview`    | Vite                                                           |
| `npm test` / `test:watch` / `test:cov` | Vitest (jsdom + Testing Library + MSW)                         |
| `npm run lint` / `lint:fix`            | ESLint (own flat config — the root config ignores this app)    |
| `npm run format` / `format:check`      | Prettier (shares the repo root `.prettierrc`)                  |
| `npm run types:spec`                   | Regenerate `src/lib/api/types.gen.ts` from `docs/openapi.yaml` |
| `npm run types:live`                   | Regenerate from a running API's `/api/docs/json`               |

The `types:*` scripts run `openapi-typescript` via pinned `npx` rather than a
devDependency because it peer-requires TypeScript ^5 while this app is on 6.

## Structure

```
src/
  routes/        route tree (createBrowserRouter data mode) + auth guard
  layouts/       RootLayout (providers) · AppShell (sidebar/header) · TenantLayout (tabs)
  pages/         one file per route; placeholders reference their tracking issue
  lib/api/       axios client (Bearer + 401 single-flight refresh), generated
                 types, per-resource modules, TanStack Query hooks
  lib/auth/      AuthClient seam: mock (default) and oidc (PKCE, real provider)
  lib/tenant/    active tenant: memberships query + the switch (navigate, reset cache)
  lib/config.ts  runtime config: fetches and validates /config.json before mount
  lib/i18n.ts    i18next instance; English is bundled, other catalogs in locales/ load on first use
  components/    app pieces: BCDS dialogs, status badges, the tenant switcher
  components/ui/ shadcn-managed primitives (add via `npx shadcn add <name>`)
  mocks/         MSW handlers: the test suite's fixtures, and mock mode's API
  test/          Vitest setup + render helpers
public/
  config.json    runtime config defaults (served by Vite in dev, copied into dist/)
```

Conventions worth knowing:

- Test files are `*.test.ts(x)` (never `*.spec.ts` — the root Jest config would
  pick those up).
- User-facing copy lives in `src/locales/en.json` and renders through `t()`
  from `useTranslation` (or `i18n.t` outside React). Keys are typed, so a
  missing key fails `tsc`, and ESLint's `i18next/no-literal-string` rejects raw
  JSX text and user-facing attributes. Format dates with
  `Intl.DateTimeFormat(i18n.language, …)`. Zod messages use
  `error: () => i18n.t(…)` so they are read at parse time.
- `ApiError` looks its code up under `errors` in the catalog and falls back to
  the server's message. Add a code there only when the server's text is
  generic or technical.
- Add every new key to both `src/locales/en.json` and `src/locales/fr.json`;
  a test fails if their keys or `{{placeholders}}` differ. `fr.json` holds
  English placeholder text until the French translation is done.
- Join lists with `Intl.ListFormat(i18n.language, …)`. For counted text, use
  i18next plural keys (`_one`, `_other`); French treats 0 as singular.
- In `npm run dev`, add `?pseudo` to the URL to accent and lengthen every
  translated string. Plain English left on the page skipped the catalog.
- The API rejects unknown body fields (`forbidNonWhitelisted`); never send
  extra properties.
- List responses are normalized by `lib/api/pagination.ts` to tolerate both the
  spec's `{ data, pagination }` envelope and today's bare arrays.
- Endpoint paths live only in `lib/api/resources/*` — the implemented API is
  flat while the spec nests under `/tenants/{id}/…`; convergence should touch
  only those modules.
- A new endpoint needs a handler in `src/mocks/handlers.ts`: the suite
  errors on an unhandled request, and mock mode has nothing else to serve.
- Privileged UI (tabs, quick actions, admin pages) is gated on the access
  token's `scope` claim through `lib/auth/scopes.ts`. Platform-admin-only tenant
  actions and sidebar navigation instead check the `platform-admin` role. The
  API stays authoritative, so pages still handle a 403 (a token lags a role
  change by one refresh).
- BCDS overlays and fields are react-aria: `onPress` / `isDisabled`, and a
  controlled `isOpen` / `onOpenChange`. An open modal hides the rest of the
  page from the accessibility tree, so tests query outside it with
  `{ hidden: true }` or wait for it to close.
- Theming is a token bridge: `src/index.css` maps shadcn's theme variables
  (`--primary`, `--border`, …) onto `@bcgov/design-tokens` by `var()`
  reference. Style new work with the shadcn-side tokens (`bg-primary`,
  `text-muted-foreground`, …), not raw BCDS variables or hex values, and it
  inherits the BC look automatically. There is no dark mode — BCDS v5 is
  light-only (`dark:` utilities in vendored components are inert).
- Focus styling is global: a base `:focus-visible` rule in `index.css` applies
  the BC Gov outline (solid 2px active-blue, 2px offset). Don't add per-element
  focus rings.
- Updating vendored components: `npx shadcn add <name> --diff` to compare
  against upstream, then merge by hand — never `--overwrite` on customized
  files (stock files reintroduce soft focus rings and dark-mode styling;
  `src/test/design-system.test.ts` fails if a per-element focus ring slips
  back in, and also fails if a BCDS token referenced in `index.css` disappears
  from `@bcgov/design-tokens` after an upgrade).
- `@bcgov/*` packages are exact-pinned and upgraded together: the
  react-components bundle style-injects its own copy of the design tokens
  (plus all component CSS) at runtime, which wins the cascade over the
  `index.css` import — the same test fails if the pinned versions drift.
  That injection lands after our stylesheet in production builds but before
  it in dev, so any override of a `.bcds-*` class must out-specify the
  package rule, never rely on source order.

[#82]: https://github.com/bcgov/digital-trust-common-service/issues/82
