# Client-side capability model

Foundry shows a mutation surface read-only when it already knows the write
would be refused. The model **mirrors** the gateway's authorization matrix; it
never replaces it. Ferrum Edge and the BFF still authorize every request, and
the ordinary API error dialog still reports an unexpected denial.

The model lives in `src/lib/capabilities.ts`, is published by
`CapabilityProvider` (`src/stores/capabilities.tsx`), and is read with
`useCapabilities()`.

## Inputs

Every verdict comes from seven facts, from two reads the UI already makes:

| Fact | Source |
| --- | --- |
| `role` | `principal.role` from the Foundry session (`GET /api/auth/session`): `viewer`, `operator`, or `admin`. Checked with `isGatewayRole()`, so an unexpected value becomes `null` |
| `namespaceScoped` | whether the same principal carries `namespaces`: `true` for an array of grants, `false` when the BFF omits it (an unrestricted admin), `null` while the session is unknown or the value has another shape |
| `mode` | `mode` from the authenticated gateway health snapshot (`GET /health`) |
| `adminWritesEnabled` | `admin_writes_enabled` from the same snapshot |
| `status` | `status` from the same snapshot (`ok` / `degraded` / `starting` / `unavailable` / `draining`) |
| `adminReadOnly` | `true` once a snapshot proved `FERRUM_ADMIN_READ_ONLY` (`provesAdminReadOnly()`), until a newer one reports `admin_writes_enabled: true`; anything else concludes nothing |
| `auditAloneBlocksWrites` | `auditAloneBlocksWrites()` on the same snapshot: `true` when writes are disabled, `audit_pipeline` reports `policy: fail_closed` and `available: false`, and the snapshot shows no disconnected database or failover topology that refuses writes |

`CapabilityProvider` reads one health snapshot for the whole workspace and
accepts it only while `resolveReadState` reports `loaded`. A stale or failed
read adds nothing.

The **newest snapshot that loaded is kept for the life of the provider**, until
a newer one loads. Newer means that its read started later (`healthPosition()`
in `src/api/healthOrder.ts`), whatever the browser's clock says. The health
cache holds one snapshot per namespace, so a namespace switch can show an older
one; it changes no fact. The Health Status and Audit Log pages show the kept
snapshot instead of an older one, or of none, until a newer read ends
(`useNewestHealth()`). The provider sees only the reads of the selected
namespace. A failure it saw counts on both pages, also after a switch, until a
newer read loads. A gateway's mode
and `FERRUM_ADMIN_READ_ONLY` are fixed at startup. Its database, failover and
audit state are not, so `adminWritesEnabled` can change while the gateway runs.
A failed background refetch (`useHealth` has `staleTime: 30_000` and refetches
on window focus) must not flip a form between read-only and editable. Until a
read has loaded, the facts are `null`. If the
BFF is pointed at another gateway, `GatewayTargetGate` unmounts the provider
with the rest of the workspace, so one gateway's mode is never shown as
another's (see [Gateway target binding](authentication.md#gateway-target-binding)).

## Read truthfulness

A fact that has not been read is `null` and concludes nothing. An unknown role
or an unread health snapshot leaves every surface **enabled** and lets the
server answer. `useCapabilities()` returns the same outside a provider. Only a
positively observed denial makes a surface read-only, so the UI never draws an
authorization conclusion from a failed read.

## Gateway write gates

Ferrum Edge admits a mutation through one of three paths, and they are not
interchangeable. Each Foundry surface names the one it mirrors. Function names
below are in Ferrum Edge's `src/admin/mod.rs`.

