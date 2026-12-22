# Production authentication

Ferrum Foundry keeps browser authentication separate from the JWT it mints for
the Ferrum Edge Admin API. The browser never receives the gateway signing key
or a reusable administrator token.

Every environment variable named here is listed with its default and range in
the [configuration reference](deployment.md#2-configuration-reference).

## Production: trusted identity proxy

Run Foundry behind an OIDC/OAuth2-capable reverse proxy. The proxy owns the
login flow, MFA, the user session, account revocation, and group-to-role
policy. On every request Foundry checks a shared proof header, then turns the
asserted actor, role, and namespace grants into the downstream Ferrum JWT.

```bash
export NODE_ENV=production
export FERRUM_AUTH_MODE=trusted-proxy
export FERRUM_TRUSTED_PROXY_SECRET="$(openssl rand -hex 32)"
export FERRUM_ADMIN_URL=https://ferrum-admin.internal:9443
export FERRUM_JWT_SECRET="$(openssl rand -hex 32)"
export FERRUM_AUTH_LOGIN_URL=/oauth2/start
export FERRUM_AUTH_LOGOUT_URL=/oauth2/sign_out
```

The proxy must strip any client-supplied copy of these headers and inject its
own:

| Header | Meaning |
|---|---|
| `X-Ferrum-Auth-Secret` | Exactly `FERRUM_TRUSTED_PROXY_SECRET` |
| `X-Forwarded-User` | Stable person or service identity, used as JWT `sub` |
| `X-Ferrum-Role` | `viewer`, `operator`, or `admin` after group mapping |
| `X-Ferrum-Namespaces` | Comma-separated exact namespace grants; omitted for a global admin |

The last three names can be changed with `FERRUM_TRUSTED_PROXY_USER_HEADER`,
`FERRUM_TRUSTED_PROXY_ROLE_HEADER`, and
`FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER`. Each of the four headers may appear
only once per request.

Startup refuses identity header names that would let one header carry two
meanings. Compared case-insensitively, the four names must all differ (a
role header that is also the namespace header would read a grant as a role;
a user header that is also `X-Ferrum-Auth-Secret` would return the proof as
the actor), and none may be a header HTTP or the BFF already uses, such as
`Authorization`, `Cookie`, `Host`, a hop-by-hop header, `X-CSRF-Token`,
`X-Ferrum-Namespace`, or `X-Foundry-Gateway-Target`. The full list is in
[Deployment](deployment.md#the-proxy-must-strip-and-inject-these-headers).

Namespace header rules:

- A non-admin identity without the namespace header is rejected.
- A global admin is expressed only by **omitting** the header. There is no
  wildcard: `*` in any form (alone, repeated, or mixed with names) and glob
  patterns such as `tenant-*` are rejected with `401` for every role, admins
  included. `*` is valid only in `FERRUM_JWT_NAMESPACES` and the runtime
  settings, which configure the static principal.
- A header that is present but empty or whitespace-only is rejected with `401`
  for every role. It is never read as "omitted".
- Empty entries between names (`tenant-a,,tenant-b`) are dropped, but at least
  one name must remain.

nginx does not forward a `proxy_set_header` whose value is empty, so the
starter's identity proxy omits the header for an identity with no mapped
namespaces.

### Network exposure

Do not expose the BFF port to an untrusted network. Terminate TLS at the
identity proxy, strip every identity and proof header the client sends, inject
the trusted values after authentication, and firewall the BFF so only that
proxy can connect. When the proxy runs on the same host, set
`FERRUM_BIND_ADDRESS` (default `0.0.0.0` under `NODE_ENV=production`) to a
loopback or private address such as `127.0.0.1` or `::1`. The container image's healthcheck probes
`127.0.0.1`, so a bind to any other address needs that healthcheck overridden;
see [Docker Compose example](deployment.md#4-docker-compose-example).
Configure the proxy to revoke a user's session as soon as the identity provider
disables the user. The starter's oauth2-proxy re-checks each session with the
provider once it is five minutes old (`--cookie-refresh=5m`): a disabled user
is signed out on the next request after that, and a user removed from a
Ferrum group gets the new role, provided the provider returns a new ID token
on refresh (Keycloak and Entra ID do; oauth2-proxy keeps the old groups
otherwise). No session outlives 12 hours
without a successful refresh (`--cookie-expire=12h`); one the provider gave no
refresh token can end sooner, at the first refresh check after its access
token expires, and while the
provider cannot be reached oauth2-proxy keeps the session and retries the
refresh on each request. Set `FOUNDRY_SESSION_REFRESH` and
`FOUNDRY_SESSION_EXPIRE` in the starter's `.env` to change them; see
[deployment.md](deployment.md#3-reverse-proxy-example-nginx-and-oauth2-proxy).

### Failed-authentication lockout

The trusted-proxy proof and the static login token are each one static
secret, so the BFF counts failed comparisons per socket peer address. It counts
a wrong `X-Ferrum-Auth-Secret` and a wrong token at `POST /api/auth/login`. It
does not count a request with no proof header or a login with no token.

`FERRUM_AUTH_MAX_FAILURES` failures (default 10) within any 15 minutes (a
rolling window) lock the address out for `FERRUM_AUTH_LOCKOUT_SECONDS` (default 60). Each further
lockout of the same address doubles, up to one hour. While an address is
locked out, every authentication attempt from it gets `429` with
`Retry-After`, the right secret included. The secret is not compared during a
lockout, so a lockout cannot be used to test guesses. Every failure and every
lockout is logged at `warn` (`event` `bff_auth_failure` or
`bff_auth_lockout`) with the address.

The BFF tracks up to 10,000 addresses that have not authenticated, and never
forgets one that still has a failure inside the window, a lockout, or an
escalation that has not decayed. Once that table is full, failures from any
further address share one overflow lockout, so an attack spread across more
addresses than that is still throttled. Up to 1,024 addresses that recently
authenticated, such as the identity proxy or a signed-in administrator, keep
their own failure state in a separate table. They are exempt from the overflow
lockout but never from their own. Live state is never discarded to make room:
when both tables are full of it, a newly authenticated address goes without
the exemption until a slot frees up. An address that gets a slot after the
overflow counted it, in either table, starts from a copy of the overflow's
failures and escalation, not from a clean record. A successful static login
clears the record the BFF holds for its address; an address that neither table
can admit keeps sharing the overflow's history and lockout.

A signed-in tab whose session check is locked out keeps its workspace open and
shows the lockout and its remaining time at the top of the page content.

The address is the socket peer, never `X-Forwarded-For`, so a client that
reaches the BFF directly cannot rotate a header to escape its own lockout.
Behind the identity proxy every user shares the proxy's address. A proxy that
sends a wrong secret, for example during a secret rotation, therefore locks
itself out. Fix the secret and restart the BFF to clear the lockout: the state
is per process and in memory, and a secret change needs a restart anyway. Set
`FERRUM_AUTH_MAX_FAILURES=0` to turn the throttle off where the network already
guarantees that only the proxy can connect. The starter forwards both settings
from its `.env`.

### Namespace registry

Registry requests are authorized against the namespace they actually target:
`GET`, `PUT`, and `DELETE` check the name in the path, `POST` checks the name
in the body, and a rename checks both the old and new names. Registry writes
require `admin`. The selected `X-Ferrum-Namespace` header cannot grant access
to a different registry target.

A namespace DELETE without `confirm` is the unconfirmed attempt used to let the
gateway report whether the namespace is empty. In the UI, an occupancy `409`
opens a second step that requires typing the namespace name. A cascade request
must carry exactly one literal query value `confirm=<namespace-name>`. The BFF
compares it with the once-decoded target name using the complete query,
including any later `?`, before forwarding the validated decision to Edge as
its existing `confirm=true` contract. Mismatched names, encoded spellings of
the value, duplicate confirmations, and ambiguous query serialization are
rejected with `400` before contacting the gateway. `confirm=true` is accepted
only when the target namespace is literally named `true`.

This is a stateless exact namespace acknowledgment, the exact-name alternative
in [#531](https://github.com/ferrum-edge/ferrum-foundry/issues/531). It does not
prove a prior occupancy `409`, that someone typed the name in the UI, freshness,
or single use. An authorized direct BFF caller can send the exact echo without
the UI's first step and can repeat it. Authentication, CSRF validation, the
admin role, namespace grants, and the gateway's deletion restrictions still
apply to every request.

Foundry validates registry JSON within the ordinary 2 MiB body limit before
forwarding it. A scoped principal's registry list is filtered to its exact
grants before pagination, so totals count only granted names. The namespace
manager and the header selector use the same grants.

These BFF checks apply even when the gateway does not enforce namespace
claims. For a second enforcement layer on multi-tenant deployments, also set
`FERRUM_ADMIN_REQUIRE_NAMESPACE_CLAIM=true` on Ferrum Edge. With it, operators
who need both namespace and fleet-wide surfaces need two identities; see
[One identity cannot do both](#one-identity-cannot-do-both).

### Roles in the UI

A surface whose write the current role or gateway mode cannot perform is shown
read-only, with the reason visible before anything is edited. This is a
usability layer only; the BFF and Ferrum Edge remain the enforcement points.
See [Capabilities](capabilities.md) for the role and mode matrix.

### Namespace route ceiling

A namespace grant scopes only the Ferrum routes that take
`X-Ferrum-Namespace`. For a session with grants, Foundry refuses every gateway
route outside the classes below with `403 Namespace access denied`, before
signing a JWT or contacting the gateway. Anything not explicitly allowed is
denied, so a new Edge admin route is refused until Foundry classifies it. The
classification is in `server/proxy-path.ts`.

The ceiling matches Ferrum Edge's own. From v0.9.16 (ferrum-edge#6093), Edge
treats an admin JWT carrying an `ns` claim as a tenant credential and refuses
it every fleet-global route outside `ns_claim_global_route_is_allowed`, whatever
`FERRUM_ADMIN_REQUIRE_NAMESPACE_CLAIM` says. Foundry signs a scoped session's
grants into exactly that claim, so it offers such a session nothing Edge would
refuse. Edge v0.9.15 and earlier admit an `ns`-claim JWT on fleet-global
routes; there the BFF is the only ceiling, and it refuses the same routes.

- **Allowed namespace-scoped routes** are route classes (methods plus a path
  pattern) drawn from Edge's `namespace_scoped_resource_kind`: collection
  `GET`/`POST` and item `GET`/`PUT`/`DELETE` on the `proxies`, `upstreams`,
  `consumers`, `plugins/config`, `api-specs`, and `gateway-trust-bundles`
  resources; the `gateway-trust` status; `GET /backup` and `POST /restore`;
  `GET /api-specs/by-proxy/{id}`; `GET /proxies/{id}/mcp/tools`; and
  `GET /audit`. A class can admit an operation Foundry does not call (for
  example `GET /gateway-trust-bundles/{id}`); the
  [Admin API coverage](admin-api-coverage.md) table lists each one. Edge also
  classifies `GET /config/export`, `GET /backend-egress-policy`, and
  `POST /batch` as namespace-scoped; Foundry uses none of them, so they are not
  in the ceiling and a scoped session is refused (least privilege). Each
  allowed route must name one of the session's grants in `X-Ferrum-Namespace`. Consumer credentials take only the methods Edge
  serves: `PUT`, `POST`, and `DELETE` on `/consumers/{id}/credentials/{type}`,
  and `DELETE` on `/consumers/{id}/credentials/{type}/{index}`.
- **Allowed fleet-wide routes** need no namespace header. They are Edge's
  `ns`-claim allowlist less what Foundry withholds: `GET /plugins`, the
  `/namespaces` registry (`GET`, `POST`, and `PUT`/`DELETE` on one name; the
  BFF confines writes to the session's grants, and Edge authorizes the claim in
  its registry handlers), `GET /live`, `GET /health`, and `GET /status`.
  Foundry does not forward `GET /overload` or Edge's
  `GET /diagnostics/v1/refs/{ref}` for a scoped session; references are
  resolved only through the dedicated
  [diagnostic reference lookup](#diagnostic-reference-lookup).
- **Health summary.** Edge v0.9.15 and earlier answer an `ns`-claim JWT with
  the detailed `/health` and `/status` view: listeners, `dp_config`,
  `cp_dp_trust`, database, and cached-config detail. Edge v0.9.16+ answer it
  with a bounded tenant tier (`status`, `ready`, `mode`,
  `admin_writes_enabled`, and the `namespace` block, which Edge omits or sends
  with `active` withheld unless the claim covers the active namespace) or the
  minimal `status` and `ready` probe body. Whichever
  tier arrives, the BFF re-serializes it for a scoped session with only
  `status`, `timestamp`, `mode`, `admin_writes_enabled`, `ready`, and the
  `namespace` serving block (`active`, `serving_scope`,
  `data_plane_single_namespace`) when its `active` namespace is one of the
  session's grants (`server/health-summary.ts`). An omitted block, or one whose
  `active` is absent or `null`, means the namespace is not served for this
  session, and the whole block is dropped. A field the gateway did not
  send stays absent, and the capability model concludes nothing from it. The
  upstream `Content-Length`, `ETag`, `Last-Modified`, and range headers are
  dropped, and conditional and range request headers are not forwarded. A
  non-`200` answer, such as `503` while the gateway is not ready, is reduced
  the same way and keeps its status and `Retry-After`. A body that is not a
  JSON object, or exceeds 1 MiB, is answered with
  `502 FERRUM_BFF_UPSTREAM_FAILURE` rather than relayed. An unrestricted admin
  receives the full view.
- **Refused fleet-wide routes** are everything else, including every
  `/admin/tls/*` route (TLS reads and validation too; see below), `/cluster`,
  `/config/apply-status`, `/metrics`, `/metrics/runtime`, `/admin/metrics`,
  `/charges*`, `/backend-capabilities*`, `/mesh/*` (including
  `/mesh/egress-scope`), the waypoint routes, `/overload`, and every unknown
  path.
- **HEAD** is classified like GET by the BFF: a route class that allows GET
  also allows HEAD. Edge has no HEAD routes of its own. Only its early
  `/live`, `/health`, and `/status` branches ignore the method; elsewhere it
  answers HEAD with `404` or `405`, and v0.9.16 refuses a scoped
  `HEAD /plugins` with `403`, because its `ns`-claim allowlist matches `GET`
  exactly. Edge is therefore at least as strict as the BFF. A scoped
  `HEAD /namespaces` is refused with `400` by the registry check before it is
  forwarded. Every other method must be named by the route class.

The credential-read denial, the not-exposed denial, and unsafe-path checks run
before the ceiling, so `/consumers/{id}/verification` and `/deployment-snapshot`
keep `403 FERRUM_BFF_CREDENTIAL_READ_DENIED`,
`/mesh/config-revision/reset` keeps `403 FERRUM_BFF_ROUTE_NOT_EXPOSED`, and an
unsafe path keeps `400 FERRUM_BFF_UNSAFE_PATH`, whatever the namespace grants.

The UI mirrors the ceiling, as a convenience only. A scoped session lands on
Proxies instead of the Dashboard and does not see the Dashboard, Metrics, TLS,
or Cluster navigation. Opening Metrics, TLS, or Cluster by URL shows the page
title and the reason, and sends none of the page's reads. Mesh keeps its Trust
tab, because gateway trust bundles are namespace-scoped, and shows the reason
in place of its fleet tabs, whose reads are not sent. The BFF settings are
read-only, with the reason (see [Capabilities](capabilities.md#surface-matrix)).
The live-apply monitor does not poll `/config/apply-status` for such a session.
A committed write is reported with a neutral notice that live-apply
verification is a fleet-level view, not available to a namespace-scoped
session, or with a warning when the gateway answered that the write is
committed but not yet live. A poll refused with `403`, because the grants
changed after the session was read, ends the same way.

#### One identity cannot do both

With `FERRUM_ADMIN_REQUIRE_NAMESPACE_CLAIM=true` on Ferrum Edge (the starter
sets it, and Edge forces it on a multi-namespace control plane), Edge refuses a
JWT without an `ns` claim on every namespace-scoped route. An unrestricted
Foundry session sends no claim (see [Downstream claims](#downstream-claims)), so
it is fleet-only: TLS, Cluster, Metrics, Mesh, and BFF settings work, but
Proxies, Consumers, Upstreams, Plugins, API Specs, gateway trust, backup and
restore, and the other namespace pages are refused with `403`. A scoped session
is namespace-only, as above. No single Foundry session can do both, so an
operator who needs both uses two identities: one with namespace grants for
tenant configuration, and one admin without grants for the fleet-wide
surfaces. Without the flag, an unrestricted session also reaches every
namespace.

#### Fleet-wide audit rows

Edge records fleet-wide actions (TLS, the namespace registry, mesh) under its
default `ferrum` namespace. `GET /audit` lists the rows of the namespace in
`X-Ferrum-Namespace`, so a session granted `ferrum` reads those fleet-wide rows,
including the actor subjects. Grant `ferrum` only to identities that may see
fleet-wide audit.

### Fleet-global TLS routes

Namespace grants apply to Ferrum operations that take `X-Ferrum-Namespace`.
They do not make fleet-global APIs tenant-scoped. TLS inventory, managed TLS
material, ACME, rotation, and validation are fleet-global, so Foundry sends no
namespace header for them and labels the surface as fleet-global.

Only an unrestricted admin, an identity with no namespace grants, may use
them. A scoped principal is refused every `/admin/tls/*` route, reads and the
stateless `POST /admin/tls/validate` included, by the namespace route ceiling,
and Ferrum Edge v0.9.16+ refuses the same routes to its `ns`-claim JWT. TLS
material is referenced by every tenant's routes and plugins, and its inventory
describes the whole fleet.

### Proxy path validation

The BFF validates each proxied path from the raw request target. Each segment
is decoded exactly once. Control characters, dot segments, encoded separators,
repeated separators, malformed escapes, and nested escapes are refused with
`400 FERRUM_BFF_UNSAFE_PATH`. Ordinary escaped identifiers still work. Namespace
authorization, body limits, upload admission, and deadlines all use the same
normalized path that is sent upstream.

### Credential-complete reconciliation reads

Edge's `/consumers/{id}/verification` and `/deployment-snapshot` disclose
credential-complete reconciliation evidence. Foundry refuses both through
`/api/proxy/*` with `403 FERRUM_BFF_CREDENTIAL_READ_DENIED` for every forwarded
method, including HEAD. The decision uses the same canonical pathname sent
upstream: encoded route components and identifiers, an optional trailing slash,
and queries cannot bypass it. Unsafe paths still receive
`400 FERRUM_BFF_UNSAFE_PATH`.

Principal authentication and CSRF run first, then the credential-read denial.
The namespace route ceiling runs after it and before capacity admission, JWT
signing or upstream fetch, even for an authorized administrator. Foundry has no
credential-complete consumer reader; ordinary masked consumer reads and the
existing masked metadata write workflow remain supported. Intentional archival
backup downloads are described in
[Backup export](concurrent-edits.md#backup-export).

The snapshot stays secret-complete (its `api_spec_contents` array returns a
base64 copy of every stored spec document), which is why the path-based refusal
is unchanged. Edge answers on conditional paths Foundry never issues are relayed
unchanged.

### Operations Foundry does not expose

Edge's `POST /mesh/config-revision/reset` clears a mesh data plane's accepted
config revision, lowering the fail-closed guard that stops a lagging control
plane from rolling the data plane back. It is a break-glass recovery for one
data plane, and Edge recommends bumping the config authority id fleet-wide
where possible. Foundry's mesh views are read-only, mesh mode is not a
qualified Foundry mode, and no Foundry flow sends it, so the BFF refuses it
through `/api/proxy/*` with `403 FERRUM_BFF_ROUTE_NOT_EXPOSED` for every method
and every session, unrestricted administrators included, before capacity
admission, JWT signing or upstream fetch. Operators who need it call the Edge
admin API directly with their own `operator` token and `?confirm=true`; Edge
audits it. See [Admin API coverage](admin-api-coverage.md).

### Diagnostic reference lookup

`GET /api/diagnostics/lookup` resolves an Edge `X-Ferrum-Diagnostic-Ref`
(`fd1_…` or `fd2_…`), sent in a request header of the same name, for the
Status page's lookup card. The reference is never part of the request target,
so neither the BFF's log, a reverse proxy's access log, nor an nginx error
line (which quotes the request line) can record it. Edge requires the
`diagnostics:read` scope and an `ns` claim, and never implies the scope from a
role. Foundry grants it only to the roles listed in `FERRUM_DIAGNOSTICS_ROLES`,
which is empty by default, so no session may look references up until the
deployment opts a role in. `GET /api/diagnostics/config` tells the UI whether
to show the card; the route refuses an unlisted role with
`403 FERRUM_BFF_DIAGNOSTICS_NOT_PERMITTED` whatever the UI shows, before
anything else is parsed or sent.

A listed role's lookup carries one `X-Ferrum-Namespace` the session is granted
(any valid name for an unrestricted session). The BFF signs a token for that
one lookup: the session's subject and role, `ns` set to that namespace,
`scope: diagnostics:read`, and a lifetime of at most 60 seconds. Ordinary
`/api/proxy` tokens never carry the scope. A lookup whose client goes away is
aborted at the gateway and frees its admission slot at once.

The BFF never logs a lookup's request target, and it answers a rejected one
with a fixed body. Keep the reverse proxy in front of it from logging the
target too: the starter's nginx profiles log `/api/diagnostics/` requests with
the reference replaced by `[redacted]` (`$foundry_logged_request` in
`deploy/starter/nginx/foundry.conf`), selected on the normalized `$uri`, and
classify API requests for the sign-in refusal on `$uri` as well, so an escaped
prefix is never echoed into a redirect. Do the same in your own proxy. Budgets, the response projection
and the fixed failure codes are in
[ADR 0001](adr/0001-alloy-authenticated-presentation.md#implemented-slice).

### Runtime identity defaults

BFF settings are fleet-wide: the gateway target, TLS trust, JWT signing, and
the static login defaults apply to every session and every namespace. Only an
unrestricted admin, a session with no namespace grants, may change them. A
session that holds namespace grants is refused every `PUT /api/settings`,
whatever its role or body, with `403 FERRUM_BFF_SETTINGS_NAMESPACE_SCOPED`, and
the refusal is logged as a warning naming the actor. The runtime-settings gate
and body validation run after it. The Settings page
shows such a session the values read-only, with the reason, and disables Save.
`GET /api/settings` and `GET /api/settings/status` keep their `admin` role
requirement. For a session holding namespace grants,
`GET /api/settings/status` reduces the gateway's `/health` body, whichever tier
Edge answers the status probe's `ns`-claim JWT with, to the same summary as
`/api/proxy/health` (`status`, `timestamp`, `mode`, `admin_writes_enabled`,
`ready`, and a granted `namespace` block; see
[Namespace route ceiling](#namespace-route-ceiling)). It omits a body that is
not a JSON object, including raw text, and keeps `reachable` and `status`. An
unrestricted admin still receives the full body.

`status` is the gateway's HTTP status. `reachable` is `true` for a `2xx`, and
for a `503` whose body is an Edge health snapshot (a recognized `status` and a
boolean `ready`): Edge answers a gateway that is starting, degraded,
unavailable or draining that way, so the connection works. The snapshot is
recognized on the gateway's own body, before any reduction, by the same check
the readiness probe and the Status page use (`shared/health-snapshot.js`). A
`503` with any other body (proxy text or HTML, `{ "error": ... }`) stays
`reachable: false`. The Settings page's connection test shows a reachable
gateway reporting `ready: false` as a warning that names its `status`.

`GET /api/settings` includes the active `authMode`. In `trusted-proxy` mode:

- The Settings page disables the role and namespace defaults and leaves them
  out of saves.
- `PUT /api/settings` with `jwtRole` or `jwtNamespaces` is refused with
  `400 FERRUM_BFF_PROXY_MANAGED_IDENTITY`, and nothing is applied. Change the
  identity proxy's policy to change user access.
- The reported `jwtNamespaces` describes only the readiness probe's scope.

In static development mode the defaults are editable from an unrestricted
session and apply to the static principal on its next login. Existing sessions
keep their original grants. Issuer, audience, and token lifetime are signing
settings in both modes.

Because the static principal's grants are captured at login and runtime
overrides live only in BFF memory:

- With exact names in `FERRUM_JWT_NAMESPACES`, every static session is
  namespace-scoped, so no session can change BFF settings at runtime and
  `FERRUM_ALLOW_RUNTIME_SETTINGS=true` has no effect. Change settings through
  the environment and restart the BFF.
- When an unrestricted session saves exact `jwtNamespaces`, every later login
  is namespace-scoped and cannot change settings, including restoring `["*"]`.
  Only a session created before the save, until it expires, or a BFF restart
  (which drops runtime overrides) can recover. The Settings form warns before
  such a save.

`jwtNamespaces` follows the `FERRUM_JWT_NAMESPACES` rules:

- Omitting it leaves the current value unchanged.
- A value must be an array of strings naming at least one exact namespace, or
  `["*"]` for every namespace. Empty entries are dropped.
- An array with no name left, an invalid name, `*` mixed with names, or a value
  that is not an array of strings is refused with
  `400 FERRUM_BFF_INVALID_SETTINGS`, and nothing is applied.
- `GET /api/settings` always includes it, reporting an unrestricted static
  principal as `["*"]`.

The Settings form leaves the field out of a save when it is untouched (the same
grants in another order or spacing count as untouched). A refused save is shown
once as a toast with the BFF's reason.

### Namespace binding

**An operation is bound to the namespace that was active when it started, and
every request it makes carries that binding.** The namespace in the header
selector is therefore the namespace every gateway request from that tab
carries.

- `NamespaceProvider` (`src/stores/namespace.tsx`) owns the active namespace
  for each tab. A hook or page captures it as an immutable scope when a query
  or mutation starts, and the API layer stamps `X-Ferrum-Namespace` from that
  scope. The HTTP client never picks a namespace. A gateway request with no
  binding that is not a known fleet-global call is refused before it is sent.
- The binding covers every request in an operation: each page of a listing,
  query retries, a plugin membership plan's reads, writes, and rollbacks, a
  namespace restore, and the apply-status poll after a mutation. A later
  switch, in this tab or another, does not retarget it.
- Registry rename and delete update the affected cache entries even if the
  dialog has closed. The tab follows the renamed namespace (or leaves the
  deleted one) only if that namespace is still the current selection; a newer
  user selection is kept.
- The active namespace is checked against the principal's grants during
  render, not in an effect, so the first queries after a load or a grant change
  already carry a granted namespace. A retired name is replaced and the
  corrected value saved. A global admin keeps its stored preference.
- The header selector offers the registry (`GET /namespaces`) filtered by the
  grants, and a completed list that does not contain the selection replaces it
  with the first offered name. A gateway that serves a namespace its registry
  does not list (a `mesh` gateway before Ferrum Edge v1.2.0 answers with no
  rows) is offered the namespace its `/health` reports as `namespace.active`
  instead, subject to the same grants, and selects it once; a namespace then
  entered by hand in Settings stays selected. A registry that has not been
  read successfully yet offers nothing extra; during a refetch the last
  successful list stands. With no rows and no served namespace (or no health
  read), the selector reads "No namespaces available" and the binding stays.
- `localStorage` (`ferrum:namespace`) holds a *preference*, not the active
  namespace. It is read once when a tab loads and written when the user
  switches. Cross-tab `storage` events are ignored, so another tab's switch
  never changes what this tab shows or sends. Two tabs can work in different
  namespaces at once.
- When storage is unavailable, the provider starts from the default namespace
  `ferrum` and keeps state in memory. Only the preference is lost between
  loads.

Create forms for consumers, proxies, upstreams, and plugins discard their
draft, including plugin membership selections, when the tab switches
namespaces. A proxy id supplied by a create link applies only in the namespace
where the link was opened. Background refreshes in the same namespace leave a
draft alone.

To guarantee an identity can never write outside one namespace, grant exactly
that namespace at the identity proxy. The binding keeps the UI consistent; the
BFF's grant check is what enforces access.

### Proxy form updates

A proxy settings save omits `plugins`, so Edge keeps the live plugin
associations. An unrelated edit never replays a cached association list.
Plugin membership operations still send an explicit list when they change or
clear associations.

### Editor identity

Binding requests is not enough on its own. If both tenants' data is cached, a
detail page re-renders on a namespace switch without a loading state, so a form
seeded once could show the previous tenant's values under the new heading and
submit them to the new tenant. Foundry therefore binds the **editor** too
(`src/lib/editorIdentity.ts`, `src/hooks/useEditorIdentity.ts`):

- An editor's identity is `{ namespace, resourceId }`. The proxy, consumer,
  plugin, and upstream detail pages key their whole editor subtree on it: the
  form, credential drafts, inline target editors, the membership recovery
  notice, and every confirmation dialog. A namespace switch or a route change
  remounts the editor. Fields are re-seeded, an open delete confirmation
  closes, and a half-typed credential is discarded. If the new resource is not
  cached, the editor shows its loading state. The API specs list page uses the
  namespace alone as its identity.
- Submit and confirm handlers capture the identity they were created under
  (`bind()`). If the page has moved on when they run, they are discarded and a
  toast says so. A write already in flight still completes against the
  namespace it started in and never touches the editor now on screen.
- **Fields are seeded once per identity.** A background refetch of the same
  resource (a poll, an invalidation after a save, a newer `updated_at`) never
  rewrites fields, dirty or clean. Live data still drives the heading, counts,
  and read-only panels. After a successful save the form keeps the submitted
  values, because that is what the gateway now holds. To pick up a change made
  elsewhere, leave and reopen the resource. A failed refetch with retained data
  keeps the form and shows a retry notice. A failed supplementary membership
  read disables the plugin picker without changing its selections. Read-only
  policy conclusions need every input to have loaded; otherwise they report
  unknown.
- **Mutations retire the caches they invalidate.** Because fields are seeded
  once, a stale cache entry is what the operator would edit. A mutation must
  therefore *remove* (`removeQueries`) the scoped detail entry of every
  resource it deleted or re-created, not just invalidate it. Mutations that
  cascade across resource types (spec import, replace, and delete, and
  `DELETE /proxies/{id}`, which also removes the proxy's plugin configs, its
  API spec row, and a spec-owned upstream; Foundry passes
  `cleanup_orphaned_upstream=false`, so a hand-owned upstream is kept) use
  `retireCascade()`
  (`src/hooks/retireCascade.ts`). It retires by namespace prefix, because not
  every destroyed id is known client-side, and it uses the namespace the
  mutation was issued under. A namespace **restore** retires all five detail
  kinds (proxy, upstream, consumer, plugin configuration, API spec) and their
  inactive lists in the restored namespace, and invalidates everything else.
  It does this on success, on a committed-but-not-live answer, on an unknown
  outcome, and on every server failure that does not prove the namespace
  unchanged. See [client-recovery.md](client-recovery.md).

### Horizontal scaling

Trusted-proxy mode keeps no per-user server state. Replicas are
interchangeable, and no sticky sessions or shared cache are needed. CSRF tokens
are HMAC-signed with a key derived from `FERRUM_TRUSTED_PROXY_SECRET` and bound
to the asserted subject and an expiry `FERRUM_SESSION_TTL` seconds out. Any
replica with the same secret accepts a token another replica issued, so
restarts and rollouts lose nothing.

Rotating `FERRUM_TRUSTED_PROXY_SECRET` invalidates every outstanding CSRF
token; the SPA re-fetches `/api/auth/session` and recovers on its own. Static
development mode keeps sessions in process memory and is single-process only.

All tabs of one browser share the CSRF cookie. `GET /api/auth/session` reissues
it once the token is in the last quarter of its lifetime, which replaces it for
every tab at once. So each unsafe request sends the current value of the
readable cookie named in the session response (`csrfCookie`), falls back to the
last accepted token only if the cookie cannot be read, and sends nothing while
signed out. The BFF still requires the header to equal the cookie and to be
validly signed for the subject. A refused write is never replayed.

`FERRUM_SHUTDOWN_TIMEOUT` (milliseconds, default `10000`) bounds graceful
shutdown. A drain that outlasts it exits non-zero instead of waiting for the
orchestrator's SIGKILL.

## Development: static exchange token

The default non-production mode accepts `FERRUM_BFF_AUTH_TOKEN` only at
`POST /api/auth/login`. A successful exchange creates an opaque server-side
session in an HttpOnly, `SameSite=Strict` cookie plus a non-secret CSRF value.
The token is not stored in `localStorage` or sent on later requests. Static
mode is refused when `NODE_ENV=production` unless the unsafe
`FERRUM_ALLOW_INSECURE_STATIC_AUTH=true` escape hatch is set.

`FERRUM_JWT_NAMESPACES` scopes the static principal and is required in static
mode: a comma-separated list of exact namespace names, or `*` alone for every
namespace. `*` leaves the static principal unrestricted, and its JWTs carry no
`ns` claim. Empty entries are dropped, so `tenant-a,,tenant-b` and `*,` are
accepted. Startup fails when the variable is unset, or set but naming no
namespace (empty, whitespace, or commas only). See
[Downstream JWT claims](deployment.md#downstream-jwt-claims).

The session cookie is host-scoped, so the SPA must use the same host the BFF
issued the cookie for. `localhost` and `127.0.0.1` are different hosts: a login
at `http://127.0.0.1:$PORT` is not sent to `http://localhost:$VITE_DEV_PORT`.
The development examples use `localhost` for both. On dual-stack hosts Vite's
`localhost` bind may resolve to `[::1]`, so `http://127.0.0.1:$VITE_DEV_PORT`
is refused. Set `VITE_DEV_HOST=127.0.0.1` to force IPv4, and use the same host
in `VITE_BFF_URL`. Outside production both servers listen on loopback by
default (`VITE_DEV_HOST` and `FERRUM_BIND_ADDRESS`); binding a non-loopback
address is an explicit opt-in. Both answer only for the names they are known by
(loopback, the bound address, and the host of `VITE_BFF_URL` for the BFF); see
[Local Development](../README.md#local-development).

## Downstream claims

Foundry JWTs contain `iss`, `sub`, `exp`, `iat`, `nbf`, `jti`, and `role`.
`aud` is added only when configured, because Ferrum rejects an unexpected
audience. `ns` is one exact namespace string or an array of them. An
unrestricted principal (a trusted-proxy admin with no namespace header, or a
static principal configured with `*`) gets no `ns` claim. `*` is only a Foundry
configuration value and is never sent as a claim. A gateway running with
`FERRUM_ADMIN_REQUIRE_NAMESPACE_CLAIM=true` therefore refuses an unrestricted
session every namespace-scoped route, while Foundry and Edge v0.9.16+ refuse a
scoped session every fleet-wide one; see
[One identity cannot do both](#one-identity-cannot-do-both).

Tokens are cached per signing input and principal, so a configuration or
identity change never reuses an earlier token.

### Session authorization changes

When a refreshed session has a different subject, authentication mode, role,
or set of namespace grants, Foundry clears cached gateway data and remounts the
authenticated workspace, discarding query results and form state. This
includes a downgrade for the same user. Reordered or duplicated grants and
display-name changes keep the workspace. The session is refreshed every 60
seconds; the BFF and gateway still authorize every request independently.

Session results are applied in the order their requests were sent, not the
order they arrive. Each request takes a ticket when it is sent. A session read,
or any request's BFF `401`, changes the session only if nothing newer has been
accepted since that request went out (`setOnUnauthorized` passes the ticket
along). A confirmed sign-in or sign-out, or unmounting the provider, retires
every request already in flight and aborts pending session reads. As a result:

- a read that completes after sign-out cannot restore the old session;
- an older, more privileged snapshot cannot overwrite a newer reduced grant;
- an older `401` cannot clear a newer session;
- a replaced provider cannot publish a token or clear its successor's cache.

A `401` for a request sent after the current session was accepted still signs
the tab out.

### Sign-in states

The browser's session is exactly one of `loading`, `configFailed`,
`unauthenticated` (with the sign-in mode), `authenticated`, or `lockedOut`
(`AuthSession` in `src/stores/auth.tsx`, moved only by its reducer):

- The sign-in page depends on the mode `/api/auth/config` names. Until that
  read succeeds the mode is unknown, so no sign-in form is shown. If it fails,
  the page shows the error and a **Retry** action that sends the config and
  session reads again; it never falls back to the development-token form,
  which a trusted-proxy deployment would refuse.
- A sign-in page shows only the failure of its own last step (a rejected token,
  a failed session check, or a lockout). Every transition clears it, so an
  error from an earlier session never appears on a later sign-in page.
- A sign-out the BFF does not confirm keeps the session (the BFF may still hold
  it) and shows "Not signed out" at the top of the page content, beside any
  lockout notice. It clears on the next sign-out attempt or successful session
  check.

### Gateway target binding

With `FERRUM_ALLOW_RUNTIME_SETTINGS=true`, an administrator can point the BFF
at another allowlisted gateway while tabs are open. The namespace header cannot
tell `demo` on gateway A from `demo` on gateway B, and query keys, editor
identities, the live-apply banner, and capability observations do not record a
gateway. So Foundry binds each page load to one **gateway target** and never
lets it cross to another:

- Every gateway-facing BFF response (`/api/proxy/*`, `/api/settings`,
  `/api/settings/status`) and every login and session response carries
  `X-Foundry-Gateway-Target`: a keyed digest of the configured admin origin
  (`server/gateway-target.ts`). It changes exactly when the destination does,
  is the same across replicas and restarts for the same gateway, and does not
  reveal the origin.
- The first target a page sees is its target for the page's lifetime
  (`src/api/gatewayTarget.ts`). Every later gateway-facing request sends it in
  the same header. The BFF compares it with the target it is about to use, in
  the same step that reads the configuration it forwards with, and refuses a
  mismatch with `409 FERRUM_BFF_GATEWAY_TARGET_CHANGED` before signing a token
  or forwarding anything. A multi-request operation therefore stays on its
  original gateway or stops: the next page of a listing, a membership plan's
  apply or rollback, the apply-status poll, a guarded write's verification
  read and `PUT`, and a draft from a tab that has not noticed the change are
  all refused.
- A settings save from a tab opened against a replaced target is refused the
  same way. The form resubmits every field it was seeded with, `adminUrl`
  included, so otherwise a stale tab saving only a timeout would silently
  revert the other administrator's change.
- A page that sees any other target (from its own settings save, the 60-second
  session check, or the `409`) **retires**. It sends no further gateway
  requests, stops live-apply monitoring, discards cached reads, and unmounts
  the workspace (editors, drafts, dialogs, and the capability provider's
  health observation) in favor of a "Gateway target changed" screen. Only a
  reload leaves it, and the reload binds the new target with nothing carried
  over. The `409` retires the page by its `code` even if an intermediary
  dropped the header, so a refused read never lands on a "try again" state
  that every retry would also fail.
- A refresh, save, or session check that reports the same target changes
  nothing, so drafts survive ordinary refreshes and other settings saves.

Runtime settings are off by default, and a disallowed origin is refused before
anything changes. A request that declares no target (for example a script
calling the BFF directly) is not bound and goes to the current target. The
target header is never forwarded to the gateway.

### Guarded-write verification policy (#542)

The initial strong-ETag requirement is an additional verification
condition within the same captured namespace, resource, and gateway target;
it changes none of the identity or authorization fences above. A guarded
replacement or deletion whose initial fresh read has no usable validator is
refused before writing; see
[concurrent-edits.md](concurrent-edits.md#without-a-tag).