| Gate | Upstream admission | What denies it |
| --- | --- | --- |
| `config-store` | `AdminState::admit_write`, reported in `/health` as `admin_writes_enabled = !admin_writes_currently_blocked()` | a read-only mode, an unavailable configuration database, a failover topology without `FERRUM_DB_FAILOVER_ALLOW_WRITES=true`, **or** a `fail_closed` audit pipeline that cannot record the event (see [Audit pipeline blocks](#audit-pipeline-blocks)) |
| `read-only-mode` | `AdminState::admit_non_config_db_write`: the read-only gate plus the database-availability gate, deliberately **not** the failover gate | a read-only mode |
| `none` | no write gate: reads, and `admit_audited_operation`, which only takes part in the audit handoff | nothing the UI can observe |

`resolveReadOnlyModeState()` classifies the `read-only-mode` gate.
`resolveGatewayWriteState()` runs it first, then falls back to
`admin_writes_enabled`:

| Observation | `read-only-mode` | `config-store` |
| --- | --- | --- |
| `mode` is `file`, `dp`, `mesh`, or `node_agent` | `read-only` | `read-only` |
| any other mode, `admin_writes_enabled === false`, `status === "ok"` now or in an earlier snapshot that `adminReadOnly` keeps | `read-only` | `read-only` |
| `admin_writes_enabled === false`, otherwise, and only the audit pipeline blocks writes | `unknown` | `unknown` |
| `admin_writes_enabled === false`, otherwise | `unknown` | `read-only` |
| `admin_writes_enabled === true` | `unknown` | `enabled` |
| neither observed | `unknown` | `unknown` |

The mode check runs first because it names a cause the operator can act on.
Those four modes always set `read_only: true` when they build `AdminState`
(`src/modes/file.rs`, `data_plane.rs`, `mesh/mod.rs`, `node_agent.rs`).
`database` and `cp` take the flag from `FERRUM_ADMIN_READ_ONLY`
(`database.rs`, `control_plane.rs`), which the mode string does not reveal.

On those two modes the flag can still be observed. The `/health` branch of
`handle_admin_request_inner` sets `status: "degraded"` when writes are blocked
**and** the process is not read-only. Edge's OpenAPI `HealthResponse` schema
says the same: intentional read-only mode does **not** set `degraded`. While
the gateway is not ready, it never answers `ok` either, whatever its write
state. So on a mode outside the
read-only set, `admin_writes_enabled === false` with `status: "ok"` positively
identifies `FERRUM_ADMIN_READ_ONLY`. Any other or unread `status` concludes
nothing.

A read-only gateway also reports `degraded` when something else is wrong, for
example its audit pipeline. The proof is therefore kept until a newer snapshot
reports `admin_writes_enabled: true`. If the first snapshot already shows such a
problem, the flag stays unknown (see
[Audit pipeline blocks](#audit-pipeline-blocks)).

A `read-only-mode` surface must **not** be gated on `admin_writes_enabled`
alone. That flag also includes the failover gate, which does not apply to the
independent TLS/ACME stores, so it would invent a denial the gateway does not
make.

### Audit pipeline blocks

With `FERRUM_ADMIN_AUDIT_ENABLED=true` and
`FERRUM_ADMIN_AUDIT_UNAVAILABLE_POLICY=fail_closed`, Edge refuses a mutation it
cannot record, with a `503` that names the policy. `/health` then reports
`admin_writes_enabled: false` from the last audit handoff, but `admit_write`
retries the handoff for every mutation that its other checks admit. After a
spool I/O error, the block ends only when another mutation succeeds in
recording its event.

So when the audit pipeline is the only cause the snapshot shows, and no
read-only mode is known, the `config-store` surfaces stay **enabled** and Edge
decides. A refused save shows Edge's error, and the first one Edge can record
goes through. The Status page shows "Admin writes blocked by audit" instead of
"Read-only admin", from the same facts as the forms. With any other cause
present, Edge refuses a `config-store` write before it tries the handoff, so
the audit card does not say that writes resume if Foundry knows of one. It
cannot know of `FERRUM_ADMIN_READ_ONLY` when the first snapshot it loads already
shows the audit outage: the surfaces are then enabled, the card says that writes
resume, and Edge refuses a save with `403`.

A namespace-scoped session's health summary carries no `audit_pipeline`
(see [Namespace route ceiling](authentication.md#namespace-route-ceiling)), so
its `config-store` surfaces stay read-only until `admin_writes_enabled` is
`true` again. The notice names all four causes.

## Surface matrix

Role requirements come from Edge's `body_consuming_route_role` and
`tls_route_required_role` in `src/admin/mod.rs`, not from the prose in
`openapi.yaml`. `viewer` reads. `operator` can also change proxies, upstreams,
plugin configs, and run operational endpoints. `admin` covers consumers,
credentials, API specs, TLS material, gateway trust, batch and restore, the
namespace registry, and audit.

| Surface | Minimum role | Gate | Upstream admission it mirrors |
| --- | --- | --- | --- |
| `proxies` | `operator` | `config-store` | `admit_write` on `POST/PUT/DELETE /proxies` |
| `upstreams` | `operator` | `config-store` | `admit_write` on `POST/PUT/DELETE /upstreams` |
| `pluginConfigs` | `operator` | `config-store` | `admit_write` on `POST/PUT/DELETE /plugins/config` |
| `operationalActions` (`POST /admin/tls/validate`) | `operator` | `none`, fleet-wide | no gate |
| `fleetOperations` (backend-capability refresh, mesh egress dry-run) | `operator` | `none`, fleet-wide; unavailable on `cp` and `node_agent` | role check only in `POST /backend-capabilities/refresh` and `POST /mesh/egress-scope/test`; a gateway with no proxy state then answers each with its own typed `503` (the refresh `{"error":"proxy_state unavailable in this mode"}`, the dry-run `{"error":"No proxy state available"}`), shown as unavailable (`gateway-unavailable`) with that reason, never as admitted |
| `tlsRotation` (`POST /admin/tls/rotate/{surface}`) | `operator` | `none`, fleet-wide | `admit_audited_operation` in `handle_rotate` |
| `consumers` | `admin` | `config-store` | `admit_write` on `POST/PUT/DELETE /consumers` |
| `consumerCredentials` | `admin` | `config-store` | `admit_write` on `/consumers/{id}/credentials/{type}` |
| `apiSpecs` | `admin` | `config-store` | `admit_write` on `/api-specs` |
| `namespaceRegistry` | `admin` | `config-store` | `admit_write` on `/namespaces` |
| `configBackup` (`POST /restore`) | `admin` | `config-store` | `admit_write` on `/restore`, after `require_db` in file/DP mode |
| `gatewayTrust` | `admin` | `config-store` | `admit_write` on `/gateway-trust-bundles` |
| `configExport` (`GET /backup`) | `admin` | `none` (denied on `node_agent`) | `handle_backup`: a read with no write gate; `node_agent` has no cached config |
| `tlsMaterial` (certificates, CA bundles, CRLs, OCSP, JWKS, ACME) | `admin` | `read-only-mode`, fleet-wide | `admit_non_config_db_write`, called by all 18 mutation handlers in `src/admin/tls_management.rs` |
| `bffSettings` (`PUT /api/settings`, BFF-local) | `admin` | `none`, fleet-wide | `requireRole('admin')` and the namespace-scope refusal in `server/routes/settings.ts`; never reaches the gateway |

A few rows need explaining.

**`configBackup` (`POST /restore`) reports a no-database precondition.** In
`file` and `dp` mode there is no configuration database, so `handle_restore`
calls `require_db` *before* `admit_write` and answers the documented
`503 {"error":"No database"}` rather than the read-only `403` the other
config-store writes return. The model still shows restore read-only, because
the mode is read-only, and the parity contract accepts that exact typed `503`
as an expected read-only outcome. A `503` is never treated as admitted: the
restore did not run, and a writable database gateway that answers `503` — or a
`2xx` from a surface the model treats as read-only — still fails the contract.

**`tlsMaterial` is `read-only-mode`, not `none`.** Managed TLS and ACME records
live in stores separate from the configuration database, so
`admin_writes_enabled` does not describe them. But every one of their 18
mutation handlers calls `admit_non_config_db_write`, which starts with the
read-only gate. On a `file`, `dp`, `mesh`, or `node_agent` gateway they return
`403 {"error":"Admin API is in read-only mode"}`, and so do `database` and `cp`
started with `FERRUM_ADMIN_READ_ONLY=true`, which the model detects as writes
disabled plus an `ok` status. Rotate and validate are exceptions:
rotate goes through `admit_audited_operation` and validate has no gate, so
neither applies the read-only gate and both stay available in every mode.

**`configExport` is `none`, except on `node_agent`.** `GET /backup` is a read,
and `handle_backup` applies no write gate. `file`, `dp`, and `mesh` keep a
`cached_config` and serve it when there is no configuration database.
`node_agent` builds `AdminState` with `db: None` and `cached_config: None`, so
`handle_backup` returns `503 {"error":"No database configured and no cached
config available"}` (`Database unavailable and no cached config` is the
different answer for a configured database that fails to load). The model denies export on that mode only. On every other read-only
mode, export stays available to an admin.

**Fleet-wide surfaces are refused to a namespace-scoped session.** The BFF
bounds a session that holds namespace grants to the routes its namespaces
scope, as Ferrum Edge v0.9.16+ bounds the `ns`-claim JWT it signs for one (see
[Namespace route ceiling](authentication.md#namespace-route-ceiling)).
Both refuse every `/admin/tls/*` route, so `tlsMaterial`, `tlsRotation`, and
`operationalActions` (the stateless TLS validation) are denied with
`blockedBy: "namespace-scope"` whatever the role and mode. `bffSettings` is
denied the same way, because
`PUT /api/settings` refuses a scoped session
(see [Runtime identity defaults](authentication.md#runtime-identity-defaults)).
It also refuses `/backend-capabilities/*` and `/mesh/*`, so `fleetOperations`
(the Cluster page's backend-capability refresh and the Mesh page's egress
dry-run) is denied the same way. The parity contract probes it with a mesh
egress dry-run, which a gateway without a mesh egress scope answers `404`.
That holds on database, file and data-plane gateways (the modes the contract
runs against); a control-plane or node-agent gateway answers `503`, and a mesh
gateway with an active egress scope answers `200`, so the probe is not valid
against those modes.
Only an observed grant denies: `namespaceScoped` that is `false` or `null`
concludes nothing.

**Fleet-wide views are withheld from a namespace-scoped session.** Metrics,
TLS, and Cluster read only fleet-global routes, so the ceiling would refuse
every read they make. `resolveFleetView()` denies each of them to a session
that holds namespace grants, with `blockedBy: "namespace-scope"`, and
`FleetViewGate` (`src/components/shared/FleetViewGate.tsx`) renders the page
title and that reason instead of the page, so none of its reads is sent. The
navigation hides them too. Mesh applies the same verdict to its fleet tabs
only: its Trust tab reads and writes the namespace-scoped gateway trust bundle
routes, so a scoped session keeps that tab, sees the reason in place of the
others, and sends none of their reads. Role and mode never decide a view: a
read the gateway withholds from a role stays a `ReadDeniedNotice` on the page.

The live-apply monitor follows the same rule. `/config/apply-status` is
fleet-global, so a scoped session's committed write is not polled; the banner
says live-apply verification is a fleet-level view instead
(`setNamespaceScopedSession` in `src/api/gatewayMetadata.ts`).

A role denial is reported first, then a namespace-scope denial, then a
gateway-mode denial: each is more fundamental and more stable than the next.

## Presentation

`src/components/shared/CapabilityGate.tsx` renders the verdict:

- `CapabilityNotice`: the visible reason, the surface's `headline` plus the
  `explanation`. It carries
  `data-capability-blocked="role" | "namespace-scope" | "gateway-read-only"`.
- `ReadOnlySurface`: the notice plus a `disabled` fieldset around a whole
  editing surface, linked to the notice with `aria-describedby`. It uses
  `display: contents` by default so layout is unchanged. Passing
  `contentClassName` gives it a real box, with `min-w-0`, because a fieldset
  inherits the browser's `min-width: min-content`, which Tailwind preflight does
  not reset.
- `WriteAction`: a single unavailable action with a short visible reason,
  linked with `aria-describedby`. The full explanation is included as visually
  hidden text, since a disabled control cannot be focused. The child gets
  `disabled: true` via `cloneElement`, so a denied button looks like other
  disabled controls.

A disabled control is never the only signal. Every read-only surface shows text
naming the role or gateway mode **before** the user edits anything. The reason
has `role="status"`, so a denial that appears after first paint is announced;
one present at first paint is not, which is why `aria-describedby` is also set.

`Input`, `Select` triggers, and the form `Checkbox` helpers use
`disabled:opacity-60 disabled:cursor-not-allowed`, so they look disabled inside
a `fieldset[disabled]` (which matches `:disabled`). HTTP-method chip labels
wrap an `sr-only` checkbox, so they use `has-[:disabled]:` to drop
`cursor-pointer` and hover styles. Native textareas under the fieldset are
styled in `src/styles/globals.css`.

Forms also refuse to submit while their capability is denied, so a
programmatic submit cannot get past the presentation.

### A read-only surface never shows less than the editable one

The `disabled` fieldset covers editing controls. Anything the role may still
**read** stays reachable:

- Collapsible sections are forced open.
  `useCollapsibleFormValidation(sections, readOnly)` opens every section,
  because the section toggle is a `<button>` the fieldset also disables, so a
  collapsed section could never be opened.
- The **Cancel** button sits outside the fieldset, so there is always a way
  back. Only the submit button is disabled.

## Adding a surface

1. Add the key to `CapabilitySurface` and a descriptor to `SURFACES`. Take
   `minimumRole` from `body_consuming_route_role` / `tls_route_required_role`
   in ferrum-edge `src/admin/mod.rs`, not from `openapi.yaml` prose. Choose
   `gate` from the admission function the handler calls: `admit_write` →
   `config-store`, `admit_non_config_db_write` → `read-only-mode`,
   `admit_audited_operation` or none → `none`. Write the `headline` as a full
   sentence: an editing surface is "read-only", a one-off action is
   "unavailable". Set `fleetWide: true` when the BFF refuses the write to a
   session holding namespace grants (`server/proxy-path.ts`). A page that
   only reads fleet-global routes is a `FleetView` instead, wrapped in
   `FleetViewGate`; a page that mixes them gates only its fleet-global tabs
   with `resolveFleetView()`, as Mesh does.
2. Read it with `useCapabilities()` and render `CapabilityNotice`,
   `ReadOnlySurface`, or `WriteAction`.
3. Guard the mutation handler with `if (!capability.allowed) return;`. Guard the
   *mutation*, not the button, when one control does both a read and a write.
4. Add the row to `src/lib/capabilities.test.ts` (the three gate lists must
   still partition `CAPABILITY_SURFACES`), and to
   `scripts/mock-admin-gateway.mjs` if the gateway refuses it in a read-only
   mode.
5. Add a parity probe to `WRITE_PROBES` in
   `scripts/capability-parity-contract.mjs`: a request that reaches the same
   role check and admission gate as the real write. Prefer a request that
   cannot change anything; a `DELETE` must use the reserved probe id and expect
   `404`. If the surface never reaches the gateway, list it in
   `BFF_ONLY_SURFACES` instead. The contract refuses to run while a surface has
   no probe.

## Drift

The role/mode matrix is copied from ferrum-edge by hand. CI checks the copy
against the pinned gateway image (`edge.image`, see
[compatibility.md](compatibility.md)) with
`scripts/capability-parity-contract.mjs`. As `viewer`, `operator`, and `admin`,
it sends each gateway-backed surface a probe that passes the same role check
and write gate as the surface's real writes, and fails when the gateway's
answer disagrees with `resolveCapability`: an allowed surface refused, a denied
one admitted, a different required role named, or a read-only denial missing.
`capabilityRequirement()` exposes each surface's role and gate, so the contract
compares against this model rather than a second copy.

- Every probe names the exact answer an admitted request gets
  (`admittedStatus`); any other answer, and every `5xx`, fails an allowed
  surface. `DELETE` probes must return `404`; a successful deletion fails the
  contract.
- A surface whose actions reach different handlers has a probe per handler:
  `fleetOperations` probes both the mesh egress dry-run and the backend
  capability refresh (`ADDITIONAL_WRITE_PROBES`).
- Typed outcomes that are not admissions are accepted only where the model
  predicts them: the `POST /restore` probe in `file`/`dp` mode may answer the
  documented `503 {"error":"No database"}` instead of the read-only `403`
  (an unavailable no-writable-store outcome), and on a gateway without proxy
  state each fleet operation must answer its own typed `503`
  (`gateway-unavailable`). Any other `503` fails.
- Writable runs require `FERRUM_DEMO_CONFIRM_TARGET` to name the gateway and
  namespace exactly, and must only target a disposable gateway.
- It runs against a writable `database` gateway (inside
  `npm run test:gateway-contract`, on SQLite in Pinned Gateway Contract and on
  PostgreSQL, MySQL and MongoDB in Gateway Modes), against a second container
  started with `FERRUM_ADMIN_READ_ONLY=true`, against a writable control plane
  and, read-only by mode, against `file`, the `dp` of a CP + DP pair and a
  `mesh` sidecar (Gateway Modes). It first proves the gateway is in the
  expected mode, so it cannot pass vacuously.
- Every check runs twice. As an **unrestricted** principal, fleet-global probes
  and `/health` are signed without an `ns` claim, as the BFF signs them; routes
  that address a namespace carry one, because both gateways set
  `FERRUM_ADMIN_REQUIRE_NAMESPACE_CLAIM`. As a **namespace-scoped** principal,
  every request carries the claim, and the facts come from the scoped `/health`
  reduced by the BFF's `projectHealthSummary`; any fact it carries must equal
  the unrestricted reading. A probe the BFF's ceiling refuses
  (`proxyPathIsAllowedForNamespace`) is not sent, and the model must withhold
  it: a write by a role or namespace-scope verdict, a read by a denied
  `FleetView`. Every probe the ceiling forwards is compared with the gateway as
  above, so on Edge v0.9.16+ a route the BFF forwards but Edge refuses to an
  `ns`-claim JWT fails the contract. The same contract passes against Edge
  v0.9.15, which admits such a JWT everywhere and answers its `/health` with
  the detailed tier, and against v0.9.16+, which answers with the tenant
  tier.

The MCP tool catalog read (`GET /proxies/{id}/mcp/tools`) is also probed as a
viewer-readable, namespace-scoped endpoint. Its disposable missing-proxy probe
must reach the handler: a `404` whose body is the handler's own
`{"error":"Proxy not found"}`, not a router's generic `Not Found`. The proxy
page's MCP Tools tab renders that read for every role; its per-tool policy
edit is a plugin configuration write, so it follows the `pluginConfigs`
verdict (`operator` and up, `config-store` gate) that the existing plugin
configuration write probes already cover, and adds no surface of its own.

The contract also checks reads, because a denial must not look like missing
data. Every role must get real collections for the launch surfaces, and a read
the gateway withholds from a role (TLS inventory and trust bundles below
`operator`, the audit log below `admin`) must be an explicit `403` naming the
role. `ReadStateNotice` and the TLS page show such a `403` as a denial
(`ReadDeniedNotice`), never as an empty list or a missing feature. The proxy,
upstream, consumer and plugin lists and detail pages, Health, and Metrics
render every failed read through `ReadStateNotice` (#680). The TLS
inventory read is a fleet view, so a namespace-scoped principal never sends it.

Not checked: `node_agent` mode (it needs Kubernetes and eBPF, which no CI
runner provides; the mock admin gateway reproduces its refusals), the
failover-topology gate, and any Edge release other than the supported one. When the Edge pin moves, the contract re-runs against the new
image; a disagreement is a model change to review against ferrum-edge
`src/admin/mod.rs`, not a probe to relax. `bffSettings` never reaches the
gateway and is covered by the BFF's own tests.

## Reproducing locally

`scripts/mock-admin-gateway.mjs` reports the configured mode and enforces the
matching refusals, including `/admin/tls/*` writes but not rotate and validate,
so both kinds of denial can be reproduced without a gateway build:

```bash
# read-only admin API: /health reports file mode, config and managed TLS
# writes return 403, rotate and validate still work
MOCK_GATEWAY_MODE=file node scripts/mock-admin-gateway.mjs

# viewer session: the BFF signs a viewer JWT
FERRUM_JWT_ROLE=viewer npm run dev
```
