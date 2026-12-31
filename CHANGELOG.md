# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **Recorded the Foundry v1.7.0 publication and updated the starter default.**
  `deploy/starter/compose.yaml` now defaults `FOUNDRY_IMAGE` (both `foundry`
  and `demo-backend`) to the published v1.7.0 multi-arch index
  (`ferrumedge/ferrum-foundry@sha256:331cf91b705cbb074ecb06a919648afa69eae714abc57286afa641e17461ba04`).
  `docs/compatibility.json` records the publication: `status: released`, the
  tag source (`0f57d2e9a2f927803e4ee0bcd5598982f55fa8f1`), image index, platform
  manifests, registries, and GitHub release `505884696`, with the qualifying
  `Release` run `53045654328` (attempt 1, `Pre-publication Gates`) in
  `qualification`. The finalized copy is
  `docs/release-notes/v1.7.0.compatibility.json`, which
  `docs/release-notes/v1.7.0.md` now links to. The compatibility guide, README,
  getting started, starter README, and release-security docs no longer describe
  v1.7.0 as a pending candidate.

## [1.7.0] - 2026-12-31

### Changed

- **Paired with Ferrum Edge v1.7.0 and `contracts-edge-1.7.0`.** The
  compatibility record, the starter's demo gateway, the local-run command and
  the vendored contracts move from Edge v1.6.0 to v1.7.0. Every table read from
  Edge source was read again at the new release, and none of the values that
  Foundry uses changes. Edge v1.7.0 has no database migration and no Admin API
  change. It changes only AI plugins, which can now refuse requests and answers
  that v1.6.0 let through, and it fixes
  [GHSA-7qw3-mh9h-85g8](https://github.com/ferrum-edge/ferrum-edge/security/advisories/GHSA-7qw3-mh9h-85g8).
  The changes that matter for Foundry are in
  [Admin API changes in v1.7.0](docs/compatibility.md#admin-api-changes-in-v170).
- The plugin template guide describes the `ai_semantic_firewall` and
  `ai_tool_governor` templates. The templates are unchanged, but Edge v1.7.0 reads
  and refuses more with them ([plugin templates](docs/plugin-defaults.md)).
- **Recorded the Foundry v1.6.0 publication and updated the starter default.**
  `deploy/starter/compose.yaml` now defaults `FOUNDRY_IMAGE` (both `foundry`
  and `demo-backend`) to the published v1.6.0 multi-arch index
  (`ferrumedge/ferrum-foundry@sha256:956b4758726fec5ba00a5ea947b5ce7343683bfffe2f877b17cdbbb113522d24`).
  `docs/compatibility.json` records the publication: `status: released`, the
  tag source (`d1d9a6510c91c2632b914c48e2778eee5e2da8c2`), image index, platform
  manifests, registries, and GitHub release `503737339`, with the qualifying
  `Release` run `52725718244` (attempt 1, `Pre-publication Gates`) in
  `qualification`. The finalized copy is
  `docs/release-notes/v1.6.0.compatibility.json`, which
  `docs/release-notes/v1.6.0.md` now links to. The compatibility guide, README,
  getting started, starter README, and release-security docs no longer describe
  v1.6.0 as a pending candidate.

### Fixed

- The BFF's cache of signed admin tokens keeps to its 256 entries when many
  principals sign in or renew at once. Requests that signed concurrently could
  grow it past that bound, and renewing one principal's token in a full cache
  could drop another principal's still-valid token.

### Security

- `glob` moves to 15.0.20 (GHSA-hp5p-9wvv-f553, GHSA-c2rc-mfgr-7g6v,
  GHSA-ph72-6qx5-m2gq, GHSA-w4g8-mp59-hhc3). Some `ignore` patterns could fail to
  exclude files. Foundry loads the package through `@fastify/static` to list its own
  built files, with a fixed pattern and a relative `ignore` that none of these affect.

## [1.6.0] - 2026-12-30

### Changed

- **Paired with Ferrum Edge v1.6.0 and `contracts-edge-1.6.0`.** The
  compatibility record, the starter's demo gateway, the local-run command and
  the vendored contracts move from Edge v1.5.0 to v1.6.0. Every table read from
  Edge source was read again at the new release, and none of the values that
  Foundry uses changes. Edge v1.6.0 has no database migration, but it refuses some
  configurations that v1.5.0 accepted: check yours before you upgrade the gateway.
  The changes that matter for Foundry are in
  [Admin API changes in v1.6.0](docs/compatibility.md#admin-api-changes-in-v160).
- **Recorded the Foundry v1.5.0 publication and updated the starter default.**
  `deploy/starter/compose.yaml` now defaults `FOUNDRY_IMAGE` (both `foundry`
  and `demo-backend`) to the published v1.5.0 multi-arch index
  (`ferrumedge/ferrum-foundry@sha256:8cb67683cf25e9f00e2332bcc50cc6b47b63c70b24bc674cbd95527a178e4167`).
  `docs/compatibility.json` records the publication: `status: released`, the
  tag source (`e50f3bc3a26ff9d82930c53483e20cc7bd8fce62`), image index, platform
  manifests, registries, and GitHub release `502211109`, with the qualifying
  `Release` run `52498493611` (attempt 1, `Pre-publication Gates`) in
  `qualification`. The finalized copy is
  `docs/release-notes/v1.5.0.compatibility.json`, which
  `docs/release-notes/v1.5.0.md` now links to. The compatibility guide, README,
  getting started, starter README, and release-security docs no longer describe
  v1.5.0 as a pending candidate.
- `main` images are published only after every other CI job has passed. Gateway
  Modes, Critical Journeys on Firefox and WebKit, and Qualification Source are
  now among them. The two publishing jobs run in the `main-images` GitHub
  environment. Its deployment policy, and Docker Hub secrets of its own, are
  optional owner settings ([release security](docs/release-security.md#publishing)).

### Fixed

- The guided CORS view no longer refuses credentials with a wildcard origin.
  Edge accepts that policy, logs a warning and disables credentials, so Foundry
  shows the same as a warning at the field and saves the policy.
- Configuration forms stay usable when the detailed health snapshot shows a
  `fail_closed` audit pipeline as the only thing that blocks admin writes, and
  Foundry has not already seen that the gateway is read-only. Edge tries the
  audit handoff again on every mutation that nothing else blocks, so a form that
  sent none could keep the gateway blocked. The Status page then shows "Admin
  writes blocked by audit" instead of "Read-only admin". An outage in the first
  snapshot hides `FERRUM_ADMIN_READ_ONLY`; Edge then refuses the save with a
  `403`. A namespace-scoped session's health summary has no audit section, so
  its forms stay read-only, and the notice names the audit pipeline as a
  possible cause.
- API spec imports and replacements, and ACME orders, finalizations and
  renewals, show Edge's own error when its audit policy refuses them, instead
  of reporting an unknown outcome.
- Rotating a managed TLS record is refused when its fingerprint or creation time
  changed after the dialog was opened, as deleting it already is.
- After a namespace switch, the Health Status and Audit Log pages show the newest
  health snapshot until a newer read ends, instead of an older one cached for
  that namespace or none.

### Security

- `minimatch` moves to 11.0.31 (GHSA-p9q2-3w37-w9wr). A crafted file name pattern
  could use a lot of CPU time. Foundry loads the package through `@fastify/static`
  and passes it no pattern from a request.

## [1.5.0] - 2026-12-29

### Changed

- **Paired with Ferrum Edge v1.5.0 and `contracts-edge-1.5.0`.** The
  compatibility record, the starter's demo gateway, the local-run command and
  the vendored contracts move from Edge v1.4.0 to v1.5.0. Every table read from
  Edge source was read again at the new release, and none of them changes. Edge
  v1.5.0 migrates its database: back it up before you upgrade the gateway. The
  changes that matter for Foundry are in
  [Admin API changes in v1.5.0](docs/compatibility.md#admin-api-changes-in-v150).
- **Playwright 1.66.1.** `@playwright/test` moves from 1.66.0, so the browser
  engines in the compatibility record move with it.
- **Recorded the Foundry v1.4.0 publication and updated the starter default.**
  `deploy/starter/compose.yaml` now defaults `FOUNDRY_IMAGE` (both `foundry`
  and `demo-backend`) to the published v1.4.0 multi-arch index
  (`ferrumedge/ferrum-foundry@sha256:5d07d1a0facb942d0ed51781f0e815356f8e72f5aa36ff703085745de8815fe1`).
  `docs/compatibility.json` records the publication: `status: released`, the
  tag source (`bc1e78a0b7f2afbe19eb257d1845a6d3799cd263`), image index, platform
  manifests, registries, and GitHub release `497859485`, with the qualifying
  `Release` run `51868481836` (attempt 1, `Pre-publication Gates`) in
  `qualification`. The finalized copy is
  `docs/release-notes/v1.4.0.compatibility.json`, which
  `docs/release-notes/v1.4.0.md` now links to. The compatibility guide, README,
  getting started, starter README, and release-security docs no longer describe
  v1.4.0 as a pending candidate.

## [1.4.0] - 2026-12-26

All Ferrum products are released as 1.4.0 together, so there is no Foundry
1.3.0.

### Changed

- **Paired with Ferrum Edge v1.4.0 and `contracts-edge-1.4.0`.** The
  compatibility record, the starter's demo gateway, the local-run command and
  the vendored contracts move from Edge v1.2.0 to v1.4.0. Every table read from
  Edge source was read again at the new release, and none of them changes. The
  changes of Edge v1.2.1, v1.3.0 and v1.4.0 that matter for Foundry are in
  [Admin API changes in v1.4.0](docs/compatibility.md#admin-api-changes-in-v140).
- **Recorded the Foundry v1.2.0 publication and updated the starter default.**
  `deploy/starter/compose.yaml` now defaults `FOUNDRY_IMAGE` (both `foundry`
  and `demo-backend`) to the published v1.2.0 multi-arch index
  (`ferrumedge/ferrum-foundry@sha256:0190c2abb2ddc52be26a9989f03ab41dd13f0165790b423808ba17664fc73214`).
  `docs/compatibility.json` records the publication: `status: released`, the
  tag source (`29e011c0698d126ddd16027d1761dc3df9415445`), image index, platform
  manifests, registries, and GitHub release `493503503`, with the qualifying
  `Release` run `51162575719` (attempt 1, `Pre-publication Gates`) in
  `qualification`. The finalized copy is
  `docs/release-notes/v1.2.0.compatibility.json`, which
  `docs/release-notes/v1.2.0.md` now links to. The compatibility guide, README,
  getting started, starter README, and release-security docs no longer describe
  v1.2.0 as a pending candidate.
- The namespace list is read in pages of 1,000 names instead of 250. For a
  namespace-scoped session with up to 1,000 namespaces, the BFF now scans the
  gateway's registry once per load (#867).
- The proxy list makes one plugin request, not up to eight, in a namespace with
  more than 2,000 plugin configurations. The Plugins column still shows `n/a`
  (#866).
- Opening an API spec from its proxy reads that proxy's spec only, not every
  spec in the namespace. If the proxy no longer has that spec, the page says so
  and searches the list for it (#871).
- The Consumers tab of a proxy and the Matched Proxies tab of a consumer show
  matches 50 at a time. The complete result is still evaluated and counted.
  Changing the page returns focus to the results and announces the range (#873).
- Consumer access for a proxy is worked out with its plugins and ACL lists
  prepared once, not once per consumer. Decisions and reasons are unchanged
  (#869).
- The plugin form parses a configuration draft once, and a guided edit is
  written once (#872). The metrics route table parses only the request latency
  it shows (#868).

### Fixed

- A restore that Edge refuses lists what is wrong with the backup. Before, the
  message said only that the validation failed. The first 10 errors are shown,
  with the number of the others.
- The Status page warns when a data plane's control plane cannot read its own
  database (`cp_source_unavailable` in `dp_config`, Edge v1.2.0 and later).
  Before, the page stayed green, because Edge keeps its overall status `ok`
  until `max_stale_seconds` is reached.
- Relative links in the release notes, the `](<...>)` form included, point at the
  tagged files on the GitHub release page. Before, they led to pages that do not
  exist.
- Saving an upstream checks the path of every target, not only of the target
  being edited, and names each one Edge would refuse. Before, a path with `?`,
  `#` or whitespace stored before Edge v1.2.0 made any other change to the
  upstream fail with a `400`.
- The v1.2.0 upgrade notes: deleting a proxy that an API spec owns still deletes
  its upstream, the starter's new files are merged and not copied over local
  settings, a demotion needs new group claims from the identity provider, and a
  direct restore on standalone MongoDB also needs `confirm=true`.
- The compatibility guide and record say that the `redis_key_prefix` rule binds
  namespace-bounded operators, not admins.
- Upstream target weights and the service-discovery default weight must be whole
  numbers from 1 to 65535, as Ferrum Edge requires. Before, the form accepted 0
  and larger values, which Edge refuses (#863).
- A mistyped status code in a proxy's retry or circuit-breaker list stays in the
  field with an error and blocks the save. Before, it was dropped without
  notice. The other circuit-breaker and retry numbers are checked against Edge's
  limits too, so a stored value outside them must be corrected before the proxy
  can be saved (#870).
- Getting started no longer sends production users to the demo backend. It marks
  the walkthrough as demo-only and explains how to use and verify your own
  gateway and backend (#864).
- The data-loading guide lists the query parameters that the paired gateway
  accepts and which of them Foundry sends (#865).

## [1.2.0] - 2026-12-22

### Security

- Updated transitive `semver` to the fixed 6.3.2 and 7.8.6 releases and
  pinned the Debian runtime updates for `login.defs` and `passwd`.

- **Upgraded glibc in the runtime image for `CVE-2026-136270`.** The runtime
  stage now also upgrades `libc6` and `libc-bin` to the Debian 13 point release
  `2.41-12+deb13u6`, pinned by exact version like the other upgraded packages,
  clearing the high-severity glibc privilege escalation that the Container Gate
  Trivy scan reports against `2.41-12+deb13u5` in the pinned
  `node:24-trixie-slim` digest.

### Changed

- **Paired with Ferrum Edge v1.2.0 and `contracts-edge-1.2.0`.** The
  compatibility record, the starter's demo gateway, the local-run command and
  the vendored contracts move from Edge v1.1.0 to v1.2.0. Every table read from
  Edge source was read again at the new release. The three `proxy_alerts` rules
  below move into `PLUGIN_SENSITIVITY`; the guided `key_auth` description says
  that a header is removed in every spelling; two schema digests change with
  their description text; the route, priority and metrics tables keep their
  values. The changes that matter for Foundry are in
  [Admin API changes in v1.2.0](docs/compatibility.md#admin-api-changes-in-v120).

- **The proxy and target forms refuse a path that Edge refuses.** Ferrum Edge
  v1.2.0 answers `400` for a proxy `backend_path` or an upstream target `path`
  with `?`, `#` or whitespace (ferrum-edge#7894). Both forms now say so next to
  the field and do not send the request.

- **The Status page shows how old a control plane's configuration source is.**
  The data-plane configuration card shows `cp_source_stale_seconds`, which Edge
  v1.2.0 reports while the control plane cannot read its database
  (ferrum-edge#7904).

- **Playwright 1.66.0.** `@playwright/test` moves from 1.65.1, so the browser
  engines in the compatibility record move with it.

- **Recorded the Foundry v1.1.0 publication and updated the starter default.**
  `deploy/starter/compose.yaml` now defaults `FOUNDRY_IMAGE` (both `foundry`
  and `demo-backend`) to the published v1.1.0 multi-arch index
  (`ferrumedge/ferrum-foundry@sha256:8a3fba340b5cb0b3df29e3e584c0b0de34fb6242e9e9922c98c18f65e9c8cff4`).
  `docs/compatibility.json` records the publication: `status: released`, the
  tag source (`922bb6eeac644baa74fbd5b39444b4d548746e9c`), image index, platform
  manifests, registries, and GitHub release `472098917`, with the qualifying
  `Release` run `47794173548` (attempt 2, `Pre-publication Gates`) in
  `qualification`. A finalized copy that stays put when the rolling record
  moves to the next candidate is kept at
  `docs/release-notes/v1.1.0.compatibility.json`, which `docs/release-notes/v1.1.0.md`
  now links to instead of the rolling record on `main`. The compatibility guide,
  README, getting started, starter README, and release-security docs no longer
  describe v1.1.0 as a pending candidate or ask for a locally built image.
- **Dependabot proposes Playwright updates on their own pull request (#842).**
  `@playwright/test` (with `playwright` and `playwright-core`) is now its own
  `playwright` Dependabot group, for every update type, and is excluded from
  the weekly `npm-minor-and-patch` group. The Playwright version names the
  browser builds the compatibility record lists, so a bump now lands only
  together with `tested.browsers` and the Browser row of
  `docs/compatibility.md` (or waits for the next release candidate's record)
  instead of being removed by hand from the shared group pull request, as in
  #793. `scripts/supported-pairing.test.mjs` checks the grouping.
- **Foundry withholds the native PagerDuty and Opsgenie alert credentials (#840,
  #848).** Ferrum Edge v1.2.0 (ferrum-edge#7613) classifies `proxy_alerts`
  `channels.*.api_url` as an endpoint URL and `channels.*.routing_key` and
  `channels.*.api_key` as secrets, and Foundry applies the same rules: the
  redaction of a failed write and the conflict dialog treat the three fields as
  Edge does (a non-URL `api_url` is withheld whole), and for a non-admin role a
  URL-shaped `api_url` placeholder blocks the save instead of only warning. A
  rule Edge `main` adds before its release can be listed in the new
  `UNRELEASED_PLUGIN_SENSITIVITY`, which the Edge main drift check includes and
  the pinned check does not. The list is empty in this release.

- **The starter demo and the development BFF answer only on their own names.**
  Both listen on loopback and served a request whatever its `Host`. The demo
  proxy now answers on `localhost`, `127.0.0.1` and `[::1]`, and the BFF outside
  `NODE_ENV=production` on the loopback names, the address `FERRUM_BIND_ADDRESS`
  names (any IP address for `0.0.0.0` or `::`), and the host of `VITE_BFF_URL`.
  Any other `Host` gets `421`. `npm run dev`, the documented demo URLs and an
  SSH tunnel opened on `localhost` work as before. A BFF that Vite reaches by
  another name, such as a container name, needs `VITE_BFF_URL` set for the BFF
  too. A running demo picks the change up with
  `docker compose --profile demo restart demo-proxy`. The production profile and
  the image are unchanged.

### Fixed

- **The starter says that Sign out leaves the identity provider signed in,
  and how to end that session (#820).** `/oauth2/sign_out` clears only
  oauth2-proxy's cookie, so with Keycloak, Entra, Okta or another provider
  that keeps a session, the next **Continue with SSO** signed the same user
  back in without a password. `oauth2-proxy.env.example` now documents
  `OAUTH2_PROXY_BACKEND_LOGOUT_URL` (commented, with Keycloak's endpoint as the
  example), and the starter README, `docs/deployment.md` §3 and the production
  checklist explain it, the browser-redirect alternative
  (`FERRUM_AUTH_LOGOUT_URL=/oauth2/sign_out?rd=...` with `{id_token}`) for
  providers such as Okta, and that oauth2-proxy and nginx must be recreated,
  not restarted, to pick it up. No default changes: the logout endpoint is
  provider-specific and not required. Instead the starter preflight, for the
  production profile, prints a non-fatal `WARN` (exit code unchanged) when
  neither `OAUTH2_PROXY_BACKEND_LOGOUT_URL` (read from `oauth2-proxy.env` next
  to the `--env` file) nor an absolute `rd=` URL on `FERRUM_AUTH_LOGOUT_URL` is
  set. The preflight takes `--profile production|demo` (default `production`);
  the demo commands in the docs and CI now pass `--profile demo`, which never
  warns.

- **Saving an upstream with an unfinished target edit no longer drops it
  (#821).** The upstream's target list is built from committed rows only, so
  **Create Upstream** or **Update Upstream** clicked (or Enter pressed in
  another field) while an inline **Add Target** or **Edit target** editor was
  open saved the old list and, on create, left the page. The save is now held
  with "Finish the target you are adding/editing" until the editor's
  **Add Target**, **Update Target** or **Cancel** is used.

- **A stored consistent-hashing upstream with no hash key can be edited
  without re-entering one (#822).** Edge defaults the upstream `hash_on` to
  `ip` and treats `null`, an omitted key and `""` alike, but the form seeded
  such an upstream's required **Hash On** field blank, so a name-only edit was
  refused until the operator typed `ip`. The field now shows the effective
  `ip`, and while it still reads `ip` the save writes the key back as it was
  read (omitted, or the stored string). A new upstream, or one switched to
  consistent hashing, still asks for a key.

- **The agent dispatch launchers no longer pick up CLI configuration from the
  worktree.** Each launcher under `.agents/skills` starts its CLI with project
  configuration turned off, and stops when the worktree adds or changes a file
  such a CLI loads, compared with the default branch; pass
  `--allow-agent-config-changes` for a branch you wrote or fully reviewed.
  `scripts/agent-launchers.test.mjs` runs the launcher tests. Repository tooling
  only.

- **`docs/deployment.md` states the startup refusals the BFF actually makes
  (#819).** The placeholder-secret refusal covers `FERRUM_JWT_SECRET` and the
  secret the selected `FERRUM_AUTH_MODE` reads, not the other mode's secret,
  and an empty optional variable (such as `FERRUM_JWT_ISSUER=`) takes its
  default rather than failing startup. Behaviour is unchanged; config tests
  now pin both rules.

- **Saving an upstream keeps the selected discovery provider's service name
  (#798).** The upstream editor seeded **Service Name** from the first provider
  block that had one (DNS-SD, then Kubernetes, Consul, mesh), so an upstream
  that also retained another provider's block saved that provider's name into
  the selected provider and redirected discovery to a different service. It is
  now read from the selected provider's block only.

- **The Dashboard no longer presents the gateway process's resource counts as
  the selected namespace's (#826).** The Proxies, Consumers, Upstreams and
  Plugins cards come from `/admin/metrics`, which counts the configuration the
  gateway process has loaded (its own `FERRUM_NAMESPACE`) whatever namespace is
  selected, but the page called itself an overview "for namespace" the
  selection. The description now names the selection separately, and the
  cards say which namespace they count (`/health` → `namespace.active`, now
  refreshed on the Dashboard's metrics interval) and, when it differs, that it
  is not the selected one.

- **"Set a value" on an omitted guided enum keeps the dropdown (#803).** Opting
  in `rate_limiting`'s `limit_by`, `sync_mode`, or `redis_failure_policy` set
  it to an empty string, which the guided view took for an unmodelled spelling:
  the editor fell back to raw JSON and allowed a save Edge refuses with `400`.
  It now selects the value omission already means (`ip`, `local`,
  `local_fallback`) and stays guided. The enum dropdowns are named by their
  visible labels, and a guided checkbox with an error (the CORS
  wildcard-origin credentials rule) carries `aria-invalid` and
  `aria-describedby`.

- **Deleting a proxy keeps its upstream (#806).** Edge's `DELETE /proxies/{id}`
  also deletes a hand-owned upstream that no other proxy or mesh route
  references, unless told not to. Confirming **Delete Proxy** therefore also
  removed a separately managed upstream the dialog never named, including
  changes another administrator had just saved to it, which no `If-Match` on
  the proxy can protect. Foundry now sends `cleanup_orphaned_upstream=false`
  on every proxy delete, and the confirmation for a hand-managed proxy says
  that its upstream is kept. A spec-owned proxy's spec cascade is unchanged.

- **On a gateway whose namespace registry is empty, the header selects the
  namespace the gateway serves (#827).** A `mesh` gateway before Ferrum Edge
  v1.2.0 answers `GET /namespaces` with no rows while `/health` reports the
  namespace it serves (`namespace.active`), so the selector was disabled on "No
  namespaces available" and every configuration page read the empty default
  `ferrum`. When the registry read succeeds with no rows, the header now offers
  and selects the served namespace, subject to the session's namespace grants.
  It reads the `/health` snapshot the capability model already loads; with no
  served namespace, or a failed health read, the empty state is unchanged.

- **The mobile sidebar focus test no longer races Radix's deferred focus
  restoration.** Radix returns focus from a zero-delay timer after the dialog
  unmounts, so the test could see the dialog gone while focus was still on
  `body`, failing the coverage gate intermittently. It now waits for focus to
  reach the toggle (bounded by `vi.waitFor`'s timeout), and a second case runs
  that timer 30 ms late so a non-waiting assertion fails every time (#800).

- **The starter's production profile re-checks sessions with the identity
  provider.** oauth2-proxy ran without `--cookie-refresh`, so it never
  consulted the provider after login, and a user the provider disabled or
  removed from a Ferrum group kept their Foundry role for the 7-day cookie
  lifetime. `deploy/starter/compose.yaml` now refreshes a session older than
  5 minutes (`--cookie-refresh`, `FOUNDRY_SESSION_REFRESH`) and expires one not
  refreshed for 12 hours (`--cookie-expire`, `FOUNDRY_SESSION_EXPIRE`); a
  disabled user is signed out on the next request after the refresh period,
  and a demotion takes effect then. `nginx/foundry.conf` returns the refreshed
  session cookie from the `/oauth2/auth` subrequest, one `Set-Cookie` per
  cookie part. `docs/authentication.md` and `docs/deployment.md` (§3 and the
  production checklist) document the intervals
  ([#818](https://github.com/ferrum-edge/ferrum-foundry/issues/818)).

- **Production `FERRUM_ADMIN_URL` examples name Ferrum Edge's admin HTTPS
  port, `9443` (#831).** The Kubernetes example in `docs/deployment.md`, its
  topology diagram, `docs/authentication.md`, the README production snippet,
  `deploy/starter/.env.example` and the starter preflight's hint used
  `https://…:9000`. Port `9000` is Edge's plaintext admin listener
  (`FERRUM_ADMIN_HTTP_PORT`), so a deployment copied from them never became
  Ready. The Kubernetes example now also uses the admin Service name of
  Edge's documented chart install (`ferrum-ferrum-gateway-admin`), with a
  comment and a note on the two admin ports.

- **`docs/capabilities.md` quotes the `503` body a node agent returns for
  configuration export (#832):** `No database configured and no cached config
  available`, not the configured-database-failure answer.

- **Graceful shutdown no longer times out on an idle keep-alive connection.**
  `server.close()` only reaps connections that are idle when it runs, so a
  request in flight at `SIGTERM` finished on a keep-alive connection that the
  client kept open, and the BFF waited out Node's 72 s keep-alive timeout,
  hit `FERRUM_SHUTDOWN_TIMEOUT` and exited 1 after a complete response. While
  closing, the BFF now closes each connection once its last response
  (pipelined ones included) has been handed to the OS, without Node's
  server-wide `closeIdleConnections()`, which would also cut off a response
  still queued behind a slow reader. Close also waits for responses on every
  address a `localhost` bind listens on, since Fastify does not wait for its
  secondary (`::1`) server. Requests still in flight remain bounded by the
  deadline (#802).

- **The starter's production login no longer fails with a 502 for ordinary
  identity-provider users.** oauth2-proxy keeps its tokens in the session
  cookie, and the login callback's `Set-Cookie` passes nginx's default 4 KiB
  response-header buffer for a stock Keycloak user (Entra ID and Okta tokens
  are larger), so `deploy/starter/nginx/foundry.conf` answered `502` ("upstream
  sent too big header") on `/oauth2/callback`. Both oauth2-proxy locations now
  set `proxy_buffer_size 32k` and `proxy_buffers 8 32k`. `docs/deployment.md`
  §3 states the rule and the request-side limit of an 8 KB session, and the
  production smoke test signs in a user whose session cookie is split in two
  ([#815](https://github.com/ferrum-edge/ferrum-foundry/issues/815)).

- **`MOCK_GATEWAY_MODE=node_agent` answers as a node agent does (#833).** The
  mock reported `mode: node_agent` but otherwise served a writable database
  gateway: a full `GET /backup`, populated configuration lists, an accepted TLS
  rotation, and a database in `/health`. Following Edge v1.1.1, where a node
  agent's admin API has no database, cached configuration or proxy state, it
  now answers `GET /backup` with `503 "No database configured and no cached
  config available"`, proxy, consumer, upstream, plugin configuration and
  gateway trust bundle list and detail reads with `503 "No database and no
  cached config available"`, API spec reads with `503 "No database
  configured"`, `GET /gateway-trust/status` with `503 "No database"`,
  `POST /restore` with `503 "No database"` (before the read-only refusal), and
  `POST /admin/tls/rotate/{surface}` with Edge's no-watcher `404` (a node
  agent without admin TLS live reload). `/health` has no `database` block and
  reports `cached_config` as `{"available": false}`, as Edge's detailed tier
  does, so the Status page still reads it as a detailed snapshot.

- **The starter's production profile can publish HTTPS on one address.**
  `FOUNDRY_HTTPS_PUBLISH` in `.env` sets where nginx is published, for example
  `192.0.2.10:443`. The default is unchanged: port 443 on every address. The
  production smoke test publishes on loopback, because publishing on every
  address fails on hosted runners where another process already listens on port
  443 of a single loopback address.

- **The starter's production profile no longer loops on Sign out and Continue
  with SSO.** `deploy/starter/nginx/foundry.conf` set
  `X-Auth-Request-Redirect: $request_uri` on `location /oauth2/`, which
  oauth2-proxy takes as the post-action target of a request without `rd`.
  Foundry's **Sign out** (`/oauth2/sign_out`) therefore redirected to itself
  until the browser gave up, and **Continue with SSO** (`/oauth2/start`)
  returned to `/oauth2/start` after every login, starting a new one. nginx now
  clears the header on `/oauth2/` as it already did on `/oauth2/auth`, so both
  end at `/`; an explicit `rd` still wins. The production smoke test checks
  both targets ([#817](https://github.com/ferrum-edge/ferrum-foundry/issues/817)).

- **A gateway's `501` refusal of an ACME order is reported as a refusal.** The
  published Edge images are built without Edge's optional `acme` feature and
  answer every ACME order creation, finalization and renewal with
  `501 Not Implemented`. Foundry classified any status of 500 or above as an
  unknown outcome, so it hid the gateway's message, warned that the order might
  exist and kept **Create Order** disabled. A `501` is now a definite refusal
  that shows the gateway's message and latches nothing. The README and
  `docs/compatibility.md` say that ACME orders need an Edge build with the
  `acme` feature ([#816](https://github.com/ferrum-edge/ferrum-foundry/issues/816)).

- **Stale TLS certificate dialogs no longer overwrite or delete a newer
  revision (#801).** The managed TLS record **Delete** and the ACME
  certificate **Replace** and **Delete** sent their write without
  `If-Match`, so a dialog left open while another administrator rotated,
  replaced or renamed the same fleet-global record silently overwrote or
  deleted that newer revision. Each now re-reads the record, refuses before
  writing if it no longer matches the row the dialog was opened on
  (timestamps, name, fingerprint, and for ACME its domains and metadata) or
  if the read has no strong `ETag`, and sends `If-Match` from that read, so a
  change landing in between is refused with `412`. A refused write deletes or
  replaces nothing, refreshes the list, and asks for a fresh decision; a
  record deleted in the meantime is reported the same way, including for
  Rotate.
- **Mesh Trust no longer shows "published" before the gateway publishes
  (#805).** The publication badge was green whenever the authority was
  resolved, so a just-created bundle showed "published" beside "Configured:
  no", and a rotation showed "published" while Edge still served the prior
  revision. `GET /gateway-trust/status` reports the live generation, which
  catches up on the control plane's next poll. The badge is now green only
  when the status is configured for this namespace and its live bundle has
  the stored bundle's trust domain and revision; otherwise it reads
  "publication unconfirmed". The card shows the stored and live revisions
  side by side and has a **Refresh status** button that re-reads both, and
  the save confirmation no longer implies the bundle is already live.

- **The proxy picker's "Search all" no longer stops on a same-millisecond
  tie.** When the cached full proxy list and the picker's first page disagree
  and carry the same millisecond `dataUpdatedAt`, the expanded picker now
  re-traverses the collection instead of re-reading only the first page and
  reporting an inconsistent catalog that needed a manual Retry. Only a
  strictly newer full list blames the first page. The catalog test that
  seeded an "older" list at the current millisecond now seeds it explicitly
  older, and a forced-tie test covers the new behavior (#804).

## [1.1.0] - 2026-12-07

### Security

- **Conflict diff redaction follows Ferrum Edge's plugin sensitivity rules (#784).**
  `StaleWriteDialog` and `formatBaselineValue` now apply Edge's per-plugin
  `PLUGIN_SENSITIVITY` projection (including Kafka `producer_config` safe-list
  filtering, custom auth header maps, endpoint/Redis URL projection, webhook
  URLs, service-account JSON, and fail-closed redaction for unknown plugins)
  across all three comparison columns, redact URL userinfo (`user:pass@`) in
  every string, and detect inline PEM private-key blocks by content regardless
  of field-name suffix.

- **The development BFF listens on loopback by default.** Outside
  `NODE_ENV=production`, `FERRUM_BIND_ADDRESS` now defaults to `localhost`
  (127.0.0.1 and ::1) instead of `0.0.0.0`. `npm run dev` previously exposed
  the BFF port, with its development sign-in token and authenticated admin
  proxy, on every network interface, although the development docs treat a
  non-loopback bind as an explicit opt-in. The container image and any
  `NODE_ENV=production` start keep `0.0.0.0`; set `FERRUM_BIND_ADDRESS`
  explicitly to listen elsewhere.

### Fixed

- **Plugin creation Reset Defaults remounts the guided editor (#782).**
  `resetConfigToPluginDefault` now increments `guidedGeneration` so guided
  inputs and stale validation errors immediately reset to the plugin's defaults
  instead of staying mounted on pre-reset values.

- **Admin `proxy_group` plugin creation passes the session role to membership
  binding (#783).** `useCreatePluginWithMembership` (and
  `useDeletePluginWithMembership`) now pass `facts.role` to
  `bindPluginMembership(scope, facts.role)`, matching
  `useUpdatePluginWithMembership` so admin creates no longer fail with
  `MaskedSecretWriteError` on proxies carrying a literal `"[REDACTED]"`.

- **Viewer and operator `403` reads on `/settings` and `/audit` no longer open
  a duplicate blocking error modal (#785).** `SettingsForm` (`GET api/settings`)
  and `listAuditEvents` (`GET audit`) now pass
  `context: { [HANDLED_STATUSES]: [403] }`, leaving their inline
  `ReadDeniedNotice` as the sole report while preserving server/gateway
  authorization checks.

- **Starter preflight normalizes trailing slashes on `FERRUM_ADMIN_URL` (#786).**
  `scripts/starter-preflight.mjs` now derives `/health` and `/proxies` probe
  URLs from the validated bare origin (`URL.origin`), matching
  `server/config.ts` so a trailing `/` no longer requests `//health` and triggers
  a false `401`.

- **Guided secret fields show role- and state-accurate help text (#787).**
  `PluginGuidedConfig` now shows "Leave blank to keep the existing value" only
  for fields seeded from an unmasked stored value; masked non-admin
  `[REDACTED]` fields instruct operators to enter a new value or omit the field,
  and newly added secret fields tell authors to enter a value or omit it.

- **Deployment guide nginx `@signin` example and Mesh visibility note (#788).**
  `docs/deployment.md` now matches on normalized `$uri` (`if ($uri ~ ^/api/)`)
  in the `@signin` example and accurately notes that namespace-scoped sessions
  keep the Mesh navigation entry for the namespace-scoped Gateway Trust tab.

- **The starter demo can be signed in to from a browser (#777).** Getting
  started says to open `http://127.0.0.1:8088`, but the demo identity stub only
  accepted an `X-Demo-Identity` request header, which a browser cannot add, so
  the page stopped at a plain-text note on `/oauth2/start`. That page now lists
  the demo identities (admin, operator, viewer, unmapped); choosing one stores
  it in an `HttpOnly`, `SameSite=Strict` cookie that the stub reads when no
  header is sent, and `/oauth2/sign_out` clears it. Sign-in acts only on a
  POST whose `Origin` is the demo itself and whose Fetch Metadata, when sent,
  is same-origin. Sign-out, a navigation without `Origin`, refuses cross-site
  and same-site Fetch Metadata and accepts same-origin, direct (typed) and
  metadata-less requests, so a browser without Fetch Metadata can still be
  signed out from another site. A refused request leaves the identity
  unchanged. The header still takes precedence for
  curl and CI. Getting started and the starter README say which
  identity to choose (and that stacks on one host name share the cookie), and a
  journey covers the browser sign-in, the refused GET and cross-site sign-in,
  and sign-out through Foundry's Sign out button.

- **The starter runs the published v1.0.0 image by default (#776).**
  `deploy/starter/compose.yaml` still defaulted `FOUNDRY_IMAGE` to the v0.5.6
  digest, so `./bootstrap-demo.sh` followed by `docker compose --profile demo up`
  paired Foundry v0.5.6 with the Edge v1.0.1 gateway. It now defaults to the
  published v1.0.0 index
  (`ferrumedge/ferrum-foundry@sha256:71f805ea4a8f4dcefaafc22ec34fedcd76ffbb629cb10447a366a07e3d5df09b`).
  `docs/compatibility.json` records the publication: `status: released`, the
  tag source, image index, platform manifests and GitHub release, with the
  qualifying `Release` run 47458265401 in `qualification`, and a copy that
  stays put when the record moves to the next candidate is kept at
  `docs/release-notes/v1.0.0.compatibility.json`, which the v1.0.0 release
  notes now link to instead of the rolling record on `main`. The compatibility
  guide, README, getting started, starter README and release-security pages no
  longer describe v1.0.0 as a pending candidate or ask for a locally built
  image. `scripts/supported-pairing.test.mjs` now fails when a released record
  and the effective image of any Foundry-backed starter service disagree (merge
  keys resolved, quoted keys read as Compose reads them; a key or image form the
  check does not model, such as an explicit `? image` key or an aliased image,
  fails it, and where Docker Compose is installed the check also compares its
  reading with Compose's rendered model).

- **Getting started step 9 matches what the demo shows (#778).** It pointed
  at Dashboard and Metrics, which no starter identity can open because every
  one is namespace-scoped, and at the Audit Log for "the changes you just
  made", which stayed empty because the demo gateway left Edge's mutation audit
  off. The demo gateway now sets `FERRUM_ADMIN_AUDIT_ENABLED=true` (spool under
  `/tmp`), so the walkthrough's creates and updates appear in the Audit Log,
  and step 9 points at the pages a scoped identity has, names the demo admin as
  the identity that can read the rows (in the browser via the demo sign-in page,
  and the same read with curl), and says that Dashboard, Metrics and the
  audit collection status need an unrestricted admin. The starter journey (the
  Deployment Starter gate) now polls the scoped admin's Audit Log, within a
  30-second bound, for a successful audit event of this run's route create
  (the event's recorded route must carry the `created_at` this run's create
  got, so an earlier run's create of the same route, delivered late, does not
  count), so the gate fails if the demo stops recording mutations.

### Changed

- **Pair with published Ferrum Edge v1.1.0.** Pin Edge v1.1.0
  (`2835498f`, index `sha256:e1ca062a74e6f5839d5970ee25f6ad1107f93377f4ecc8e49bbc13c6beaf2e09`, `linux/amd64`
  `sha256:3692cea86f320e019c48ac31c0c81e727999c4be456e7e7ffabadbc230f655c0`, `linux/arm64`
  `sha256:3c06ba1d651c0912e3bda7bebd6e3a1efa749d3f0e8daaa56c6b870aba72d8f6`) for Foundry v1.1.0. Package
  and lockfile root versions move to `1.1.0`, the starter Compose
  `demo-gateway` and local-run instructions use the new digest, and
  `docs/compatibility.json` records the v1.1.0 candidate (qualification
  pending) with the unchanged 1.0.0 qualification envelope. Edge v1.1.0 changes
  no Admin API path, operation or `src/admin` source; it refuses repeated query
  credentials and oversized `ai_rate_limiter` requests at runtime, and its
  ConfigSync build identity `1.1.0+configsync.r10` means Edge control and data
  planes are upgraded together.
- **Re-vendor `contracts-edge-1.1.0`.** `contracts/ferrum-contracts/` moves to
  `contracts-edge-1.1.0` (`d773575ae688a5c66f5a0b36949c52700d8a871c`, 39 scoped files). Only the
  `plugin-catalog`, `plugin-config-sensitivity`, and `provisioned-by`
  vocabularies change, binding Edge v1.1.0 provenance and OpenAPI SHA-256
  `91352fd2…`; `scripts/ferrum-contracts.test.mjs` maps
  `contracts-edge-1.1.0` to `["v1.1.0"]`.
- **Re-read the Edge source transcriptions at v1.1.0.** Guided plugin schemas
  (`PLUGIN_SCHEMA_SPEC.ref` at `2835498f`, `info.version: 1.1.0`; all five
  component digests unchanged), `SubsetTrafficPolicy`
  (`SUBSET_TRAFFIC_POLICY_SOURCE`), `PLUGIN_SENSITIVITY` (82 plugins), Edge
  source parity (`PLUGIN_CHAIN_ORDER_SOURCE`, `EDGE_NAMESPACE_ROUTE_SOURCE`
  with the unchanged allowlist digest `54c76ecf…`, `ADMIN_METRICS_SOURCE`), the
  stream plugin matrix, and `docs/admin-api-coverage.md` (the same 121
  operations across 75 paths) move their provenance to Edge v1.1.0 with no
  table or descriptor change.
- **Single-PR release flow (#775).** `supported-pairing.mjs release-ready`
  accepts the unreleased `candidate` record with `qualification.status:
  "pending"`, so the tag's `Pre-publication Gates` run is the recorded
  qualification and no separate qualification-recording pull request precedes
  the tag. The release workflow's run-order wait
  (`scripts/release-run-order.mjs wait`) retries transient GitHub Actions API
  responses with bounded backoff and fails closed on everything else, and
  `release-metadata` drops `actions: read`.

## [1.0.0] - 2026-12-04

### Added

- **Expanded 1.0.0 qualification envelope (#759, #758).** Hosted CI now
  qualifies `database` mode on SQLite, PostgreSQL, MySQL, and MongoDB, plus
  `file`, `cp` + `dp`, and `mesh` gateway modes, Firefox and WebKit browser
  journeys alongside Chromium, and 1,000-proxy / 1,000-upstream BFF scale reads
  (`server/routes/scale.gateway.test.ts`).
- **Diagnostic reference lookup (#757, ADR 0001).** Status page lookup resolves
  gateway `X-Ferrum-Diagnostic-Ref` references through a dedicated, bounded BFF
  route (`GET /api/diagnostics/lookup`) using per-lookup `diagnostics:read`
  tokens restricted to roles explicitly listed in `FERRUM_DIAGNOSTICS_ROLES`
  (empty by default).
- **Effective policy and Edge source parity (#760).** Proxy and Consumer views
  compute effective authentication and access-control policy using Edge's
  verified default plugin chain order, and `npm run check:edge-source-parity`
  verifies `PLUGIN_DEFAULT_PRIORITY`, `EDGE_NAMESPACE_SCOPED_KINDS` and route
  allowlists, and `METRICS_MODES` / `NO_PROXY_STATE_MODES` directly against the
  pinned Ferrum Edge source.
- **Managed TLS rotation with atomic `If-Match` and two-session concurrent edit
  journey (#756).** In-place managed TLS rotation (`replaceManagedRecord`) now
  requires a strong `ETag` from its fresh verification read, sends `If-Match` on
  `PUT /admin/tls/{collection}/{id}`, and surfaces `412` as
  `ManagedRecordChangedError`.

### Security

- Temporarily switch the runtime stage in `docker/Dockerfile` from
  `gcr.io/distroless/nodejs24-debian13:nonroot` (whose latest upstream digest
  still ships `libssl3t64` `3.5.9-1~deb13u1`) to digest-pinned
  `node:24-trixie-slim` with pinned Debian 13 upgrades
  (`libssl3t64=3.5.10-1~deb13u1`, `openssl-provider-legacy=3.5.10-1~deb13u1`,
  `libzstd1=1.5.7+dfsg-1+deb13u1`) to clear `CVE-2026-107494`,
  `CVE-2026-124709`, and `CVE-2026-124851`. Node package managers (`npm`,
  `npx`, `corepack`, `yarn`) are removed, Node is exposed at `/nodejs/bin/node`
  as the entrypoint, and the container runs as numeric `65532:65532` (a shell
  and `apt`/`dpkg` remain until returning to distroless).
- Clear the BFF's trusted-proxy proof secret (`X-Ferrum-Auth-Secret`) and
  identity headers (`X-Forwarded-User`, `X-Ferrum-Role`, `X-Ferrum-Namespaces`)
  on both `location /oauth2/` and `location = /oauth2/auth` in the deployment
  starter's production proxy (`deploy/starter/nginx/foundry.conf`), so a
  client-supplied value — including `scripts/starter-preflight.mjs`'s
  forged-identity probe carrying the real proof secret — is never forwarded to
  oauth2-proxy. The production smoke test (`e2e/production-smoke/`) now fails
  if any of those four headers reaches oauth2-proxy on `/oauth2/` or
  `/oauth2/auth`, rather than logging it as a note.

### Changed

- Pin published Ferrum Edge v1.0.1 (`a2974b9f`, index `sha256:c86003cf…`,
  `linux/amd64` `sha256:cb3a7738…`, `linux/arm64` `sha256:55b1bfcb…`) for
  Foundry v1.0.0. Package and lockfile root versions move to `1.0.0`, the
  starter Compose `demo-gateway` and local-run instructions use the new digest,
  and `docs/compatibility.json` records the full 1.0.0 qualification envelope.
- Re-vendor `contracts/ferrum-contracts/` from the SSH-signed
  `contracts-edge-1.0.1` tag (`fe3d0661d5262fb920fe44c481b73f1bd1c5df7d`, 39
  scoped files, adding `vocabularies/plugin-config-sensitivity.json` and its
  schema) so vocabularies bind Edge v1.0.1 (`a2974b9f`), OpenAPI SHA-256
  `f8f15740…`, and released Alloy v0.1.0 (`c949978d`),
  `scripts/ferrum-contracts.test.mjs` verifies `PLUGIN_SENSITIVITY` and
  `KAFKA_SAFE_PRODUCER_PROPERTIES` against the canonical sensitivity vocabulary,
  and `POST /api/service-manifest/preview` enforces the canonical
  `ferrum-contracts#74` and `ferrum-contracts#82` `service-manifest` v1 schema
  rules across all 31 shared manifest fixtures (5 valid, 26 invalid).
- Align Edge source parity (`server/proxy-path.ts` exact-path guards for
  `/config/export` and `/gateway-trust/status`, allowlist digest `54c76ecf…`),
  `docs/admin-api-coverage.md` (121 operations across 75 paths, adding
  `HEAD /live`, `HEAD /health`, and `HEAD /status`), guided plugin schemas
  (`PLUGIN_SCHEMA_SPEC.ref` at `a2974b9f`, `info.version: 1.0.1`),
  `SubsetTrafficPolicy` (`SUBSET_TRAFFIC_POLICY_SOURCE`), and
  `PLUGIN_SENSITIVITY` (82 plugins, including the 16 plugins updated since
  v0.9.20 in #728) with Ferrum Edge v1.0.1.
- Align Cluster and TLS Management views with Ferrum Edge's Admin API contract:
  handle nullable `control_plane` in data-plane `GET /cluster` responses
  (including stale refresh wording when a refresh fails), add the `"recovered"`
  TLS event outcome with green badge styling and filter option, and move the
  TLS events `outcome` filter into URL search state so changing outcome from
  page 2+ resets `offset=0` atomically in one navigation.
- Drop pre-1.0 compatibility shims and historical 0.x release notes (#770).

## [0.5.6] - 2026-11-21

### Added

- A scheduled **Edge Main Drift** workflow
  (`.github/workflows/edge-main-drift.yml`, weekly and on demand, never a
  required check) checks Foundry against unreleased Ferrum Edge `main`
  (ferrum-edge/ferrum-contracts#76). It resolves the Edge `latest` image,
  which Edge's Main Latest Image workflow moves only to a `main` commit whose
  CI passed, verifies its keyless Cosign signature against that workflow, and
  reads the Edge commit from the signed image's revision label. Against that
  commit it runs the guided plugin schema and plugin sensitivity comparisons
  (`scripts/edge-main-drift.mjs`, content only: the recorded-ref checks of the
  pinned job always fail against `main` and are not reported) and the Pinned
  Gateway Contract job's gateway steps, copied verbatim
  (`scripts/edge-main-drift.test.mjs` derives the step list from `ci.yml` and
  keeps the scripts equal), and the editors' unchanged proxy and upstream
  saves (`src/api/editorSave.gateway.test.ts`, the `mergeFormUpdatePayload`
  bodies the detail editors send, which catch a builder field Edge no longer
  accepts, as in #701). The report also names ferrum-contracts'
  `main_branch_delta` commit and whether it covers the checked commit. A
  finding, or a check that could not run, opens or updates the one issue
  labelled `edge-main-drift` whose body carries the workflow's marker; only a
  clean run closes it. Only that job holds `issues: write`, with the
  repository's own `GITHUB_TOKEN`. Pull requests that
  change the workflow or its script run the checks without touching the issue.
- A **Starter Production Profile** CI job runs the deployment starter's
  production profile as shipped, TLS nginx and oauth2-proxy included, against
  a mock OIDC provider (`ghcr.io/navikt/mock-oauth2-server`, pinned by tag and
  digest and watched by Dependabot), with test-only certificates and only the
  operator files filled in (`e2e/production-smoke/`). Until now CI ran only the
  demo profile, so the GHSA-q866-mwp4-hgw3 forwarded-header fix and the
  oauth2-proxy v7.15.6 / nginx 1.31.8 upgrade had been checked by review
  alone. Using curl and a cookie jar, it checks that an unauthenticated page
  load is redirected to the provider's authorize endpoint; that a completed
  login reaches Foundry with the role and namespaces the shared policy maps
  the user's groups to, while a user in no Ferrum group is refused at login;
  and, reading the traffic between nginx and oauth2-proxy with `tcpdump`,
  that nginx sends every forwarded header oauth2-proxy reads exactly once,
  with its own value, on `/oauth2/start` and the `/oauth2/auth` subrequest,
  whatever the client sent. A failing run prints every container's logs.
  `ci.yml` also accepts `workflow_dispatch`: pull requests run `main`'s copy of
  the workflow (the required-workflow ruleset), so a change to it is proved by
  dispatching the branch's copy.
- A drift check for the server-owned subset `traffic_policy` fields (#717).
  The list upstream saves leave out, `SUBSET_TRAFFIC_POLICY_SERVER_OWNED`, now
  lives in `src/api/subsetTrafficPolicy.ts` with the Edge commit it was
  checked against (`SUBSET_TRAFFIC_POLICY_SOURCE`), and the mock gateway reads
  it instead of keeping its own copy. `npm run check:subset-traffic-policy`
  (`scripts/subset-traffic-policy-drift.mjs`, a new Pinned Gateway Contract
  step) fetches Edge's `openapi.yaml` at `edge.source_commit`, derives the
  `readOnly` properties of `SubsetTrafficPolicy`, and fails when the list
  differs, when the recorded commit is not the pinned one, or when the schema
  takes a shape its parser does not read. Before, a field Edge added to that
  set made every upstream settings save that read it fail with `400` until
  someone noticed. The Edge Main Drift workflow runs the same comparison
  against Edge `main`.
- The Status page surfaces Ferrum Edge `main`'s MongoDB mTLS DNS admission
  fence (#727, `database.mtls_dns_admission_fence`, absent on v0.9.20). While
  Edge retains one (after a config-store write or admission-lock cleanup with
  an uncertain outcome), it fails those namespaces' mTLS DNS admissions closed
  with `503`. The fence itself changes neither `status`, `ready` nor
  `database.status`, so a fenced snapshot can still report them healthy.
  `healthFindings()` now reports "Database mTLS DNS admission fenced" for a
  literal `fenced: true`, and the Database card shows the retained fence
  count, the oldest retained time and the fenced namespaces (a detail of the
  wrong type reads "Not reported"), with a link to Edge's runbook. A
  namespace-scoped session's health summary still drops the whole `database`
  block, so the fence's list of other tenants never reaches it.

### Changed

- Release qualification requires the **Starter Production Profile** job:
  `QUALIFICATION_JOBS` in `scripts/hosted-qualification.mjs`, the pending
  requirement in `docs/compatibility.json`, and the gate list and tested
  support table in `docs/compatibility.md` name it next to the Deployment
  Starter, so `supported-pairing.mjs release-ready` refuses a hosted run in
  which it did not succeed. The envelope's other rules are unchanged. A
  test checks that every required job name is a job `ci.yml` runs.
- Remove code nothing used, with its dependencies (#682): the `Tooltip`
  component and `TooltipProvider` with `@radix-ui/react-tooltip`; the
  `DataTable` component with `@tanstack/react-table` and
  `@tanstack/react-virtual` (`docs/table-sorting.md` keeps the sorting
  rules); the BFF's `@fastify/cors` registration, which granted nothing
  (a server test now pins the absent CORS grant); and the test-only API
  helpers `tls.updateManagedRecord`, `mesh.resetConfigRevision`,
  `ops.batchCreate` and `buildMcpGatewayTemplate`.
- The BFF's scoped namespace list requires the paginated envelope on every
  upstream page and answers `502` for a bare array, as the SPA already does
  (#681). The boot-time removal of the pre-v0.1.0
  `localStorage["ferrum:bff-auth-token"]` key is gone.
- The proxy, upstream, consumer and plugin lists and detail pages, Health,
  and Metrics report a failed read through the shared read-state notice
  (#680): a `403` reads "read not permitted for this session", an outage
  "unavailable", and a failed refresh "could not refresh" with the last
  successful observation, instead of a fixed "Failed to load …" line or a
  transport error message.
- `npm run lint` now lints the e2e suite and the root `*.config.ts` files,
  and `npm run typecheck` type-checks the server tests
  (`tsconfig.server.test.json`) (#675).
- CI builds the production image once for the Deployment Starter and
  Critical Journeys and hands it to both as an artifact, instead of
  building it in each job (#685).
- Pair Foundry v0.5.6 with published Ferrum Edge v0.9.20 (#686): source
  `e4a606a0`, index `sha256:32a0b057…`, platform manifests, release binary
  hashes and raw OpenAPI identity. The starter's demo gateway and the
  local-run command use the same digest, and package and lockfile root
  versions are 0.5.6. The hosted qualification is recorded in
  `docs/compatibility.json`; v0.5.5 and earlier release records are
  immutable. `ferrum-edge#6744` (`expected_proxy_ids`), which v0.9.20 enforces
  and Foundry already sends, joins the recorded Edge dependencies. The
  image's binaries were not byte-compared with the release assets for this
  pin, and the record says so.
- Re-vendor the same 18 scoped files from published `contracts-edge-0.9.20`
  at `39da322083044c2e92617209e62983c92387f0ad` (#686). The two vocabularies'
  Edge provenance and the canonical invalid expectations change;
  `ai_token_metrics` moves from priority 4100 to 4070, and `PLUGIN_PRIORITY`
  follows. All 82 plugin entries, the manifest schema and the fixtures are
  unchanged.
- Re-read the guided schemas, the plugin sensitivity source and
  `McpGatewayConfig` at Edge v0.9.20 (#686). The guided `rate_limiting`
  editor models `limit_by: service` and `max_state_entries`; the guided `cors`
  editor models `allow_private_network` and bounds its method and header
  lists at 128 entries; the guided `key_auth` editor hands an ordered list of
  key locations to the JSON editor instead of flattening it. Four component
  digests and `PLUGIN_SCHEMA_SPEC.ref` move to v0.9.20. The sensitivity table
  marks `request_transformer` and `mesh_route_dispatch` rule values,
  `response_mock` and `fault_injection` match values, `waf` exemption header
  values and `ws_logging` `custom_headers` secret and `ldap_auth`
  `failover_ldap_urls` an endpoint, so a failed write no longer echoes them.
  `mcp_gateway` transparent mode also strips the prompt and resource policy
  keys v0.9.19 added.
- The `opa` template names an `https://` OPA host, because Edge v0.9.19+
  refuses a cleartext `opa_host` off loopback (#686). The plugin-defaults
  contract expects v0.9.20's `kafka_logging` egress refusal, which now names
  `FERRUM_KAFKA_ALLOWED_BROKERS`; every other template keeps its v0.9.15
  outcome. Demo seed API keys grow to 17 characters to meet v0.9.19+'s
  16-character floor.

- Drop three dependencies nothing imports: the production dependency
  `@radix-ui/react-dropdown-menu` (with its `@radix-ui/react-menu`), and the
  development dependencies `autoprefixer` and `postcss`, left from a Tailwind
  v3 toolchain. Tailwind v4 runs through `@tailwindcss/vite`, and Vite keeps
  its own `postcss`.
- Restore is one explicit flow: while a restore runs, its confirmation
  dialogs refuse the close button, Escape and an outside click, and the file
  picker is disabled, so a late answer can no longer reopen the typed
  API-spec deletion prompt for a dismissed file or clear a newly chosen one.
  Every `ConfirmDialog` refuses to close or re-confirm while its action's
  request runs (`busy`, defaulting to `loading`); credential deletes stay closable during a
  background refresh.
- "Outcome unknown" blocks on spec import/replace and ACME order creation,
  renewal and finalization outlive the ACME tab and the API specs page, so a
  tab switch no longer re-arms a request that may have run. ACME create and
  renew now send a Foundry-chosen order `id` (from `getRandomValues` outside
  a secure context; nothing is sent if no id can be made), and only a read of
  the order with that id ends their block; Foundry reads it directly when the
  block starts and when the ACME tab opens, and a few more times with growing
  delays while it holds. A spec import or replacement
  block ends only when the operator, after checking the gateway, chooses
  "Allow another import or replacement" and confirms (or reloads): no list
  read can prove what such a request did. A spec import that finishes after
  its dialog was closed is still reported. A create, renewal, finalization,
  spec import or replacement, or restore that is still running after its
  view was left keeps another one, and any re-arm, disabled until it
  settles, and its late answer still latches. A restore's "outcome unknown"
  panel is such a latch too: it survives leaving the page and keeps the file
  picker refused until "Re-arm this restore" (same backup, while its card is
  open) or a confirmed "Allow another restore"; the backup itself is never
  kept past its card.
- A namespace-scoped session's "committed, live-apply not monitored" banner
  survives the next write, exactly as an unscoped `pending` monitor does.
- An upstream sends `hash_on` only while a consistent-hashing lane falls back
  to it (the upstream itself, or a subset or projected port override without
  its own key), and `hash_on_cookie_config` while any hashing lane's effective
  key is a cookie, since Edge mints every lane's cookie from it. Switching the
  algorithm away clears whichever no lane reads.

- Plugin configuration updates and deletes send Ferrum Edge's
  `expected_proxy_ids` association precondition (forge-ops #569): the
  proxies the membership plan's own reads showed referencing the
  configuration. A gateway that enforces it atomically refuses a write
  that would detach a proxy attached after Foundry read the namespace,
  surfaced as a concurrent change instead of a silent detach. Older
  gateways ignore the parameter. The mock admin gateway and the gateway
  contract scripts model and send it.
- Plugin saves and deletes from the plugin page send the membership the page
  showed as `expected_proxy_ids` (#630), instead of a proxy listing taken just
  before the write, which named and so silently detached a proxy attached
  after the page loaded. A proxy outside that set — in the plan's own listing
  or in Edge's `412` — refuses the write with a "membership changed" error
  naming it, and the page offers a reload; nothing is written. The snapshot
  is what the form mounted with, so a read that changes while the page still
  shows a skeleton never stands in for it. A failed save's rollback expects
  only that membership plus the proxies the save itself attached, and leaves
  a proxy attached since in place, reporting the configuration as not
  restored, instead of restoring a scope that would detach it.
- The SPA sends its `/api/auth/config` and `/api/auth/session` reads at the
  same time on load instead of one after the other, saving one BFF round trip
  before the first page renders. The session answer, a BFF `401` included, is
  applied only once the config has loaded, so no sign-in form is shown for an
  unknown mode. A failed config read still shows the configuration error at
  once and discards the session answer, and never replaces a sign-in that
  completed meanwhile.
- The Astra and Luna dispatch launchers send `service_tier="fast"` with
  `features.fast_mode=true` for `--fast` instead of the `priority` tier, and
  accept `--no-fast`; the Sol launcher no longer sends
  `features.fast_mode=false` on a standard run. The launchers, their tests and
  the skill wording match Ferrum Edge's again (#687).
- The BFF's upload and long-read admission pools share one permit lifecycle
  (`server/admission.ts`) instead of two hand-written copies (#660): per-pool
  and per-subject counts, release exactly once on whichever of `onResponse`,
  `onRequestAbort` or the raw response close comes first, and release of a
  permit taken on a socket that had already closed. Limits, check order,
  refusal bodies and release triggers are unchanged; uploads still report the
  global pool before the subject's share, and long reads the share first.
- The vendored contracts `PIN` (`contracts/ferrum-contracts/PIN`) uses the one
  format ferrum-contracts `docs/consumer-pins.md` defines: `tag <tag>`, `commit
  <sha>`, then `sha256sum`-style `<hash>  <path>` rows sorted by path byte for
  byte. The tag, commit and digests are unchanged. `scripts/contracts-pin.mjs`
  parses it strictly, so an unknown, repeated, misplaced, malformed, unsorted
  or duplicate line now fails the contract test instead of being skipped. The
  test also refuses a vendored entry that is neither a regular file nor a
  directory, and `.gitattributes` marks the vendored directory `-text` (#705).
- Plugin templates follow Ferrum Edge `main`'s closed plugin configs, which
  refuse the removed compatibility spellings (ferrum-edge#7114) (#702):
  `ip_restriction` has no `mode`, `jwks_auth` lists `audiences` instead of the
  singular `audience` and points `jwks_uri` at the loopback IP literal
  `127.0.0.1` (Edge refuses plain HTTP to the name `localhost`), and
  `response_caching` drops `cache_key_include_query` and
  `cache_key_include_consumer`. The pinned v0.9.20 admits the same shapes.
- The plugin-defaults contract also submits the `load_testing` and `mtls_auth`
  templates with only their documented operator field filled in (a generated
  32-character `key`; a public self-signed "Ferrum Dev CA" certificate in
  `scripts/fixtures/ferrum-dev-ca.pem`) and requires `201`, so a second blocker
  behind the expected first refusal can no longer hide (#707).
- `mcp_gateway` support drops the spellings Ferrum Edge `main` removed (#706).
  The plugin editor removes `discovery.hide_denied_items` (refused by Edge
  `main` in every mode, by v0.9.20 in transparent mode) from every mode switch
  and every submitted configuration, and never stashes it;
  `policy.hide_denied_tools` is the only switch (dropping the key can only hide
  more tools on v0.9.20). The mock admin gateway refuses
  `discovery.hide_denied_items`, the `allow_immediately` / `expose` aliases and
  `startup`, and takes `hide_denied_tools` from `policy.hide_denied_tools`
  alone. The MCP Tools panel still reads a stored `allow_immediately` /
  `expose` as `allow`, as the gateways that accept them do.
- Agent-dispatch skills: the `composer-agents`, `deepseek-pro-agents`,
  `fable-5-1-agents`, `grok-agents`, `luna-agents` and `opencode-laguna-agents`
  skills are removed, and the new `antigravity-neon-agents` skill dispatches
  Gemini 4 Neon workers through the standalone Google Antigravity `agy` CLI
  (`--effort low|medium|high|xhigh`, default `high`, no fast tier). The
  remaining skills' briefs and guards no longer name the removed skills.
- Add the session's namespace grants to the client capability model. A session
  holding grants is denied fleet TLS material, rotation, and validation with a
  `namespace-scope` reason instead of controls the BFF refuses with `403`. TLS
  rotation is its own `tlsRotation` surface, probed by the capability parity
  contract with an unsupported surface name (#565).
- Split the Cluster page's backend-capability refresh and the Mesh page's
  egress dry-run into a fleet-wide `fleetOperations` surface. A session
  holding namespace grants sees them disabled with the `namespace-scope`
  reason instead of controls the BFF refuses with `403`. The capability parity
  contract probes the new surface with a mesh egress dry-run (#565).
- A session holding namespace grants lands on Proxies instead of the
  fleet-wide Dashboard (#565).
- Withhold the fleet-wide Metrics, TLS, and Cluster views from a session
  holding namespace grants. The navigation hides them, and opening one by URL
  shows the page title and the `namespace-scope` reason without sending any of
  its reads (`FleetViewGate`). Mesh stays in the navigation for its
  namespace-scoped Trust tab (gateway trust bundles) and shows the reason in
  place of its fleet tabs, whose reads are not sent. TLS validation
  (`operationalActions`) is now a fleet-wide surface too (ferrum-edge#6095).
- The live-apply monitor no longer polls `/config/apply-status` for a session
  holding namespace grants, because the route is fleet-global. Its committed
  writes show a neutral notice that live-apply verification is a fleet-level
  view not available to a namespace-scoped session, or a warning when the
  gateway answered that the write is committed but not yet live. A poll
  refused with `403` ends the same way instead of being retried.
- The capability parity contract now runs every check as an unrestricted and
  as a namespace-scoped principal. Unrestricted fleet-global probes and
  `/health` are signed without an `ns` claim, as the BFF signs them; scoped
  probes the BFF ceiling refuses are not sent and must be withheld by the
  model, and every probe it forwards must be admitted by the gateway as the
  model predicts, so the contract holds on Edge v0.9.15 and v0.9.16. The
  gateway contract smoke signs its TLS validation probes without a claim.

### Security

- The service manifest preview strips trailing slashes from the public and
  service base paths with a linear scan instead of a `/\/+$/` regex, which
  backtracks quadratically over a run of slashes that does not end the
  string (CodeQL `js/polynomial-redos`, code scanning alerts #20 and #21).
  Validated manifest paths cannot contain `//`, so no accepted request
  reached the slow case; the result is unchanged.
- A plugin configuration's execution `trigger` is redacted like its
  `config`. Every `header`, `query` and `cookie` comparison operand (each
  `exact` and `prefix` entry, `regex`, numbers included), and any shape a
  `PluginTrigger` cannot have (in a draft, also content under a visible key
  without the type Edge declares), is treated as secret by failed-write
  redaction (`secretValues`) and
  shown as `[redacted]` in the conflict dialog, following Ferrum Edge main's
  trigger projection (ferrum-edge#7054) on every gateway, the pinned v0.9.20
  included; the routing and identity predicates (`path`, `method`, `host`,
  `consumer`, `external_identity`, `external_identity_authority`, …) stay
  readable. A non-admin session's placeholder at a masked trigger operand now
  blocks the plugin editor's Save, an MCP tool-policy save, and a membership
  rollback before anything is sent, as a masked `config` value already did.
  The Edge Main Drift check compares Foundry's trigger predicate lists with
  Edge main's, and `PluginTriggerMatch` gains `external_identity` and
  `external_identity_authority` (ferrum-edge#7417, #728).
- The deployment starter's oauth2-proxy uses PKCE:
  `oauth2-proxy.env.example` sets `OAUTH2_PROXY_CODE_CHALLENGE_METHOD=S256`,
  so each login sends an S256 `code_challenge` and redeems the code with its
  `code_verifier`, and an authorization code intercepted on its way to the
  callback cannot be redeemed without it. The starter README and
  `docs/deployment.md` say how to turn it off for a provider without PKCE
  (comment the line out; never `plain`). The production smoke test requires
  the challenge on every authorize redirect, a fresh one per login, and reads
  the token request off the wire to check that its `code_verifier` computes
  to that challenge; a contract test pins the setting.
- The deployment starter's oauth2-proxy believes `X-Forwarded-*` and
  `X-Real-IP` only from its own Compose network, which holds the stack's
  containers and the Docker host's bridge address. The network now has a
  fixed subnet, `10.73.88.0/24` (outside Docker's default pools and the usual
  Podman, Kubernetes and cloud defaults), overridable with
  `FOUNDRY_STARTER_SUBNET` in `.env`, and oauth2-proxy keeps
  `--reverse-proxy` with `--trusted-proxy-ip` set to the same value. It used
  to trust those headers from any peer, which was safe only while nothing
  but nginx could reach it. The production smoke test checks that the
  running network and the flag both match the subnet Compose resolves (from
  the shell or the starter's `.env`), then sends forged headers straight to
  oauth2-proxy: from inside the range they are believed (the positive
  control), and from a second network, which Docker allocates and the test
  proves disjoint from the range, they change neither the post-login
  redirect nor the host and address oauth2-proxy logs. The docs
  note that Foundry still trusts only the last `X-Forwarded-For` hop, which
  nginx appends. **Upgrade note:** Compose does not change an existing
  network's subnet, so bring a running starter stack down
  (`docker compose --profile <profile> down`) before the next `up`; if
  `10.73.88.0/24` overlaps a network on the host, set
  `FOUNDRY_STARTER_SUBNET`.
- The release workflow's publishing jobs (`docker`, `docker-manifest`,
  `create-release`) run in the `release` environment, so its required
  reviewers approve a release before anything is pushed (#684). A contract
  test fails if one stops naming it.
- The deployment starter's production nginx sets every forwarded header
  oauth2-proxy reads (`X-Forwarded-For`, `-Host`, `-Proto`, `-Uri`,
  `X-Real-IP`) from its own values on `/oauth2/` and on the `/oauth2/auth`
  subrequest (GHSA-q866-mwp4-hgw3). The subrequest used to pass a client's
  `X-Forwarded-For` and `X-Forwarded-Uri` through unchanged, and oauth2-proxy
  runs with `--reverse-proxy`, so a deployment that added `--trusted-ip` or a
  skip-auth route would have been open to oauth2-proxy's header-spoofing
  bypasses.
- The deployment starter's production nginx sends its own `$request_id` as
  `X-Request-Id` to oauth2-proxy and to Foundry (the demo proxy does the same
  for Foundry). oauth2-proxy logs that header as the request ID, so a client
  could choose the ID on its own log lines. nginx also clears
  `X-Auth-Request-Redirect` on the `/oauth2/auth` subrequest, which had
  inherited the client's value; it stays set to the request URI on the
  `/oauth2/` sign-in routes, the only ones that read it. The production smoke
  test fails if either reaches an upstream, and contract tests pin the
  directives. The starter README now states that the actor Foundry receives is
  the ID token's `sub` claim, and what that means when choosing an identity
  provider. Both starter proxies now also set or clear every `X-Forwarded-*`
  header and `X-Auth-Request-Redirect` they send Foundry. The BFF trusts
  `X-Forwarded-*` from nginx, but `location /` set no `X-Forwarded-Host`, so a
  client's value reached it; the production smoke test showed it in the BFF's
  request log. nginx now sends `X-Forwarded-Host: $host` and no
  `X-Forwarded-Uri` or `X-Auth-Request-Redirect`. `X-Forwarded-For` still
  appends nginx's peer to the client's list, and the BFF trusts only that last
  hop. nginx also clears oauth2-proxy's `X-Auth-Request-User`, `-Email`,
  `-Preferred-Username` and `-Groups` toward Foundry, where a client's copies
  had arrived unread. The smoke test fails if a forged forwarded or identity
  value reaches Foundry, and a contract test pins the directives in both
  configurations. `docs/deployment.md` lists every one of these directives.
- The deployment starter runs oauth2-proxy v7.15.6
  (`quay.io/oauth2-proxy/oauth2-proxy:v7.15.6@sha256:c3415e8660af553f5e18f5d90db050614c02493c0ac6260ac59442f6d9b12048`)
  instead of v7.7.1, and nginx 1.31.8 mainline
  (`nginx:1.31.8-alpine@sha256:fed7e14be83cbd2661a75cdc5b872d936cf155d46c327084d30b8df19ae88d72`)
  instead of the closed 1.27 line (GHSA-q866-mwp4-hgw3). v7.7.1 predates ten
  oauth2-proxy advisories, among them GHSA-hhqp-vx7f-5c6m (credentials logged
  on a bad CSRF cookie, fixed in v7.15.5), which applied to the starter as
  shipped. The starter's flags and `oauth2-proxy.env` settings are unchanged
  across those releases. Third-party images are now written as
  `name:tag@sha256:<digest>` rather than a digest with the tag in a comment,
  and Dependabot watches `/deploy/starter` (`docker-compose`), so the pins
  move with upstream releases; Ferrum's own images stay with the pairing
  record. The critical-journey overlay `e2e/compose.e2e.yaml` runs the
  starter's images and declares none of its own. Contract tests fail if a
  third-party starter image loses its tag, or if a directory Dependabot
  watches for `docker-compose` declares no image.
- The BFF checks a namespace description's length without stalling on long
  whitespace. Its Unicode `White_Space` trim was a `\p{White_Space}+$`
  regex, which backtracks quadratically over a whitespace run inside the
  text: an admin's 2 MiB registry write could hold the BFF's event loop for
  far longer than any request deadline (about 38 s at 200,000 characters).
  The trim now scans from both ends, with the same result.
- Proxied gateway responses are confined to API media types (#601). A
  response through `/api/proxy/*` only ever carries a JSON/YAML/plain-text/
  octet-stream content type — any other or missing upstream type is
  relabeled `application/octet-stream` — plus `x-content-type-options:
  nosniff` and `content-security-policy: sandbox` on every proxied
  response, so a gateway answering HTML cannot serve active content in
  the console origin.
- Throttle failed authentication (#588). A wrong trusted-proxy proof or static
  login token counts against the caller's socket address. 10 failures
  (`FERRUM_AUTH_MAX_FAILURES`) within 15 minutes lock the address out for 60
  seconds (`FERRUM_AUTH_LOCKOUT_SECONDS`), doubling on each repeat up to one
  hour. A locked-out address gets `429` with `Retry-After`, and its secret is
  not compared. Failures and lockouts are logged at `warn`. Tracking is
  bounded (10,000 addresses, plus 1,024 recently authenticated ones) without
  ever dropping live state; once the table is full, further addresses share one
  overflow lockout, from which recently authenticated addresses are exempt.
  `FERRUM_AUTH_MAX_FAILURES=0` disables the throttle.
- **Upgrade note:** behind the identity proxy, a proxy that sends a wrong
  secret now locks itself out. Fix the secret and restart the BFF to clear it.
- Send `Strict-Transport-Security` by default wherever Secure cookies are on,
  which is `NODE_ENV=production` unless `FERRUM_SECURE_COOKIES=false` (#589).
  `FERRUM_ENABLE_HSTS=false` still opts out.
- **Upgrade note:** a production deployment that serves Foundry, or a
  subdomain of its host, over plain HTTP with Secure cookies left on must now
  set `FERRUM_ENABLE_HSTS=false`.
- Stop reflecting any `Origin` in CORS outside production (#590). The BFF now
  emits no CORS allow headers in any environment, so no other site's scripts
  can read its responses; the development UI already reaches it through
  Vite's same-origin `/api/` proxy.
- Tell unauthenticated health callers only the verdict (#592).
  `/api/health` and `/api/health/live` answer `{"status":"ok"}`, and
  `/api/health/ready` answers `{"status":"ready"|"unavailable","ready":...}`
  with an unchanged status code. The Foundry `version`, `checkedAt`, the
  gateway's `degraded` verdict and its Admin API status code need an
  authenticated session.
- **Upgrade note:** a monitor that read `version` or `components` from a health
  endpoint without a session gets only the verdict now.
- Gate CI on moderate production-dependency advisories instead of high only,
  and report the full dependency tree, dev dependencies included, on every run
  without blocking (#593).
- Drop `style-src 'unsafe-inline'` for a per-response nonce (#594, superseding
  the interim #591 note that it remained). The BFF now
  templates `index.html` on each request, instead of serving it through
  `@fastify/static`, and writes the nonce its policy names into the shell and a
  `<meta property="csp-nonce">`. Radix's scroll lock and Select viewport styles
  carry it. The BFF refuses to start on a shell built without the nonce
  placeholder. A new critical journey opens a Select and a Dialog and fails on
  any CSP violation.

- Give upload admission a per-authenticated-subject share
  (GHSA-733w-pmhj-7r6j). `FERRUM_MAX_UPLOADS_PER_PRINCIPAL` (default 8, or
  `FERRUM_MAX_ACTIVE_UPLOADS` if lower) and
  `FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL` (default 1) are reserved with the
  global permits before a token is signed, so one principal, across any number
  of sessions, can no longer hold every upload permit while other tenants get
  `429`. Refusals keep `FERRUM_BFF_UPLOAD_CAPACITY` with `scope` `principal` or
  `principal_large`. A permit reserved after the client's socket already
  closed is returned at once instead of leaking from the subject's share.
- **Upgrade note:** one subject now holds at most one of the two default
  restore/API-spec upload permits; static-auth deployments share a single
  subject, so the whole instance gets the per-principal shares.

- Align the namespace route ceiling with Ferrum Edge v0.9.16's limit on admin
  JWTs that carry an `ns` claim (ferrum-edge#6093, ferrum-edge#6095). A session
  holding namespace grants is now refused every `/admin/tls/*` route, TLS
  inventory, material, ACME and event reads and `POST /admin/tls/validate`
  included, and `GET /config/apply-status`, with `403 Namespace access denied`
  before signing. It keeps the namespace-scoped routes plus `GET /plugins`, the
  `/namespaces` registry, `/live`, `/health`, and `/status`, which Edge v0.9.16
  serves to such a JWT. Edge v0.9.15 and earlier admit an `ns`-claim JWT on
  fleet-global routes, so the BFF is the ceiling there and behaves the same.
  Unrestricted sessions are unchanged.
- **Upgrade note:** namespace-scoped operators lose TLS inventory, material,
  ACME, and event reads and TLS validation in Foundry even against Ferrum Edge
  v0.9.15, which would still serve them. Give such an operator a second
  identity without namespace grants for TLS. Where Edge runs with
  `FERRUM_ADMIN_REQUIRE_NAMESPACE_CLAIM=true` (the starter does), that
  unrestricted identity is refused every namespace-scoped route, so an operator
  who needs both keeps two identities (`docs/authentication.md` → "One
  identity cannot do both").
- Reduce scoped `/health`, `/status`, and `GET /api/settings/status` answers
  from any Edge health tier: the v0.9.15 detailed view, or v0.9.16's tenant
  tier (`status`, `ready`, `mode`, `admin_writes_enabled`, `namespace`) and
  minimal probe body. The summary now keeps the `namespace` serving block when
  its `active` namespace is one of the session's grants, and only then; an
  omitted block, or one whose `active` is absent or `null`, is "not served for
  this session" and never names another namespace.

- Refuse every `PUT /api/settings` from a session that holds namespace grants
  with `403 FERRUM_BFF_SETTINGS_NAMESPACE_SCOPED`, whatever its role and body,
  and log the refusal with the actor. BFF settings (the gateway target, TLS
  trust, signing, and static login defaults) are fleet-wide, so only an
  unrestricted admin may change them. This replaces the narrow-but-not-widen
  grant rule and its `403 FERRUM_BFF_NAMESPACE_GRANT_EXCEEDED`. The Settings
  page shows such a session the values read-only, with the reason (#565).
  Static grants are captured at login and runtime overrides live only in
  memory: with exact names in `FERRUM_JWT_NAMESPACES` no session can change
  settings at runtime, and once an unrestricted session saves exact
  `jwtNamespaces`, every later login is scoped and cannot restore `["*"]` until
  the BFF restarts. The Settings form warns before such a save.
- Reduce `GET /api/settings/status` for a session holding namespace grants to
  the same `/health` summary fields as `/api/proxy/health`, and omit a body
  that is not a JSON object. Edge returns its detailed health view (listeners,
  data-plane and trust diagnostics, database, cached configuration) to the
  primary-key JWT whatever the `ns` claim (#565).
- Narrow the namespace route ceiling's consumer credential routes to the
  methods Edge serves: `PUT`, `POST`, and `DELETE` on
  `/consumers/{id}/credentials/{type}`, and only `DELETE` on
  `/consumers/{id}/credentials/{type}/{index}`. Any other method from a scoped
  session is refused with `403 Namespace access denied` before signing, as on
  every other route class (#565).
- Bump the transitive `seroval` and `seroval-plugins` dependencies (pulled in
  by `@tanstack/router-core`) to 1.6.12, fixing GHSA-f86p-h4j2-7qgj and
  GHSA-9wx9-5pv9-3349. Override `@fastify/static`'s `glob` to `^14.0.2` with
  an npm `overrides` entry, which also brings `minimatch` 11, fixing
  GHSA-3g3m-2fjr-6pw4 and GHSA-g3hv-75wg-m249. No `@fastify/static` release
  allows a patched `glob` yet; drop the override once one does (#647).
- Override the development-only `minimatch` copies held by `eslint`,
  `@eslint/config-array` and `@typescript-eslint/typescript-estree` to
  `^11.0.1` with scoped npm `overrides` entries, fixing GHSA-g3hv-75wg-m249
  for the lint toolchain. They use only `minimatch()` and `new Minimatch()`
  with `.match()`, which minimatch 11 keeps. No release of these packages
  allows minimatch 11 yet. Drop each override only once every package under
  it does: the `eslint` entry also covers `@eslint/config-array`.
- Drop the `eslint` `minimatch` override: `eslint` 10.15.0 and
  `@eslint/config-array` 0.23.6 both require `minimatch` `^11.0.5`, which the
  override's `^11.0.1` let resolve to 11.0.3. The lockfile now resolves the
  single `minimatch` copy to 11.0.9, still above the GHSA-g3hv-75wg-m249 fix.
  The `@typescript-eslint/typescript-estree` override stays: 8.72.2 still
  requires `minimatch` `^10.2.2`.
- The BFF refuses to start when `FERRUM_JWT_SECRET`,
  `FERRUM_TRUSTED_PROXY_SECRET` or `FERRUM_BFF_AUTH_TOKEN` still holds the
  `replace-me-...` placeholder from `deploy/starter/.env.example`, in every
  mode. Under `NODE_ENV=production` it also refuses the development example
  values printed in the contributor instructions. Before this fix, these
  secrets were checked only by length, so an unedited `.env` started a
  production BFF that signed admin JWTs with a key published in the repository.
  If that value was also copied into Edge's `FERRUM_ADMIN_JWT_SECRET`, anyone
  who could reach the admin API could mint admin tokens. Only the optional
  starter preflight refused it. The preflight and the BFF now share one rule
  (`shared/published-secrets.js`), and there is no override
  ([GHSA-hpqf-v945-35qp](https://github.com/ferrum-edge/ferrum-foundry/security/advisories/GHSA-hpqf-v945-35qp)).
- Revoking a single consumer credential sends the consumer `ETag` of the list
  the operator selected from as `If-Match`. If the credentials changed since
  (another administrator, tab or automation), Ferrum Edge refuses with `412`,
  nothing is deleted, and the card asks for a fresh selection; it is never
  resent automatically. A read without a strong `ETag` refuses the revoke
  before sending. On a Ferrum Edge release without ferrum-edge#7393 (the pinned
  v0.9.20 included), Foundry recognises Edge's `If-Match` refusal and falls
  back to re-reading the consumer, deleting only when it still carries the
  selected tag (#703).

### Fixed

- The Metrics page and the Dashboard no longer show a control plane's or node
  agent's `/admin/metrics` placeholders as measurements (#720). Ferrum Edge
  builds those modes without proxy state and zeroes uptime, request counters
  and rates, the metrics window and every resource count, sends empty pools
  and caches, and a `null` config snapshot time. Both surfaces now take the
  per-mode decision from one helper (`src/lib/adminMetricsReporting.ts`): in
  `cp` and `node_agent` they show the mode, the Ferrum Edge version and the
  config source (`online`/`offline` on a control plane, not applicable on a
  node agent), state that uptime, traffic and resource counts are "Not
  reported by a control plane" (or node agent), and leave out the proxy-backed
  panels (circuit breakers, connection pools, health checks, load balancers,
  caches, rate limiting, consumer index) and the Dashboard's breaker and
  unhealthy-target alerts. A measured zero in `database`, `file`, `dp` or
  `mesh` mode is still shown. The request-rate sampler neither diffs nor
  stores a `cp` or `node_agent` reading and drops its in-memory baseline when
  it sees one. A gateway target names the admin URL, not the Edge process, so
  two samples are diffed only when the gateway's uptime advanced with the wall
  clock between their requests (allowing 12 seconds or 20% of the gap,
  whichever is larger, for Edge's 5-second process-wide metrics cache,
  whole-second uptime and response timing): a restarted or replaced process
  starts collecting afresh. The tab also remembers, in memory and in
  `sessionStorage`, when it last saw a placeholder at each gateway target
  (`/admin/metrics` is process-wide, so under any namespace) and never bridges
  from a baseline for that target whose request was sent at or before then
  (the request-start time, since a slow response can resolve after a later
  one; the admin metrics query now also forwards its abort signal), whichever
  namespace it was stored under, so a data plane that later answers at the
  same gateway target starts collecting afresh even across a remount or a
  reload (a marker later than the current clock, left by a backward clock
  correction, is clamped to the current time); stored samples now carry a
  version and their mode, and are only diffed within one mode. The total
  request count comes from the reading being rendered, and a rate is shown
  only while the reading has the mode, namespace and gateway target it was
  computed for. The mock admin gateway's `/admin/metrics` now follows
  `MOCK_GATEWAY_MODE`, returning Edge's skeleton for `cp` and `node_agent`
  (including the zeroed `adaptive_concurrency` counters and
  `tcp_connection_throttle.active_connections`), and its proxy-mode uptime
  advances with elapsed time, so its unchanged counters show a rate of 0
  instead of staying at Collecting.
- "Discard my draft and reload" on the plugin detail page reloads as the
  page's other reload paths do (#726). It re-reads the plugin and, for a
  `proxy_group` configuration (including one whose scope just changed to
  `proxy_group`), its complete proxy membership before remounting the form.
  Before, it re-read only the plugin, so the remounted form kept stale group
  membership and the next save expected it and was refused again. It also
  discarded the draft and closed the dialog when the re-read failed. Now a
  failed read keeps the draft and the conflict dialog and shows an error
  toast (only the toast: the reload's reads are silent). Once a form is on the
  page, a refetch that turns the plugin into a group no longer swaps the form
  and dialog for the membership skeleton or error; only a successful reload
  remounts it, and such a refetch no longer starts a background membership
  traversal of its own. Reloads run one at a time, and "Keep my draft" or
  leaving the editor abandons a pending one, so it cannot remount the form or
  toast late; its reads are aborted, and an editor that has gone starts none.
  A committed save's warning names the read its reseed could not make. A
  reload never publishes over anything its caches learned meanwhile (a
  different plugin revision or membership, a `404`, a retired entry; it asks
  for another try), and a second submit before the
  pending state renders starts no second save. While
  a save is pending or a reload runs the form's fields are disabled, nothing
  submits (an open select menu closes), and Delete is unavailable while a
  save or reload can still replace the form (a reload also closes an open
  delete confirmation, and a confirmed delete stops any later save or
  reload), so neither a new edit nor a delete confirmation can be overtaken
  by the reloaded seed. A mounted form's background reads (the plugin, the
  proxy picker's first page, the membership) report a failure inline rather
  than as the global error popup, the membership notice follows the scope the
  form displays, and a group saved to another scope stops its membership
  traversal.
- Upstream edit baselines reduce subsets exactly as saves submit them
  (#725). `upstreams.toBaseline()` now strips the server-owned
  `subsets[].traffic_policy` fields (`writableSubset`), and spells an unset
  policy, algorithm or hash key one way (an explicit `null` counts as
  omitted, as the settings form submits it). The guard therefore no longer
  counts a change to those server-owned fields as a conflict, and a real
  conflict no longer shows `subsets` as changed locally. This matters when a
  writable gateway returns mesh-projected subset policy on a tagged read; it
  is verified against tagged fixtures, since Edge's mesh mode itself is
  read-only and its reads carry no tag. A malformed subset entry or policy is
  compared verbatim rather than failing the guard. A subset's empty hash key,
  which Edge reads as an explicit client-IP override, is now seeded in the
  settings form as `ip` and submitted that way, and the baseline compares
  `""` and `"ip"` alike. Before, the form showed it blank and a name-only save
  dropped the override, so the subset fell back to the parent's hash key. An
  untouched subset name is also written back exactly as read (Edge matches
  names exactly, a proxy's `upstream_subset` included), and decides whether
  the row is saved at all, so a name JavaScript trims to nothing (U+FEFF) is
  no longer dropped; only a new or edited name is trimmed. Baselines and
  fingerprints build objects from entries, and the upstream detail query no
  longer shares structure across refetches, so a `__proto__` key (a valid
  subset label) is compared instead of silently dropped. A malformed cached
  subset no longer breaks building the save payload; the guard refuses it. The retired proxy
  `pool_max_requests_per_connection` stays compared on save: Edge v0.9.20
  stores `None` when a save omits it, so the save does clear it.
- The Alloy service-manifest preview is requalified against Alloy `main`
  (`0e8a96a2`, #719). Every preview now includes the `<id>-otel-tracing`
  plugin and its proxy reference, as Alloy always generates it: with
  `gateway.otel_endpoint` it exports there, and without one it is
  propagation-only (`generate_trace_id: false`, no endpoint, sampling ratio
  ignored). `summary.traceExporter` and the card tell "no configured
  exporter" apart from "no plugin". Because that plugin ID always exists, a
  241-character proxy ID is the longest accepted with no health check or
  correlation. The preview also refuses `auth.mode: "gateway"` (Alloy's export
  refuses it) and paths outside Alloy's ASCII `pchar` rule.
- The preview refuses a cleartext `gateway.otel_endpoint` to anything but a
  loopback IP literal (`http://127.d.d.d`, `http://[::1]`), following Ferrum
  Edge `main`'s `otel_tracing` rule, which drops such an exporter at runtime
  (#723). The pinned fixture `orders-api.json` uses one and is now refused
  until Foundry adopts a contracts release with ferrum-contracts#82's fix.
  String fields get the schema's declared `maxLength` instead of a silent 2,048 clamp (2,048 remains the default, with
  a 4,096 safety cap that refuses to compile a larger bound). `maxLength` is
  supported only on a field's own schema node; one inside a composition
  clause fails compilation. The ferrum-contracts#74 bounds wait for the next
  `contracts-edge` release.
- The Settings page's connection test recognizes Ferrum Edge's structured
  `503` `/health` answer for a gateway that is starting, degraded, unavailable
  or draining (#724). `GET /api/settings/status` reports it `reachable: true`
  with the gateway's `503` status and its (still namespace-reduced) body, and
  the form reads that answer instead of letting the client throw it, showing
  a warning that names the reported `status` when `ready` is `false`. A `503`
  whose body is not a health snapshot (proxy text or HTML, `{ "error": ... }`)
  stays unreachable. The BFF readiness probe, `getHealth()` and the status
  route share one recognition check, `shared/health-snapshot.js`.
- Foundry handles the plugin-config projection Ferrum Edge `main` adds after
  v0.9.20 (ferrum-edge#7054). The sensitivity drift parser accepts
  `FieldSensitivity::CertificateSource`, `PrivateKeySource` and `EndpointPath`
  instead of refusing them, so the Edge main drift check reports the table's
  real differences. Failed-write redaction and the placeholder replay project
  them as Edge does: a certificate source stays readable unless it carries a
  private-key block, a private-key source only as a reference, and a
  destination path only as `""` or `/`. They also model Edge main's
  TLS-material layer: a private-key block in any config string is kept out of
  a refusal, and a non-admin plugin save that still carries the exact
  `[REDACTED]` in any string is blocked, as Edge main refuses it, while a
  URL-shaped placeholder outside a masked field stays a warning. Against the
  pinned v0.9.20 this also blocks a literal `[REDACTED]` in an ordinary
  field. The pinned table is unchanged. The gateway contract smoke expects
  Edge main to refuse an echoed `service_name` placeholder and v0.9.20 to
  accept it, choosing by `FERRUM_EDGE_IMAGE`.
- A plugin save answered with the committed-but-not-live `503` is a save
  (#674): the membership plan re-reads the plugin, finishes its association
  steps, and the editor reseeds plugin, membership and baseline with a
  "committed, not yet proven live" warning, instead of reporting a rollback
  that never ran.
- A committed-but-not-live create closes the proxy, upstream, consumer or
  plugin create page (or the namespace create dialog) with a warning, so a
  second click no longer sends a second `POST` (#674).
- The `mcp_gateway` editor no longer rewrites the JSON under the cursor while
  in Transparent mode (#679). Aggregate-only fields typed there stay as
  written, are stripped on save, and merge over the stashed ones on a switch
  back to Aggregate.
- The Plugins list shows Ferrum Edge's built-in priorities again (#673). Its
  hard-coded table had drifted: 17 values were wrong (`spec_expose` showed
  9900 instead of 210, `ws_rate_limiting` 9750 instead of 2910) and 24
  plugins, among them `waf`, `opa` and `mcp_gateway`, showed no priority. The
  table (`PLUGIN_PRIORITY`) now lists every plugin in the vendored plugin
  catalog, and the contracts test fails when it differs from the catalog.
- A consumer's stored key-auth, JWT and HMAC credentials are listed as "Key
  credential", "JWT credential" and "HMAC credential" (#676). The list masked
  the gateway's `[REDACTED]` marker as if it were the secret and showed
  `[RED****TED]` for every credential; a key-auth row without a key read "Key
  (auto-generated)", which this gateway endpoint never does.
- The Settings namespace field shown when the registry is unavailable or
  lists nothing no longer switches the namespace on every keystroke (#677).
  Each prefix of a typed name became the active namespace, refetching every
  scoped read, and clearing the field left an empty scope that refused every
  request. The typed name now switches only on Switch or Enter, and only once
  it passes the gateway's namespace name rule; otherwise the field shows why.
- The upstream form requires a service-discovery service name for every
  provider, not only Consul, and sends it trimmed (#678); Ferrum Edge refuses
  an empty name for DNS-SD, Kubernetes and mesh too. The proxy form checks
  backend and listen ports as whole numbers from 1 to 65535, as the target
  form does (which now also refuses a fractional port), instead of sending
  `70000` or `80.5` to a gateway `400`.
- The `mcp_gateway` editor no longer loses a stashed `policy.tools` map
  (#679). Typing an aggregate-only field such as `policy.default_action` in
  Transparent mode replaced the whole stashed `policy` object, so switching
  back to Aggregate restored the typed field without the tool policies. The
  stash now merges nested fields, as a mode switch does.
- A namespace delete answered with the committed-but-not-live `503` is
  reported as a delete (#674). It used to reject: the retired name's caches
  stayed, an active scope stayed on the deleted namespace, and the dialog
  stayed open offering a second `DELETE`. It now resolves through
  `removeCommitted`, moves the scope to the default, closes the dialog and
  warns that the delete is committed but not yet proven live.
- The error dialog no longer shows a stray `0` beside "Outcome unknown" or
  "API Error" when no HTTP answer arrived (a dropped connection or a client
  timeout); the status badge appears only for a real HTTP status.
- The plugin picker describes `rate_limiting` as limiting by client IP,
  consumer, or SPIFFE identity, the keys Ferrum Edge accepts; it used to offer
  a header key the gateway does not have.
- The header of `deploy/starter/compose.yaml` runs the preflight with
  `--env .env`, as the starter README does. Run from `deploy/starter/` without
  it, the preflight read no file and reported every required secret as unset.
- The starter preflight measures `FERRUM_JWT_SECRET` in UTF-8 bytes, as the
  BFF and the admin JWT signer do, and reports "N bytes": a non-ASCII secret of
  32 bytes but fewer than 32 characters no longer gets a false FAIL.
  `FERRUM_TRUSTED_PROXY_SECRET` stays in characters, as its BFF check is
  (#663).
- `npm run check:plugin-schemas` also fails when `PLUGIN_SCHEMA_SPEC.ref` is
  not the checked ref, even with every digest unchanged, and a unit test
  requires it to equal `edge.source_commit`, as the plugin sensitivity check
  already does for its recorded commit. A pin bump can no longer leave the
  exported `reviewed_ref` naming a commit nobody re-read (#663).
- The mock admin gateway trims a namespace description with Unicode
  `White_Space` (NEXT LINE included, the BOM not), counts the 1024 limit after
  trimming, and refuses a lone surrogate, as Ferrum Edge does (#663).
- The dashboard and the metrics page format gateway uptime the same way
  (`1d 0h 5m`); the metrics page used to drop a zero hour (`1d 5m`) (#663).
- The browser session is one explicit state (`loading`, `configFailed`,
  `unauthenticated`, `authenticated` or `lockedOut`) driven by a reducer in
  `src/stores/auth.tsx` (#656). A failed authentication-config load no longer
  shows the development-token form, which a trusted-proxy (SSO) deployment
  refuses: it shows the error and a Retry action that reloads the config and
  session. An error from an earlier step (a rejected token, a failed session
  check or sign-out) no longer carries over to a later sign-in page. A sign-out
  the BFF does not confirm now keeps the workspace and says so at the top of
  the page content (`AuthSessionBanner`, which replaces `AuthLockoutBanner`).
- The proxy form shows, validates and sends only the settings Ferrum Edge
  reads for the selected backend scheme (#655), nested ones included. A TCP or
  UDP proxy no longer sends connection-pool overrides, `backend_path`, method
  restriction (`allowed_methods: []` included) or the other routing options,
  and always sends `response_body_mode: "stream"`; values left over from an
  HTTP scheme no longer block its save. The circuit breaker is now offered for
  TCP and UDP, whose relays use it, without `failure_status_codes`, and retry
  for TCP, which re-dials on connect failure, without
  `retryable_status_codes` or `retryable_methods`; Edge applies its defaults
  to the omitted matchers. UDP proxies send no retry, read/write timeouts or
  upstream subset, and an HTTP proxy sends no passthrough, TCP idle timeout or
  PROXY protocol settings. Backend TLS client material, the server CA and an
  unverified backend are offered only for https, tcps and dtls without
  passthrough; otherwise the paths are cleared and verification is sent as
  `true`. A save that moves a proxy off tcp/tcps clears its `stream_match`,
  which Edge accepts only there. HTTP/2 pool tuning is shown for `http`
  proxies too, whose h2c gRPC pool reads it; the HTTP/3 pool size is sent
  only for `https`.
- A backup download's browser deadline is the BFF's backup budget (at least
  120 s) plus the 5 s transport margin, 125 s at the shipped defaults, as a
  restore's already is. It was a fixed 120 s, the same instant the BFF would
  answer with its own diagnosed `504`, so the browser could give up first and
  report a bare timeout instead.
- An MCP tool policy save, or an upstream targets save, refused because the
  session's read masks a value now says to have an admin make the change, or
  to make it on the plugin page (for a policy) or the Configuration tab (for
  targets) in the same save that re-enters or clears the masked values. It no
  longer suggests re-entering them in an earlier save, which the save's fresh
  read masks again.
- The critical-journey guide says an unset `FOUNDRY_IMAGE` runs the
  published release digest the starter pins, not `ferrum-foundry:main`, and
  keeps the instruction to set it for a local build (#635).
- Stream proxies count `fault_injection`, `api_chargeback` and
  `proxy_alerts` as applied, as Ferrum Edge v0.9.15 runs them on TCP/UDP
  listeners, and `waf` when its configuration enables stream inspection
  (`mode` not `disabled`, plus `stream.tcp_require_tls` or an enabled stream
  signature). An HTTP-only or disabled WAF is still listed as not applied
  (#636).
- A restore's browser deadline covers the BFF's whole upload budget (300 s at
  the shipped default) plus restore's response budget (at least 120 s), 425 s
  in all, instead of a fixed 120 s that could abort a slow upload the BFF was
  still admitting (#633).
- A namespace rename answered with the committed-but-not-live `503` is
  treated as the rename it is (#637). The old name's caches are retired, the
  active scope follows the destination, and the dialog closes with the
  live-apply warning, instead of staying open on the retired name, where a
  refetch could pop a spurious `404` and offer another Save against it.
- A group plugin moved to proxy or global scope is no longer half rolled back
  when a step after its committed plugin `PUT` fails (#610). The rollback
  restored the group configuration but not the members Edge had detached, so
  they silently lost the policy. The save now stands, and the editor reports
  it as saved but unverified, listing the members before the save, the proxy
  to check, and the current references.
- A failed group membership change no longer detaches, on rollback, a proxy
  it had added. If that was the last reference, Edge deleted the plugin, and
  another operator's concurrent edit with it; the reference is now kept and
  reported (#618).
- A detail-page delete compares the fields a save leaves out: a plugin
  attached to the proxy, a consumer credential added or removed (among the
  types a consumer read shows; `basicauth` and custom types are not), or a label
  stamped on a consumer or plugin configuration since the page loaded now
  refuses the delete, before the first `DELETE` and after a `412` (#602).
- Deleting a plugin configuration is one `DELETE` conditional on the read the
  page's baseline was compared with; Edge detaches its proxies in the same
  transaction. Detaching a group's members first could let the last detach
  delete a concurrently edited configuration before it was checked (#609). An
  untagged read refuses it rather than sending an unconditional `DELETE`, and a
  committed-but-not-live answer is reported as a completed delete.
- A plugin create that does not converge no longer deletes the new
  configuration, unconditionally or otherwise: it is kept and reported with
  the proxies that reference it, because no cleanup can be conditional on both
  the plugin and another operator's proxy associations (#608). A failed group
  create is no longer detached member by member, which could cascade-delete a
  concurrent edit.
- Inline backend TLS material is redacted like other secrets (#612). A
  `backend_tls_*_path` field whose value is inline PEM, such as a client
  private key, is now secret in a refused write's error and popup and shows as
  `[redacted]` in the stale-write dialog; file paths and `system://` or
  `k8s://` references stay readable. Proxy create, update, and a plugin
  membership plan's proxy replace now apply the same failure redaction as
  upstream writes. The proxy create and update mutations, and the proxy,
  upstream, and plugin delete mutations (whose guards carry the editor's
  baseline), no longer keep their variables in the mutation cache once the
  page is gone.
- API responses always carry `cache-control: no-store`: the BFF replaces a
  gateway's own `cache-control` and drops its `expires` instead of forwarding
  them (#607).
- Docs: the deployment guide no longer says an upload-phase timeout proves the
  request never reached the gateway (headers and part of the body may have),
  and no longer calls `main-<commit>` image tags immutable, since rerunning a
  `main` publication re-points them (#607). The `deepseek-pro-agents` skill now
  says it dispatches `deepseek-v4.1-flash`, not V4 Pro (#605), and the Grok
  wrapper states the launcher's `max`-to-`xhigh` mapping instead of forbidding
  clamping (#606).
- Namespace Manager tells an unreadable registry from an empty one, offers
  Retry, and disables Edit/Delete over stale rows after a failed refresh (#572).
- A delete that completes after its detail editor was replaced, by an
  identity change or by leaving the page, no longer navigates the newer editor
  away (#573).
- An `/admin/metrics` failure no longer unmounts the overload, runtime,
  chargeback, and Prometheus panels or stops their polling (#574).
- An API-spec import or replacement answered with the committed-but-not-live
  `503` is reported as saved and closes its dialog instead of locking the
  workspace as outcome-unknown (#575).
- Complete collection traversals reject a repeated record `id` (an
  equal-total concurrent change) instead of reporting complete data (#577).
- A create that completes after the operator switched namespace or left the
  page no longer navigates the newer draft away (proxy, upstream, and plugin
  create; follow-up to #573).
- A committed-but-not-live or outcome-unknown API-spec import, replacement,
  or deletion now retires the spec's cascaded detail caches and inactive lists
  in the issuing namespace, so a reopened proxy or proxy-group plugin is not
  seeded from the replaced resource or membership; a committed spec deletion
  is reported as deleted instead of failed (follow-up to #575).
- The Proxies page's budgeted plugin-configuration summary, the API-spec
  inventory, and the namespace registry traversal also reject a repeated
  record (follow-up to #577).
- The Metrics page keeps its independent panels mounted while an admin-metrics
  retry is pending after a failure (follow-up to #574).
- Starter: the demo bootstrap and `.env.example` no longer override the
  published Foundry digest with `:main` (#578); preflight gateway probes trust
  `FERRUM_TLS_CA_PATH` when it is readable on the host (#579); the production
  proof-file step reads the secret from `.env` (#580); Compose stop grace
  exceeds the BFF shutdown deadline (#581); the forged-identity probe passes
  only on a `401`/`403` against a healthy control (#582).
- Guides: OIDC operator input in plugin defaults (#576), preview-only `503`
  for an uncompilable manifest schema (#583), and v0.5.5 recorded as
  qualified and published (#584).
- The proxy picker no longer lets a full proxy list cached by an earlier
  search, and invalidated by a later proxy create, rename, or delete, override
  its freshly fetched first page. That stale list could omit a new proxy, show
  an old name or a deleted proxy, and claim to be complete, hiding "Search
  all". The cached list answers only while it is not invalidated, is at least
  as recent as the first page or kept current by an open view, and agrees with
  that page; an expanded picker
  refetches it otherwise, even inside its stale time (#611).
- Starter preflight: the forged-identity probe now also selects the namespace
  it grants (`X-Ferrum-Namespace`), so the BFF's namespace ceiling can no longer
  refuse it with a `403` that reads as header stripping. Without
  `FERRUM_NAMESPACE` or `FERRUM_TRUSTED_PROXY_SECRET` the check is unknown
  rather than sent as a request the BFF would refuse on its own (#603).
- A namespace-scoped `GET /namespaces` no longer reports a registry that
  changed between upstream pages as a smaller complete list (#638). The BFF's
  traversal deduplicated a repeated name, checked each page's total on its
  own, and stopped at the latest one, so a delete plus an earlier-sorting
  insert, or a shrinking total, could silently omit an existing granted
  namespace. A name repeated from any earlier page, a changed first-page
  total, or more names than that total now answers `503` with
  `code: FERRUM_BFF_NAMESPACE_SCAN_INCONSISTENT`, unless every granted name
  had already been listed, in which case the result is unaffected.
- `/api/health/ready` is ready only on a valid gateway health snapshot
  (#634): a recognized `status` and a boolean `ready`, as the UI's own health
  read requires. A `200` HTML fallback page, an empty or `{}` body, or one
  without `ready` from a misrouted admin origin was reported ready; it is now
  `503` `unavailable`. A valid `degraded` snapshot is still ready.
- `plugin-schema-drift.mjs`, `plugin-sensitivity-drift.mjs` and
  `starter-preflight.mjs` ran nothing and exited 0 when started from a path
  with a space or non-ASCII character or through a symlink, because they
  compared `import.meta.url` with an unencoded, unresolved `argv[1]`. Every
  script now compares it with `pathToFileURL(realpathSync(argv[1]))`, and a
  contract test fails on any other form (#685).
- The mock admin API (`scripts/mock-admin-gateway.mjs`) listens on
  `127.0.0.1` instead of every interface, since it is writable and
  unauthenticated; `MOCK_ADMIN_BIND` names another address, and the log line
  prints the address it actually listens on (#685).
- The demo seed's restore payload stamps `ferrum_version` with the Edge
  source commit `docs/compatibility.json` pins instead of a fixed August
  commit; the critical journeys fail at a refused setup write with its
  status instead of a later UI timeout, and CI no longer sets the unused
  `FERRUM_ADMIN_URL` for them (#685).
- The namespace list no longer accepts a bare `string[]` from
  `GET /namespaces` as a complete registry, a branch kept for development
  gateways that predate the paginated envelope. Any list page without the
  `{ data, pagination }` envelope is refused as inconsistent pagination
  metadata instead of failing on a missing field (#681).
- Metrics: load balancer, circuit breaker and health-check rows from a
  namespace other than the selected one are labelled with it; the load
  balancer panel compared with the literal `ferrum` instead, and the other
  two never showed it. Unhealthy-target rows on Metrics and the dashboard are
  keyed by namespace, check kind, upstream or proxy, and target, so repeated
  targets no longer share a React key (#683).
- Toasts are announced to screen readers (a polite live region), and their
  dismiss button and the consumer ACL group remove button carry labels. The
  error dialog's Copy Error reports a refused clipboard and asks for a manual
  copy instead of failing silently (#683).
- The proxy picker's "Searching the first N of M proxies" note follows the
  results it describes. Managed TLS, ACME certificate and ACME order lists
  say "No results on this page" after the last record on a later page is
  deleted, as Inventory and Events do. The upstream list names the
  configured health-check kinds ("Active", "Passive", "Active + passive")
  instead of calling passive-only checks "Active" (#683).
- The gateway metadata store no longer keeps the last response's `ETag`,
  `Cache-Control` and `Content-Disposition`, which nothing read, and a read
  publishes only when the cached-response notice changes, so the metadata
  banner no longer re-renders on every API response (#683).
- Coverage no longer counts the shared test helpers under `src/test/` toward
  the source floors (#683).
- Docs: the deployment guide's upload bullet named `proxy_read_timeout`, a
  response-side timer, as one to keep at or below the upload budgets,
  contradicting the deadlines section; it now names `proxy_send_timeout` and
  points response timers at the deadlines. The deployment and authentication
  guides say the image healthcheck probes `127.0.0.1`, so a
  `FERRUM_BIND_ADDRESS` other than `0.0.0.0` or `127.0.0.1` needs it
  overridden (#684).
- An Admin API write that Ferrum Edge accepts into a namespace this gateway's
  data plane does not route (`X-Ferrum-Namespace-Unserved: true`,
  ferrum-edge#5447) is no longer reported as a plain success. Before this fix,
  the BFF dropped the header and the live-apply banner said "Configuration
  request succeeded" while the data plane answered `404`. The BFF now forwards
  the header (only the value `true`), and the banner shows a warning that the
  change is stored but will not be routed by this gateway. The warning names
  only the namespace the write carried and stays until a later committed write
  replaces it (#708).
- The `load_testing` and `mtls_auth` templates no longer ship
  `gateway_addresses: []` and `allowed_ca_fingerprints_sha256: []`, which
  Ferrum Edge refuses even after the documented operator field is filled in
  (#707).
- Proxy and upstream editors recognise the inline backend TLS private keys that
  Ferrum Edge `main` withholds from non-admin reads as `[REDACTED]`
  (ferrum-edge#7060) (#704). A backend TLS certificate, key or CA field that
  holds the placeholder shows "Hidden from your role" for a non-admin session,
  and Save stays blocked until it is re-entered or cleared. A placeholder the
  editor does not show refuses the save before it is sent, the proxy page
  now lists masked-placeholder refusals, and a membership change never sends
  a proxy write that carries one.
- The mock admin gateway listed no denied MCP tools even with
  `policy.hide_denied_tools: false`, because it also ORed in
  `discovery.hide_denied_items`, which defaults to true (#706).
- Upstream saves keep every operator-writable subset field and leave out the
  mesh-projected ones. The settings form rebuilt each subset from its name,
  labels, algorithm and hash key, dropping any other subset field it read;
  each row now keeps the subset it was read from and the save merges the
  edited fields onto its writable part. The `subsets[].traffic_policy` fields
  Ferrum Edge projects from a mesh DestinationRule and refuses on every
  operator write (`tls`, `connect_timeout_ms`, `h2_upgrade_policy`,
  `max_retries`, `http1_max_pending_requests`, `http_idle_timeout_ms`,
  `http2_max_requests`, `h2_max_concurrent_streams`,
  `passive_health_check`; `SUBSET_TRAFFIC_POLICY_SERVER_OWNED`) are omitted
  from settings and targets saves alike, as `port_overrides` already was, so
  a read that carries them saves instead of drawing a `400`. A masked key in
  one of those fields therefore no longer blocks a non-admin save. The mock
  admin gateway refuses those fields, and the other mesh-projected upstream
  fields, like Edge.

### Removed

- ProxyForm no longer offers "Max Requests per Connection", and no proxy save
  (editor or membership change) sends `pool_max_requests_per_connection`, even
  when a v0.9.20 read still returns it (#701). Ferrum Edge `main` removed the
  field (ferrum-edge#7218) and refuses any proxy body that carries it, even as
  `null`, so every proxy save from the detail page would have failed. The field
  never had a runtime effect; a v0.9.20 proxy that stored it loses it on its
  next save from Foundry.

## [0.5.5] - 2026-10-08

### Added

- Model `rate_limiting`'s `ipv6_prefix` (1–128, default 64), new in Edge
  v0.9.15 (ferrum-edge#6079), in the guided rate-limiting editor. It is written
  only when set. The `RateLimitingConfig` schema digest and
  `PLUGIN_SCHEMA_SPEC.ref` move to the reviewed v0.9.15 source; the other four
  guided components are byte-identical.
- State Edge v0.9.15's namespace-scoped operator rule for backend TLS
  references in the proxy and upstream Backend TLS sections: where namespace
  claims are enforced, an operator may set only inline PEM, `system://` or a
  `k8s://` Secret in the namespace (ferrum-edge#6094). Edge's `400` is shown as
  returned.

### Changed

- Pair published Foundry v0.5.5 with published Ferrum Edge v0.9.15 and
  `contracts-edge-0.9.15`. The starter defaults to the released Foundry image
  digest; qualification and publication evidence is recorded in the immutable
  compatibility snapshot. Earlier release records remain immutable.
- Re-vendor the same 18 scoped files from published `contracts-edge-0.9.15` at
  `6fb64c5dc2e014204c17609fc717d976f3b4589e`. Only the two vocabularies' Edge
  provenance, OpenAPI digest and a catalog note on the v0.9.15 config-schema
  changes, and the complete canonical invalid expectations, change; the latter
  adds a diagnostic-ref and a gateway-headers negative without Foundry adopting
  those schemas. All 82 plugin entries, provisioning values, manifest schema
  and fixtures are unchanged. Sensitivity provenance moves to the v0.9.15
  source after source equality review.
- Point the `ai_semantic_firewall`, `ai_stream_router`, `api_chargeback_sink`
  and `proxy_alerts` templates at `FERRUM_PLUGIN_SECRET_<NAME>` variables, the
  only plugin-config environment references Edge v0.9.15 admits
  (ferrum-edge#6089), and expect Edge's new unset-variable refusals in the
  plugin-defaults contract.

### Security

- Pair with Ferrum Edge v0.9.15, which fixes 26 published Ferrum Edge security
  advisories. Operators should upgrade Edge; see Upgrading in the
  [v0.5.5 notes](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.5.md).

## [0.5.4] - 2026-10-08

Security and fix patch release against the same published Ferrum Edge v0.9.14
and `contracts-edge-0.9.14` as v0.5.3. The Edge pin, platform digests, contract
pin, plugin sensitivity table and guided schema hashes are unchanged. The
change for namespace-scoped sessions is breaking; see Upgrading in the
[v0.5.4 notes](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.4.md).

### Changed

- Pair published Foundry v0.5.4 with published Ferrum Edge v0.9.14 and
  `contracts-edge-0.9.14`. The starter defaults to the released Foundry image
  digest; qualification and publication evidence is recorded in the immutable
  compatibility snapshot. Earlier release records remain immutable.

### Security

- Bound a namespace-scoped session to the gateway routes its namespace grant
  actually scopes. A session with namespace grants may now reach only known
  namespace-scoped resource routes and an explicit fleet-wide ceiling;
  fleet-wide observability, cluster, mesh, and unknown routes are refused with
  `403 Namespace access denied` before a JWT is signed or the gateway is
  contacted. HEAD is classified like GET. Scoped principals may read and
  validate fleet TLS material but may no longer create, replace, rotate, renew,
  finalize, or delete it. `/health` and `/status` answer a scoped principal with
  only `status`, `timestamp`, `mode`, `admin_writes_enabled`, and `ready`, and
  without the upstream length or validator headers; `/overload` is withheld. The
  credential-read denials and unsafe-path `400`s keep their documented codes and
  run first. This is breaking for namespace-scoped sessions; see
  [Namespace route ceiling](docs/authentication.md#namespace-route-ceiling)
  (#562) ([GHSA-xj6f-9qj5-q2j3](https://github.com/ferrum-edge/ferrum-foundry/security/advisories/GHSA-xj6f-9qj5-q2j3)).

## [0.5.3] - 2026-10-08

Foundry v0.5.3 was published at 10:07:37 UTC after hosted qualification against
Ferrum Edge v0.9.14 and `contracts-edge-0.9.14`. Qualification run
`37758405759`, attempt 1, binds source `e88b83416e7ca6f60bdaa79ccd028c29b1cf99ec`
to tested merge `885934d6bdb01f89d380d4d1010cc4e7627d20d0`. Release PR #560
merged as `74a7be374f5c6fcf1284737907e43d8808bb95c6`, preserving reviewed head
`0430caaa8a97f729cffa065d63c5fcaf54c7ff4d` as its second parent. Release run
`37760444063` succeeded and GitHub release `406687099` was published. The
release image index and platform digests are in the
[immutable record](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.3.compatibility.json).

### Added

- Show the data-plane backend egress attestation that Edge v0.9.14 adds to a
  control plane's `GET /cluster` (ferrum-edge#6020). Each data plane row shows
  its self-reported mode and public-only status, or that its policy is
  unknown, and the control-plane card summarizes the reporting and unknown
  counts, the weakest reported mode and whether every connected data plane is
  public-only. The page says these are self-reports, not host attestation, and
  that disconnected data planes serving cached configuration are not listed. A
  response without the fields renders as before; Foundry still does not read
  `GET /backend-egress-policy`.

### Changed

- Pair published Foundry v0.5.3 with published Ferrum Edge v0.9.14 and
  `contracts-edge-0.9.14`. The starter defaults to the released Foundry image
  digest; qualification and publication evidence is recorded in the immutable
  compatibility snapshot. Earlier release records remain immutable.
- Re-vendor the same 18 scoped files from published `contracts-edge-0.9.14` at
  `ddbdd845733b7046c4393ac951011dafb774db33`. Only the two vocabularies'
  Edge provenance and OpenAPI digest and the complete canonical invalid
  expectations change; the latter adds the backend-egress-policy data-plane
  attestation negatives without Foundry adopting those schemas. All 82 plugin
  entries, provisioning values, manifest schema and fixtures are unchanged.
  Refresh sensitivity provenance after source equality review. All five guided
  schema blocks are byte-identical at the new source, so every pinned hash is
  unchanged; the reviewed schema ref stays at the v0.9.13 source.
- Name Ferrum Edge LLC as the copyright holder and commercial licensor in `LICENSE` (Required Notice, previously "Ferrum Foundry") and `LICENSE-COMMERCIAL.md` (#559).

### Fixed

- Key the Cluster page's data-plane rows per Subscribe stream. Edge v0.9.14
  lists one entry per live stream, so several can share a `node_id`; keying
  rows by `node_id` alone could collapse them.

### Security

- Pin the development-only transitive `shell-quote` dependency (pulled in by
  `concurrently`, which requires exactly 1.9.0) to 1.12.0 with an npm
  `overrides` entry, fixing GHSA-pqg4-j6r4-53mv (critical). No runtime
  dependency changes (#558).
- Keep the browser-facing BFF refusal of Edge's `/deployment-snapshot` with
  Edge v0.9.14, whose deployment mutations now separate
  `durable: "not_started"` and `"not_committed"` from `"unknown"`
  (ferrum-edge#6021). Foundry issues no deployment mutation.

## [0.5.2] - 2026-10-06

Foundry v0.5.2 was published at 18:55:40 UTC after hosted qualification against
Ferrum Edge v0.9.13 and `contracts-edge-0.9.13`. Qualification run
`37511649961`, attempt 1, binds source `bc7ca925b68eac86a42bc394bbf9f25e47efffc0`
to tested merge `f9703947f384a642b9f7144e6be87e8e68b7a8e5`. Release PR #556
merged as `ebd09e8d82f773b6840b1edda67fbac287c3f7a0`, preserving reviewed head
`8f324c52bcf2a48e9532d0fabb46ee2036f3075b` as its second parent. Release run
`37514033958` succeeded and GitHub release `405045848` was published.
The release image index and platform digests are in the
[immutable record](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.2.compatibility.json).

### Changed

- Pair published Foundry v0.5.2 with published Ferrum Edge v0.9.13 and
  `contracts-edge-0.9.13`. The starter defaults to the released Foundry image
  digest; qualification and publication evidence is recorded in the immutable
  compatibility snapshot.
- Re-vendor the same 18 scoped files from published `contracts-edge-0.9.13` at
  `9626821eb089c71f5d4d71268c7b8276a8a5ab50`. Only the two vocabularies'
  Edge provenance and the complete canonical invalid expectations change; the
  latter versions deployment-snapshot and backend-egress-policy negatives
  without Foundry adopting those schemas. Plugin entries, provisioning values,
  manifest schema and fixtures are unchanged. Refresh sensitivity provenance
  after source equality review. All five guided schema blocks are byte-identical
  at the new source; the reviewed schema ref moves to it from the reviewed
  hosted producer export (run 37509542502, artifact 11434665326).
- Bump dependency patch and minor versions (#551, #553); Node floors are
  unchanged.

### Fixed

- Load and compile the vendored service-manifest schema lazily at preview-route
  registration. A missing schema file or a new, unrecognized keyword now
  disables only `/api/service-manifest/preview` with a controlled `503`, logged
  once, while the rest of the BFF starts normally.
- Revoke a backup download's object URL on the next tick instead of
  synchronously after `anchor.click()`, so the browser can begin a large export
  before the blob URL is released.

### Security

- Keep the browser-facing BFF refusal of Edge's `/deployment-snapshot` for the
  v0.9.13 shape, whose new `api_spec_contents` array still returns every stored
  spec document. Edge v0.9.13 conditional snapshot paths can answer a
  deterministic `507`; the BFF relays it unchanged and releases the request's
  long-read or upload permit. Foundry issues no conditional backup, conditional
  restore or deployment mutation, and does not read the backend egress policy,
  whose `schema_version` moves to 2.
- **Guarded-write initial-validator policy (#542, adopted 2026-10-06;
  implemented by #544).** Guarded replacement and deletion refuse an initial
  fresh verification read without one nonempty quoted visible-ASCII strong
  ETag, before any PUT/DELETE. The fixed capability explanation preserves
  drafts and does not claim a content conflict. This removes v0.5.1's initial
  unconditional fallback for guarded proxy, upstream (including targets),
  consumer (including ACL), and MCP policy operations on older/database-less
  gateways and cached reads, even on the paired release. Explicit unguarded
  calls, low-level helpers, plugin membership plans, and unrelated writes
  retain their semantics; tagged reads share the stricter validator parser.
  Valid opaque tokens, stale-content comparisons, namespace/resource/gateway
  fences, body reconstruction, bounded 412 handling and the existing post-412
  untagged refusal are preserved.

## [0.5.1] - 2026-10-05

Foundry v0.5.1 was published at 17:57:15 UTC after hosted qualification against
Ferrum Edge v0.9.12. Original qualification run `37341678624`, attempt 1,
binds source `157fa7f478ea8e987104f6adb3cc41baf1efb2e0` to tested merge
`b01dd9137635739cd453d1e3b507c24ec1aca3e3`. The protected merge preserved
reviewed head `0e47b6b307bca8aa25fe37f54a2224f87d6e1118` as its second
parent. Main push run `37349447989` passed all 11 jobs before tagging. Actual
release run `37351255936`, attempt 1, completed with 13 successful jobs and two
expected reusable publication skips; separate actual architecture, manifest
and GitHub release publishers succeeded. See
[v0.5.1 notes](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.1.md) and its
[immutable record](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.1.compatibility.json).

### Changed

- Pair published Foundry v0.5.1 with published Ferrum Edge
  v0.9.12 source, image, platform manifests, binary hashes and raw OpenAPI
  identity. Starter and development commands use the same digest. Hosted
  qualification and actual publication passed; v0.5.0 and v0.4.0 notes and
  release records remain unchanged.
- Re-vendor the same 18 scoped files from published `contracts-edge-0.9.12` at
  `31f0a21d707795be293d15837c2f77c3d84219d8`, including complete canonical
  invalid expectations. Manifest schema, fixtures, owner status and
  plugin/provisioning semantics are unchanged. Refresh sensitivity provenance
  after source equality review. Adopt the reviewed v0.9.12 schema ref with all
  five component hashes and guided behavior unchanged. Original adoption run
  `37336969590` / artifact `11356821423` and qualified run `37341678624` /
  artifact `11358382729` retain their separate identities; the failed c764
  producer remains historical schema evidence only.

No native deployment profile, conditional restore, capability, Node-floor or
initial untagged-write policy change is included. Existing owner decisions
remain pending.

### Security

- Explicitly refuse the secret-complete `/deployment-snapshot` route through
  the browser-facing BFF for every method and role, including HEAD, after
  authentication and before capacity admission, JWT signing or upstream fetch.
  The denial reuses `FERRUM_BFF_CREDENTIAL_READ_DENIED` and checks the exact
  normalized root pathname, including encoded components, a trailing slash and
  queries. Ordinary masked reads and ephemeral backup downloads retain their
  existing behavior. No native deployment workflow or recovery journal is added.

## [0.5.0] - 2026-10-04

Foundry v0.5.0 was published after hosted qualification against Ferrum Edge
v0.9.11. See the [v0.5.0 notes](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.0.md) and the evidence in
[v0.5.0 compatibility record](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.0.compatibility.json).

### Added

- Authenticated, namespace-authorized Alloy service-manifest v1 JSON preview in
  Settings. Viewers and editors can review bounded desired proxy, upstream and
  plugin fields without applying configuration, contacting a producer, or
  reading TLS paths. The shared schema and all fixtures are vendored at
  published `contracts-edge-0.9.11` at `390edbd5b2485af0988e02f7827fde778d76ae0a`
  in the canonical integrity pin, with canonical invalid expectations.
  Validation fields and fixtures are unchanged; vocabulary provenance now names
  released Edge v0.9.11 with unchanged plugin/provisioning semantics. The shared
  manifest/report status is EXISTING/implemented, with Alloy still unpublished;
  remaining coordinated adoption stays tracked by ferrum-alloy#27/#28. An ADR
  defines the authenticated presentation boundary for future diagnostics; no
  telemetry or report import is implemented.

### Security

- The browser-facing proxy refuses `/consumers/{id}/verification` for every
  method, including HEAD, before signing or contacting Ferrum Edge. The denial
  uses the exact canonical pathname forwarded upstream, including encoded
  components and IDs, a trailing slash, and queries. Ordinary masked consumer
  reads and metadata writes remain supported (#541).
- Backup export downloads the intentional unredacted archive within a temporary
  operation and returns only validated completion counts to TanStack Query.
  Mutation state never receives backup rows, and export uses `gcTime: 0`.
  Object URLs are revoked on success and download setup failure; the request,
  filename, and completion stay bound to the captured namespace and gateway
  target. Export errors retain fixed diagnostics and HTTP status without raw
  response bodies, credential excerpts, or request metadata (#541).
- Namespace cascade deletes now require the BFF request to echo the exact
  target namespace as exactly one literal `confirm=<namespace-name>`. The BFF
  validates the complete query, including text after a second `?`, and forwards
  only its validated confirmation decision as Edge's boolean cascade flag.
  Mismatched names, encoded values, duplicate confirmations, and ambiguous
  query serialization are refused before contacting Ferrum Edge. `confirm=true`
  is accepted only for the namespace literally named `true`. This stateless
  acknowledgment does not prove a prior occupancy `409`, UI typing, freshness,
  or single use (#531, #538).
- The OIDC Relying Party template no longer includes a public session encryption
  key. Foundry blocks enabling it until an operator supplies a unique secret,
  and the plugin defaults contract supplies a generated key when checking the
  remaining template fields (GHSA-hjw6-685j-p5hw). Deployments that enabled
  OIDC from this template must rotate `session.encryption_secret` now. Do not
  carry the old public key in `session.encryption_secret_previous`.
- GHSA-27j6-vr5h-8p6v: with `NODE_ENV=production`, the BFF refuses to start
  when `FERRUM_ADMIN_URL` or a `FERRUM_ADMIN_ALLOWED_ORIGINS` entry is a
  plaintext `http://` origin on a host other than loopback (exact `localhost`,
  `127.0.0.0/8`, or `::1`), and refuses such a runtime `adminUrl` change with
  `400 FERRUM_BFF_INVALID_SETTINGS`. Production also requires
  `FERRUM_TLS_VERIFY=true` for a remote admin URL, at startup and through
  runtime settings, because every admin request carries a
  signed bearer token. `FERRUM_ALLOW_INSECURE_ADMIN_HTTP=true` is the explicit
  exception for a disposable stack; Ferrum Edge uses the same variable for its
  plaintext admin listener, so sharing its env file or ConfigMap also disables
  Foundry's checks. The starter's demo bootstrap, the e2e
  overlay, and the CI container gate set it for their in-network gateways. The
  seeder and the helpers that share its configuration (verify, route smoke,
  contract smoke, capability parity) refuse a remote plaintext admin origin
  with no exception, and the starter preflight no longer mints or sends its
  credentialed probe to one; it reports a remote plaintext admin URL as a
  failure, or as unknown under the override. Breaking: a production
  deployment using remote `http://` must move to `https` or set the override;
  a deployment using remote `https` with `FERRUM_TLS_VERIFY=false` must enable
  verification (and configure `FERRUM_TLS_CA_PATH` if needed) or set the same
  override.
- GHSA-74cv-h27v-866v: startup refuses trusted-proxy identity header names
  that collide. Compared case-insensitively, the user, role, and namespaces
  headers must differ from each other and from the fixed
  `X-Ferrum-Auth-Secret`, and none may be a header HTTP or the BFF already
  uses (hop-by-hop and credential headers, request framing and forwarding
  headers, `X-CSRF-Token`, `X-Ferrum-Namespace`, `X-Foundry-Gateway-Target`).
- GHSA-jw5q-qmrj-m87g: long-running reads now have their own admission pool.
  The config apply-status long poll, backup downloads (`GET` or `HEAD`), and
  namespace-scoped namespace lists previously held a request and a gateway
  connection outside every concurrency limit, because only body-bearing
  requests were counted. `FERRUM_MAX_ACTIVE_LONG_READS` (default 32) bounds
  them per instance and `FERRUM_MAX_LONG_READS_PER_PRINCIPAL` (default 8, at
  most the global value) per authenticated subject. A full pool answers `429`
  with `code: FERRUM_BFF_READ_CAPACITY`, `retry-after: 1`, and `scope`
  `principal` or `all`, without queueing, signing, or contacting the gateway.
  Permits are returned on completion, abort, and disconnect. The admin API
  connection pool is now capped at `FERRUM_MAX_GATEWAY_CONNECTIONS` (default
  the two pools plus 64, at least the two pools plus 16), so slow readers on
  any route cannot hold unbounded gateway sockets; the readiness probe uses its
  own small pool so saturation cannot take the instance out of rotation. The
  SPA's apply-status poll now waits as `Retry-After` asks, with backoff,
  instead of re-polling at once and reporting the status unavailable. The
  starter's nginx configurations also cap in-flight `/api/` requests at 64 per
  client address (`429`), matched on the decoded path.
- GHSA-37q7-fc8p-hchr: a namespace-scoped `GET /namespaces` no longer reads
  the whole fleet registry unconditionally. It stops once every granted name
  is found, reads at most `FERRUM_NAMESPACE_SCAN_MAX_PAGES` pages of 1000
  names (default 50) and otherwise answers `503` with
  `code: FERRUM_BFF_NAMESPACE_SCAN_BUDGET` instead of a partial list, shares
  one gateway read between identical lists in flight (same gateway target,
  transport, signing settings, identity, grants, and query apart from
  `offset`/`limit`; nothing is cached afterwards), ends that read at its own
  deadline or when the last waiting request leaves, and counts against the
  long-running read pool.
- GHSA-rw8r-hrr2-vpc2: the release workflow never reassigns a release version
  tag. The tag must name the commit the run builds, checked at the start and
  again before the registries are written and before the GitHub release is
  created. `supported-pairing.mjs release-ready` refuses a record that is no
  longer the unreleased `candidate`, so a tag moved onto a commit after the
  release step cannot republish the version. Before any build, the workflow
  refuses a version that already has a GitHub release, or whose `vX.Y.Z` or
  `X.Y.Z` tag on Docker Hub or GHCR carries another commit's
  `org.opencontainers.image.revision` (`scripts/release-image-identity.mjs`).
  The manifest job computes the index digest it would publish and compares
  both version tags in both registries before writing either: an absent tag is
  created, a tag already naming that digest is left alone (an idempotent
  rerun), and any other digest fails the release. The published digest is
  recorded in the job summary and the GitHub release notes.

### Changed

- Pair Foundry v0.5.0 with the published Ferrum Edge v0.9.11 source, binaries
  and default multi-architecture image. Hosted qualification passed; SQLite
  profiles, Node floors and authority tiers are unchanged. Preserve the exact
  v0.4.0 compatibility record and history. The v0.5.0 source, image index,
  release run, platform manifests and independently verified Docker Hub
  platform configs are recorded in the compatibility record. GHCR hosted
  publication passed, but anonymous registry reads returned 401 and are not
  claimed as independently verified.
- Compatibility metadata version 2 records the published source, image and
  release CI evidence alongside the separate hosted qualification source and
  tested merge. Release readiness verifies hosted CI jobs, attempts, ancestry
  and source/pairing trees. Original tested/source/base identities and main ref
  are captured in the immutable checkout job; advancing live PR metadata to
  record evidence does not invalidate an otherwise unchanged qualified tree.
- The existing plugin-schema drift checker exports exact fetched component
  blocks and hashes to a hosted JSON artifact with a checksum, even on drift.
  Uploads require both nonempty files and successful hashing, and include the
  attempt to preserve prior evidence. The reviewed schema ref now adopts the
  actual c764 export from hosted run 37239682559 / artifact 11316747307; only
  `RateLimitingConfig` changed. Guided edits preserve its unmodelled MCP object,
  null and omitted states without inferring controls or defaults. The canonical
  pin adopts the actual published v0.9.11 tag byte-exact, preserving full
  descriptions and their historical preparation wording. The prior r2 tag and
  released v0.4.0 pairing remain immutable.

- The runtime image is distroless again (#533):
  `gcr.io/distroless/nodejs24-debian13:nonroot`, pinned by index digest, now
  that upstream ships the fixed `libssl3t64` 3.5.7-1~deb13u3. The temporary
  `node:24-trixie-slim` runtime, its build-time OpenSSL and `libpcre2-8-0`
  package pins, and its shell and apt/dpkg are gone. The image still runs as
  `65532:65532` with `/nodejs/bin/node` as its entrypoint and in its
  HEALTHCHECK, and the starter test again requires the distroless base.

### Fixed

- Encode dynamic Admin API path segments across resource endpoints and reject
  empty or dot-segment identifiers, preventing decoded route identifiers from
  retargeting requests. Addresses GHSA-64c9-hw76-jqmh.

## [0.4.0] - 2026-10-01

Pairs with the published **Ferrum Edge v0.9.10** release,
`ferrumedge/ferrum-edge@sha256:430d6a7d41361de5ad12562786481f97f1e97fef72a0b5f1a0699eced7cdd4cc`.
See `docs/compatibility.md` and the [v0.4.0 notes](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.4.0.md).

### Added

- Proxy pages gain an MCP Tools tab for `mcp_gateway` proxies (#505). It reads
  Ferrum Edge v0.9.9's cached tool catalog (`GET /proxies/{id}/mcp/tools`) and
  lists every tool with its public name, source (an upstream MCP server, or the
  OpenAPI operation that generated it), description, annotations, configured
  and effective policy, whether it is listed and callable, and its
  `allowed_groups` / `denied_groups` grants, together with each instance's
  catalog state, servers, and fixed-text refresh errors. The catalog is
  node-local: on a control plane, or a node that does not serve the proxy,
  Foundry shows `not_served` with the reason and where the catalog lives
  instead of an empty list, and still lists the stored policy.
- Inline per-tool policy editing: allow, deny, hide from discovery, or remove
  the entry, plus allowed and denied groups. A save replaces one
  `policy.tools` entry through the conditional-write path (`If-Match` from the
  read every other field is rebuilt from), omits `labels` so `provisioned-by`
  survives, says that removing an entry leaves a tool hidden from new sessions
  until configured under Edge's default `discovery.on_new_tool`, checks Edge's
  grant rules first, and is refused before sending when the session's read
  masks a value. A saved change is marked "not yet live on this node" until
  the catalog reports it.
- An AI governance summary on the same tab: whether `ai_tool_governor`,
  `ai_prompt_shield`, `ai_transcript_audit`, and a `rate_limiting` tool-call
  limit run on the proxy, whether each is configured for MCP `tools/call`
  (a limit whose `mcp_tool_calls.endpoint_path` is no gateway endpoint counts
  nothing here; one whose `tools` names a subset, or that leaves another
  gateway endpoint uncounted, is marked partial), and a warning when an
  agent-facing endpoint has none.
- The mock admin gateway serves `GET /proxies/{id}/mcp/tools` with the v0.9.9
  shape and node-local states, has an `mcp_gateway` demo proxy, and refuses
  the `policy.tools` shapes Edge refuses.

### Changed

- Foundry v0.4.0 pairs with the published Ferrum Edge v0.9.10 multi-architecture
  release, qualified in [#524](https://github.com/ferrum-edge/ferrum-foundry/pull/524).
  Edge v0.9.10 contains
  ferrum-edge#5954: `mcp_gateway` and `ai_prompt_shield` refuse non-UTF-8
  charset inputs and fail closed on uninspectable or over-nested JSON-RPC
  batches (GHSA-4f9m-cfqg-fhx9, GHSA-f2jp-59r9-fp64). No admin API or
  plugin sensitivity rules changed from v0.9.9.

- Qualify the published Ferrum Edge v0.9.9 release for the next Foundry pairing
  (#512). Gateway-backed CI, the deployment starter, and local-run instructions
  use its multi-architecture image digest. Foundry v0.3.0 remains the last
  released Foundry version. Edge v0.9.9 adds a viewer-readable MCP catalog
  route, which the capability parity contract probes and requires to answer
  with the handler's own `Proxy not found`; proxy support for semicolon path
  parameters, which the proxy form edits for HTTP proxies only; and a `400` for
  writes that echo masked secret placeholders, which the Pinned Gateway
  Contract checks with an `operator` read-modify-write of a plugin
  configuration whose endpoint path is masked.

- Plugin configuration and upstream editors no longer treat a masked secret as
  a value that survives a save. An `operator` read shows plugin secrets,
  credential-bearing endpoint URL components, and an upstream's Consul token as
  placeholders (`[REDACTED]`, `redacted@`, `/[REDACTED_PATH]`,
  `?[REDACTED_QUERY]`, `#[REDACTED_FRAGMENT]`), which Edge v0.9.9 refuses to
  accept back (ferrum-edge#5925). Each such field is now marked "Hidden from
  your role", and Save stays blocked until it is re-entered or cleared with its
  Clear action; clearing omits the field, which deletes the stored secret
  because `PUT` is a full replace. Foundry's placeholder check mirrors Edge's
  `is_redaction_placeholder` exactly, and it blocks only where Edge refuses:
  never for an `admin`, whose reads are raw, and for other roles only at the
  fields the read masks, found by replaying Edge's schema rules, name floor,
  and URL-userinfo sweep. A placeholder-shaped value anywhere else (such as
  `ai_prompt_shield`'s `redaction_placeholder`) gets a warning and is saved as
  written; a plugin Foundry has no rules for keeps every placeholder blocked.

- Pin Ferrum Contracts `contracts-edge-0.9.9` for the plugin catalog and
  `provisioned-by` vocabulary, with CI checks for vendored file integrity and
  Foundry's local catalog and provisioning markers. The contract test also ties
  the pin to the Ferrum Edge release qualified in `docs/compatibility.json`, and
  the README names ferrum-contracts as the org's central contract store.

### Fixed

- The plugin-sensitivity drift check now reports an equal-length rule pair that
  differs only by a wildcard (`x.*` against `x.b`), whose order changes which
  masked-placeholder sites Edge handles first, instead of skipping it as a
  duplicate. A pair is a duplicate only when both paths match segment for
  segment after normalization and the sensitivity is equal (#515).

- TLS inventory, managed material, ACME, and event reads now show an
  unavailable or stale state with the read error instead of reporting an empty
  store when the gateway read fails (#511). Managed certificate, OCSP, and
  JWKS material validation errors from Ferrum Edge v0.9.9 now attach to their
  corresponding form fields (#517).
- The capability-parity contract no longer misclassifies a `file`/`dp` gateway
  as admitting `POST /restore`. In those modes Edge has no configuration
  database, so `handle_restore` calls `require_db` before its write gate and
  answers the documented `503 {"error":"No database"}` rather than the
  read-only `403`. The contract accepts that exact typed `503` as an expected
  read-only outcome under a read-only expectation, never describes a `503` as
  admitted, and still fails on a `2xx` the model treats as read-only or on a
  `503` of any other shape (#516).

- Settings namespace selection now reports a failed registry read as
  unavailable with a retry action. Manual namespace entry remains available as
  a clearly labeled fallback during an outage, while a successfully empty
  registry keeps the manual-entry flow.
- An `operator` can save plugin configurations and upstreams against Ferrum
  Edge v0.9.9: the editors no longer send the placeholders their masked read
  returned, which Edge refuses with `400`. When Edge does refuse a save, the
  page lists the JSON pointers it names, once. A non-admin targets save on an
  upstream whose Consul token is masked is refused before anything is sent,
  with the reason, instead of resending the placeholder. A failed membership
  change no longer tries to restore a plugin configuration that was read
  masked for the session's role; the recovery report names the fields that
  need manual recovery.

### Security

- Upgrade the runtime image's `libpcre2-8-0` to `10.46-1~deb13u3` (pinned, from
  the Debian security feed) for CVE-2026-103111, an out-of-bounds write via a
  crafted regular expression (#513). The pinned `node:24-trixie-slim` base still
  carries `10.46-1~deb13u2`.
- Update production dependencies `brace-expansion` and `fast-uri` to versions
  that fix reported denial-of-service and URI parsing vulnerabilities.
- Temporarily run the container on `node:24-trixie-slim` (digest-pinned) instead of `gcr.io/distroless/nodejs24-debian13:nonroot`, whose pinned `libssl3t64` carries fixable high-severity findings (CVE-2026-75804, CVE-2026-84782) that upstream has not rebuilt. This is not a distroless image: Node package managers (npm, npx, corepack, yarn, whose bundled dependencies carry their own findings) are removed, but a shell and apt/dpkg remain until #504. The runtime stage upgrades only `libssl3t64` and `openssl-provider-legacy`, pinned to `3.5.7-1~deb13u3` (and, since the entry above, `libpcre2-8-0` pinned to `10.46-1~deb13u3`) from the live Debian security feed (the build fails if a pinned version is gone, and each publish or release rebuild fetches it again). It runs as the numeric user `65532:65532`, so Kubernetes `runAsNonRoot` can verify it, and keeps Node as the entrypoint at the distroless path `/nodejs/bin/node`, so the starter's demo backend works with this image and with already-published distroless images. The Container Gate now also requires a numeric runtime user and proves the process is not root and that there are no Node package managers in the image. Return to distroless: #504.
- GHSA-gg76-x87w-mj4v: starter preflight and walkthrough helpers now send the trusted-proxy proof over HTTPS or HTTP only to exact `localhost` or verified IPv4/IPv6 loopback literals. DNS hostnames are never treated as loopback based on their text (#507).

## [0.3.0] - 2026-09-27

Pairs with the published **Ferrum Edge v0.9.8** release,
`ferrumedge/ferrum-edge@sha256:e5b204f9448d4ec210a57dbd2badece5f4359d5d544522fa48dcdfeef033b385`.
Static authentication mode now requires `FERRUM_JWT_NAMESPACES` (see "Breaking").
See `docs/compatibility.md` and the [v0.3.0 notes](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.3.0.md).

### Breaking

- Static authentication mode now refuses to start when `FERRUM_JWT_NAMESPACES` is unset, and the error names both options: exact namespace names, or `*` for every namespace. An unset variable previously granted the static principal every namespace without saying so. To keep that behavior, set `FERRUM_JWT_NAMESPACES=*`: the static principal stays unrestricted and its gateway JWTs carry no `ns` claim. `trusted-proxy` mode is unchanged: there the variable only scopes the readiness probe and may stay unset. See [v0.3.0 notes](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.3.0.md) → "Upgrading from v0.2.0" (#462).

### Changed

- Foundry v0.3.0 pairs with the published Ferrum Edge v0.9.8 release (commit `e27f2109216352c3fe9e67a7014611f3f66daa91`; `linux/amd64` `sha256:0e629633ad55368002c415bbf76d4c91f3741519a33dd310045531d791d9a592`, `linux/arm64` `sha256:1e900bd537814fdc864ee1830bbd7a1e1f2785074a5da088a3d9cdd738b532f9`). It is recorded as `edge.release` and is `edge.image`, so CI, the deployment starter, and the local-run instructions run it instead of v0.9.7. Edge's admin API source, plugin configuration projection, and plugin scope merge are unchanged from v0.9.7, so conditional writes (ferrum-edge#5661) and the `proxy_id` filter (ferrum-edge#5726) behave as before; `PLUGIN_SENSITIVITY_SOURCE` records the re-read at the v0.9.8 commit. `package.json` and `foundry.version` are `0.3.0`, and the archived release notes are [v0.3.0.md](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.3.0.md).
- UI polish pass. Every page opens with the same title bar, whose actions wrap under the description on a phone, and create and detail pages link back to their list. The dashboard shows Foundry connection and gateway health side by side, keeps its refresh controls in the title bar, and uses the sidebar's icon for each resource. Resource tables sit flush with their cards with aligned cells and one em dash for an empty value; a stream proxy lists its listen port, a plugin priority override is a plain number marked "override", and pagination stays on one line on a phone. Dates share one format, machine keys read as labels ("Half-open", "mTLS credentials", sentence-case health fields), buttons beside inputs match their height, the Health page uses two columns on wide screens, environment-configured Settings are shown read-only, and a small brand mark replaces the 515 KB illustration in the sidebar, favicon, phone header, and sign-in page.

### Fixed

- Metrics: the dashboard's requests per second and status-code rates are no longer computed from two different gateways' counters after the BFF is re-pointed. The stored request sample now names the gateway target it was observed on; a sample from another target, or one naming none, is ignored, and the first reading from a new target replaces it, so the rate stays unavailable until two readings from the same gateway exist — including after switching back to an earlier target. A reload that binds the same target still bridges with a recent sample (#476).
- Saving an upstream no longer rewrites a subset selector whose label key contains `=` or whose value contains `,`. Subset labels are now edited as separate key and value fields instead of one `key=value, …` string, and a selector the operator did not touch is written back exactly as it was read. An edited label is sent exactly as entered; a label with no key, a duplicate key, or a subset left with no labels is refused on the row instead of being dropped (#479).
- Effective policy now excludes an attached `proxy_group` plugin configuration if it carries `proxy_id`. This matches Ferrum Edge v0.9.7's full plugin composition check, which accepts an associated group configuration only when `proxy_id` is absent; otherwise Foundry could report policy that the gateway does not apply (#472).
- An open upstream target form no longer lets a background refresh advance its write guard past the draft. Opening the add or edit form captures the target list on screen and the guard built from it; the saved list is computed from that capture, so a concurrent change to the targets that a refetch brought into the page is refused with the original/current/proposed comparison and the draft kept, instead of being overwritten by a save the guard approved against the newer list. Settings changes picked up by the same refetch still compose, and "Discard my draft and reload" from a targets refusal closes only the target form. The open form and its captured list are now one piece of state, so Update Target can no longer return without saving or saying why; and after a removal that committed but is not yet live, an open form adopts the fresh read only when it holds exactly the list the removal wrote, instead of refusing every later save against the operator's own removal (#445).
- The upstream target editors are bound to the target they edit rather than to a row position. Removing an earlier target, or a refresh that inserts one, no longer moves the open editor onto another row or discards its draft, on both the Targets tab and the Configuration form (#448).
- A restore no longer leaves pre-restore detail entries behind to seed editors. It retires the restored namespace's proxy, upstream, consumer, plugin configuration, and API spec detail caches, and its inactive lists of those kinds (a proxy-group plugin's membership is seeded from the proxy list) — after a success, a committed-but-not-live answer, an unobserved outcome, or any server failure whose answer does not prove the namespace unchanged — so reopening a restored resource loads and shows what the gateway now holds (#446).
- Saving an unrelated upstream change no longer adds `SameSite=Lax` to a sticky-hash cookie stored without a SameSite attribute. A `null` or omitted attribute is kept as it was read, the SameSite selector offers "Not set", and Lax is the default only for a cookie configuration the form creates (#449).
- Upstream target edit and remove buttons, target tag remove buttons, and subset remove buttons now have accessible names that identify the target, tag, or subset they act on; their icons are hidden from assistive technology (#455).
- A consumer credential write the gateway answered as committed but not yet live no longer leaves the credential form armed. Appending a key, JWT, or HMAC secret, replacing basic credentials, and deleting a credential now complete as the durable writes they are: the secret is shown once, the draft and its submit action are cleared, the consumer is re-read, and the card states that the change is committed but not yet proven live, so a second click can no longer append the same secret again. A credential add whose answer was lost keeps its draft but cannot be resubmitted until the consumer has been re-read, and an indexed delete whose answer was lost requires a fresh selection. Neither outcome retains the secret-bearing request in the mutation's error (#451).
- A set `FERRUM_JWT_NAMESPACES` that names no namespace — empty, whitespace only, or commas only — previously loaded as if the variable were unset, leaving the static principal unrestricted and its gateway JWTs without an `ns` claim. It is now a startup error in either authentication mode, as are an invalid name and `*` combined with names; `*` alone is the explicit spelling for every namespace. Empty entries are dropped when at least one entry remains, as before, so `tenant-a,,tenant-b` means `tenant-a,tenant-b` and `*,` means `*`. Leaving the variable unset in static mode is now a startup error as well; see "Breaking". Runtime settings apply the same rules: `jwtNamespaces: []` is refused with `400 FERRUM_BFF_INVALID_SETTINGS` instead of clearing the restriction, every namespace is granted only by `["*"]`, and a session holding namespace grants can narrow the defaults but not widen them (`403 FERRUM_BFF_NAMESPACE_GRANT_EXCEEDED`, logged as a warning with the actor and requested grants). `GET /api/settings` now always includes `jwtNamespaces`, reporting an unrestricted static principal as `["*"]` (in `trusted-proxy` mode this describes only the readiness probe's scope). The Settings form refuses an empty or mixed grant list before saving, leaves untouched grants out of a save so a session narrower than the defaults can still change other settings, and shows a refused widening on the field. In `trusted-proxy` mode, an `X-Ferrum-Namespaces` header that is present but empty or whitespace only was read as the omitted header and made an admin unrestricted; it is now rejected with `401` for every role, while an admin that omits the header remains unrestricted. nginx drops empty `proxy_set_header` values, so the deployment starter is unaffected. See `docs/deployment.md` → "Downstream JWT claims" (#460).
- The consumer credential card reports a credential add whose answer was lost more honestly and keeps it locked correctly. Because secrets are listed redacted and basic credentials are not listed, the re-read can only say a key, JWT, or HMAC credential was *likely* stored (the count went up) or likely not; for a basic add it says presence cannot be observed and points to "Replace basic credentials", which is safe to repeat but revokes every existing basic password. The lock is now judged against the consumer revision recorded when the lost answer arrived, so a refetch that landed during the write can no longer re-arm the form after the write's own re-read fails. The "outcome unknown" status line now survives Cancel and reopening the form until a later add, replacement, or delete of all basic credentials completes; deleting one listed credential keeps it and, if that credential was listed before the add, discounts it from the count comparison. A double submit sends one write. A rejected add no longer surfaces or retains a secret the gateway echoed: every submitted value is replaced by `[REDACTED]` throughout the gateway's error body — raw, JSON-escaped, and with surrounding whitespace trimmed — before any field is trimmed or shortened for display, so neither a long secret nor a whitespace-padded one survives in part, and the global error popup is not shown for it (#466).
- Follow-ups to the upstream target editor and namespace-grant changes (#464). An open target edit form is keyed by its own opening rather than by its target's `host:port` occurrence, so removing an earlier target with the same address no longer remounts the form and discards the typing, and after a committed-but-not-live removal the page does not adopt, the form stays on its target's row instead of appearing as an extra "no longer listed" row beside it. A committed-but-not-live target write is adopted when the fresh read holds the written list with empty optional members (`path`/`locality` `null`, `tags` `{}`) left out, and the gateway contract now checks that the pinned Edge reads a Foundry-shaped target list — duplicate addresses included — back as written. Add Target and Edit are disabled while a target form is open, so opening another no longer silently replaces its draft, and a target or settings save submitted while another save is in flight says why nothing was sent instead of returning silently. A refused namespace-grant widening in Settings is reported once, on the field, instead of also raising the global error popup; any other `403` from that save is one toast with the BFF's reason. Reordering or respacing the grant text no longer counts as a change. `PUT /api/settings` answers a `jwtNamespaces` that is not an array of strings with `400 FERRUM_BFF_INVALID_SETTINGS` for every session instead of reporting (and logging) it as a widening. The authentication and deployment guides now state that in `trusted-proxy` mode a global admin is expressed only by omitting `X-Ferrum-Namespaces` (the identity proxy must not send it, or must strip it, for that identity), and that a literal `*` — alone or with names — and namespace globs are rejected with `401` for every role, admins included; this behavior is unchanged and is now covered by tests for each role.
- The mobile navigation drawer now opens as a modal dialog, moves and contains keyboard focus, closes with Escape or its close button, and returns focus to the sidebar toggle. The toggle exposes its expanded state and controls relationship (#450).
- Editing a host-only HTTP or HTTPS proxy now keeps its `listen_path` absent instead of changing it to `/`; new proxies still default to the root path (#447).
- Raise the supported Node.js minimums to 22.22.2 and 24.15.0 to match the locked jsdom toolchain; the Quality Gate now tests both minimum patch versions (#452).
- Sessions follow the authentication lifecycle and the browser's shared CSRF cookie. A session read that completes after a confirmed sign-out no longer restores the signed-out principal and CSRF value; an older refresh can no longer overwrite a newer role or namespace grant; and a late `401` — from a session read or from any request through the client's global hook — no longer clears a session accepted after that request was sent. Sign-in, sign-out, and unmounting the provider retire and abort reads in flight, and a replaced provider can no longer publish a token or clear its replacement's cache (#435). When one tab renewed the trusted-proxy CSRF cookie, other open tabs kept sending their own older token and their writes and sign-out were refused with `403 CSRF validation failed` until their next refresh; each unsafe request now sends the current value of the cookie the BFF names in its session response (`csrfCookie`). The BFF's double-submit and signature checks are unchanged (#436).
- A runtime `adminUrl` change no longer lets one gateway's cached data, drafts, or operations cross to another. Every session, settings, and proxied BFF response names its gateway target (`X-Foundry-Gateway-Target`, a keyed digest of the admin origin), each page load binds the first one it sees, and every later gateway-facing request declares it. The BFF refuses a request declared against a replaced target with `409 FERRUM_BFF_GATEWAY_TARGET_CHANGED` before signing or forwarding it, in the same step that reads the configuration it forwards with, so the next page of a listing, a membership plan's later steps, the apply-status poll, a create drafted in an idle tab, and a settings save that would have reverted the change all stop instead of reaching the new gateway. A tab that sees another target — from its own save, the periodic session check, or that refusal — sends nothing more, drops live-apply monitoring so a late answer from the old gateway cannot repopulate it, discards cached reads, and replaces the workspace (editors, confirmations, capability observations) with an explicit reload state. Same-target refreshes and saves leave drafts alone. See `docs/authentication.md` → "Gateway target binding" (#437).
- Effective policy no longer counts a global plugin that the gateway replaces with a same-name scoped instance. When a proxy's `plugins` list attaches an enabled proxy- or proxy-group-scoped configuration, the global configuration of the same plugin name no longer appears in the proxy's effective plugins, plugin counts, consumer access analysis, or a consumer's Matched Proxies, so a proxy-scoped `access_control` that allows a consumer is no longer reported as denied by a global ACL the gateway does not run. This follows Ferrum Edge v0.9.7's scope merge, including its additive exceptions: request and response size limiters, and the exact Istio route-transform consumer, keep the global instance. A disabled or unattached scoped configuration still shadows nothing (#469).
- The Matched Proxies tab no longer scans every plugin configuration for every proxy on each render. Effective-policy resolution now looks each proxy up in a plugin-attachment index built once per plugin collection and reused for every proxy on screen, so a large namespace stays responsive after the tab opens. Matching is unchanged: global, direct, and proxy-group scope, the gateway's protocol filter, priority and id ordering, and the complete-or-unknown policy semantics produce the same plugins and decisions as before (#454).
- BFF: a proxied write whose body the gateway refused unread (or never reached) now gets its response reliably. Instead of closing the connection over the unread upload — which let the kernel reset it, so a client still writing could lose the `4xx`/`502` and see `EPIPE`/`ECONNRESET` — the BFF discards the remainder and reuses the keep-alive connection. A drain lasts at most the request's remaining upload budget or 5 seconds, with `FERRUM_WRITE_TIMEOUT` as its idle bound; it lasts at most 1 second when the request declared a `content-length` over 4 MiB, and at most 1 more second once it has discarded more than 4 MiB, before the connection is closed. A request that timed out its own upload is closed without draining, every drain is abandoned as soon as shutdown begins so it cannot hold the process past `FERRUM_SHUTDOWN_TIMEOUT`, and a sender that outlasts its bound, or arrives while `FERRUM_MAX_ACTIVE_UPLOADS` drains are already running, is disconnected. Drains use their own pool, so an instance can hold up to twice `FERRUM_MAX_ACTIVE_UPLOADS` body-bearing proxied sockets, plus the signed-out drain pool added in #468; see `docs/deployment.md` → "Upload bounds" (#453).
- BFF: an upload refused before it reaches a handler — a `401` or `403` from authentication, or an upload-capacity `429` — is now discarded under the BFF's own drain bounds instead of Node's own discard, which had no concurrency cap and read an unauthenticated sender's body until the server's request timeout (about five minutes). This covers every route, including `/api/settings`. The drain now also sees the bytes it discards when nothing had read the body (every such refusal, and an early `413`/`401`/`409` inside the proxy handler), so the 4 MiB cap applies to a chunked body instead of the drain running for its full time. A request with no authenticated principal drains from its own pool of 8 slots (or `FERRUM_MAX_ACTIVE_UPLOADS`, if lower) for at most 1 second, so unauthenticated senders cannot make a signed-in rejection close its connection instead of draining. `docs/deployment.md` → "Upload bounds" states the exact bounds and now recommends a per-client connection cap at the ingress proxy (#468).
- Effective policy no longer reports a proxy whose only access policy is `access_control` as public. Ferrum Edge v0.9.7 rejects every request with `401` when no plugin has identified a consumer or authenticated identity, whatever the allow or deny lists say, so a proxy with an untriggered ACL and no effective authentication plugin (including one whose only auth plugin is HTTP-only on a stream listener) now reads as denied for every consumer, and its Consumers tab states that the gateway rejects every request. A triggered ACL without authentication, or a plugin outside Foundry's catalog that may establish an identity, is conditional rather than public. A proxy with neither authentication nor an ACL is still public (#470).
- Creating a consumer, and every other write that carries a secret, no longer surfaces or retains a secret the gateway echoes in a refusal. Consumer create (its keys, passwords, and JWT/HMAC secrets), plugin configuration create and update — including a membership plan's rollback — (classified the way Ferrum Edge v0.9.7 projects a plugin configuration for a non-admin read: its per-plugin rules, such as `ai_semantic_cache`'s `semantic_embedding_auth_header`, `proxy_alerts`' `channels.*.body_template`, `api_chargeback_sink`'s `clickhouse.insert_query_params.*`, and every `kafka_logging` `producer_config` property off Edge's safe list such as `ssl.key.pem`, then credential-shaped field names at any depth and the userinfo, path, and query of any URL; every string of a plugin Edge's table does not name), upstream create and update (the Consul `token`), TLS key material and ACME account credentials (managed record create and update, ACME certificate import and replacement, order creation, renewal, and validation), and batch create now apply the credential card's redaction: every such submitted value is replaced by `[REDACTED]` throughout the gateway's error body — raw, JSON-escaped, trimmed, and line by line for a multi-line value such as a PEM key, whose armor lines stay readable — before any field is trimmed or shortened for display. The failure reaches the page as a plain error that keeps the status and the redacted body but not the request, its options, or a `cause`. The global error popup is still raised for these writes, with the same status, URL, and outcome but the redacted body, so a write whose answer was lost still opens the "Outcome unknown" dialog. The plugin, upstream, and TLS mutations no longer keep their submitted body in the mutation cache once the form is gone. A plugin membership plan's failure message now includes the gateway's (redacted) reason (#478).
- Guided plugin edits preserve literal string values such as `"null"` and keep explicit JSON `null` only when it was actually read as null. Editing another field no longer changes Redis prefixes or usernames, and a newly typed Redis password of `null` remains a string (#483).
- BFF: `FERRUM_JWT_SECRET` is now used exactly as configured. The BFF trimmed surrounding whitespace from it before signing, while Ferrum Edge verifies with its `FERRUM_ADMIN_JWT_SECRET` verbatim, so the same key with leading or trailing whitespace set on both produced tokens the gateway refused with `401`. A blank or whitespace-only value is still refused at startup, and the 32-character minimum is now measured in UTF-8 bytes, as the gateway measures it, in both the BFF and the shared signer used by the demo seeder, which also no longer trims the key (#486).
- A failed backup restore, API spec import, or API spec replacement no longer surfaces or retains a secret the gateway quotes back. Each is now reported like the other secret-bearing writes: the error keeps the status and the body with every submitted secret replaced by `[REDACTED]`, but not the request (the whole backup or spec document), its options, or a `cause`, and a spec write whose outcome is unknown keeps only that redacted error. For a restore, the secrets are the backup's consumer credentials, plugin configuration secrets, and other credential-shaped values, plus each API spec document it carries. A JSON spec document is classified by position, each `x-ferrum-plugins` entry by its plugin's rules; a YAML document cannot be parsed in the browser, so every scalar in it is treated as secret. The restore card's recovery details, the API spec deletion confirmation, and the outcome-unknown handling read the redacted error unchanged, including when a credential in the backup is a short word such as `api` or `true`: no value shorter than 8 characters is matched in the body's keys or in the top-level fields those checks read (`code`, `phase`, `rollback`, `failure_class`, `confirmation_required`); a nested field of the same name is redacted in full. A YAML spec document's value after a quoted key with no space (`"api_key":"…"`, as in a document that is almost JSON) a double-quoted value continued onto the next line with a trailing `\`, also as the joined whole, and each of several key and value pairs on one line are now found too. The redacted error keeps the original error's name, so a client timeout is still reported as one, and the restore and API spec import and replacement mutations no longer keep the backup or document in the mutation cache once the page is gone (#485).
- Redaction no longer destroys the gateway's error detail when a short value is treated as secret only because nothing classifies it, such as a string in an unknown plugin's configuration or a scalar in a YAML spec document. A value like `a`, `1`, `on`, or `error` that is shorter than 8 characters is now redacted only where it stands as a whole word in a string, and never in an object key, so the body's `error` key, its code, and the `[REDACTED]` markers stay intact. A classified secret is still redacted wherever it appears in a string value, whatever its length. Every match is now found in the original text and replaced in one pass, so one replacement can no longer split another's marker. Ferrum Edge's plugin sensitivity table is now in `src/api/pluginSensitivity.ts`, together with the Edge commit it was checked against. The Pinned Gateway Contract job fetches Edge's `plugin_config_projection.rs` at the pinned commit and fails if Foundry's table differs. The table's unit test fails if the recorded commit is not the pinned one, so moving the Edge pin requires re-checking the table (#487).
- Scanning a YAML API spec document for secrets no longer slows down sharply on a long flow list, a long chain of quoted keys, or deeply nested flow brackets: each distinct scalar on a line is expanded once, and splitting a flow collection is linear in its length. A double-quoted value continued with a trailing `\` is now also recorded as the joined whole, over any number of lines, when a quote earlier in the document — in a comment or in block-scalar prose — has put the line scan out of step with it. A block scalar's content line that ends in a colon, such as `secretpart:`, is scanned instead of being skipped as a bare key, including under `- key: |` and `- |` (#491).
- YAML secret scanning now recognizes block-scalar headers with anchors and tags, so key-shaped scalar content is included. Comment lines that resemble block headers no longer make following key-only prose redact as a secret; ordinary block headers retain their existing collection behavior (#493).

## [0.2.0] - 2026-09-25

The first Foundry release paired with a published Ferrum Edge release:
**Ferrum Edge v0.9.7**, `ferrumedge/ferrum-edge@sha256:4c9530e09443649526dc4fbbec0720ba7b47ceb91b0dd5cb06db85430908874a`.
See `docs/compatibility.md` and the [v0.2.0 notes](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.2.0.md).

### Changed

- Foundry v0.2.0 pairs with the published Ferrum Edge v0.9.7 release (commit `8fed1346ce2e267eb69c03683cb89ea44d785e0b`; `linux/amd64` `sha256:e4d4367e815e86f510c28d8f831ca3502b7c9d5f21fd0eeabeb609a8c8e6f47f`, `linux/arm64` `sha256:7d3d28d2529dfb6a303b734fad0bf35ebec07caa95f5632e81d92170baf15fab`). It is recorded as `edge.release` and is `edge.image`, so CI, the deployment starter, and the local-run instructions run it instead of v0.9.5. v0.9.7 is the first published Edge release after v0.9.5 (v0.9.6 was tagged but never published) and includes ferrum-edge#5661, so guarded full-replacement saves and detail-page deletes are now atomic against the qualified gateway: a writer that commits between the guard's verification read and the write is refused with `412`. `package.json` and `foundry.version` are `0.2.0`, and the archived release notes are [v0.2.0.md](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.2.0.md) (#385, #439).
- The gateway contract now requires what the pairing depends on: the pinned gateway must issue strong `ETag`s and refuse stale and invented `If-Match` tags with `412`, a malformed `If-Match` and one on a create with `400`, and the upstream probe targets Edge v0.9.7 refuses; and `GET /plugins/config?proxy_id=` must return exactly the proxy's configurations, an empty page for an unknown id, and `400` for an invalid one (#385, #439).
- TLS managed stores and ACME certificates, orders, and accounts now use server pagination and fetch only the visible page. ACME order pages poll only while an order on that page can still change (#431).
- CI, the deployment starter, and the local-run instructions now run the published Ferrum Edge v0.9.5 release, `ferrumedge/ferrum-edge@sha256:eca46c84bca92d6ef467979f8846537f7ab56c0cdc137befff465526a10fe10f` (commit `20e76030a05dc49c3804e969516c94ab101110b9`), instead of the pre-0.9 development build `main-b96cfaa…`. v0.9.5 moves out of `edge.rejected_images`: the two failures recorded against it were Foundry assertions encoding pre-0.9 behaviour. The first-success walkthrough (`scripts/starter-journey.mjs`, `docs/getting-started.md`) now shows that Edge attaches a proxy-scoped plugin configuration to its proxy on create (ferrum-edge#4611), so the route is protected at once, and still proves the manual attach is idempotent and the route refuses anonymous and wrong-key callers. The namespace-isolation journey now asserts that the same id in two namespaces is two independent resources (ferrum-edge `5db1d77a8`) — reads, writes, deletes, lists, a namespace switch, and a late response for the previous tenant all stay with their namespace — instead of expecting a `409`. The plugin membership plan was checked against Edge's attach-on-create and re-home proxy bumps, with tests pinning that they never trip its stale-write checks. v0.9.5 lacks ferrum-edge#5661, so the supported pairing still needs the next Edge release (#409).
- The Ferrum Edge image CI qualifies now has a single source, `edge.image` in `docs/compatibility.json`. CI reads the gateway image from it, and `scripts/supported-pairing.test.mjs` fails when the starter, the local-run instructions, the README, or any doc pins a different Edge image or names a rejected one. The pin stays on the interim development build `ferrumedge/ferrum-edge@sha256:fb0f05b0392a272ba36a493584bced171655ce8ebd36b2ae0818bb5c3c25ef2d` (`main-b96cfaa…`, 2026-08-27), because no published Edge release qualifies yet. Ferrum Edge v0.9.5 (`ferrumedge/ferrum-edge@sha256:eca46c84bca92d6ef467979f8846537f7ab56c0cdc137befff465526a10fe10f`) was evaluated and fails the Deployment Starter walkthrough and a critical journey ([CI run 35901872338](https://github.com/ferrum-edge/ferrum-foundry/actions/runs/35901872338)). The first supported pairing needs the next published Edge release; its requirements are recorded as a release step, and the release workflow refuses a tag until that release is recorded and CI runs it (#385).
- Ordinary navigation no longer downloads whole namespace collections. Opening the proxy list fetches one page of rows and names their upstreams from one catalog page (or, in a namespace larger than that page, one read per visible row); opening a proxy editor issues exactly one request, with plugin, consumer, and upstream reads deferred to the tab that needs them. The list's effective-plugin column stops at a budget and reports the count as unavailable at that size rather than a number derived from a partial scan, while the policy views that produce authorization conclusions still traverse completely or report unknown. Collection traversals now carry the query's abort signal, so a namespace switch abandons them instead of paying for pages nobody will read. Measured against a 50,000-record fixture, opening the proxy list went from 200 requests and 11.5 MB to 2–22 requests and under 75 KB. Server-side search still needs an upstream contract and is documented as such. See `docs/data-loading.md` (#382).
- Local gateway setup docs pin `ferrumedge/ferrum-edge:v0.9.5` instead of the stale `latest` tag and note that release images are chosen from upstream releases (#361).
- Local gateway setup docs now run the same image digest as the `Pinned Gateway Contract` CI job, the e2e suite, and the deployment starter, so local checks exercise the gateway CI does. Agent instructions no longer ship the Rust gateway's `.claude/rules` (which loaded Cargo test and CI policy into Foundry sessions), and the agent-dispatch skills drop leftover gateway vocabulary, fixed update cadences, and the duplicate Fable 5 skill (#395).

### Added

- A proxy's Plugins tab lists the proxy-scoped plugin configurations that name the proxy but do not run on it — disabled, or not in the proxy's `plugins` list — which no view showed before. The list comes from `GET /plugins/config?proxy_id=` (Ferrum Edge v0.9.7, ferrum-edge#5726), so it costs that proxy's configurations rather than a namespace traversal, and a response the gateway did not filter fails the read instead of being shown. The mock admin gateway implements the filter (#385, #439).
- The upstream form checks an active health check's `http_path` (must start with `/`) and `udp_probe_payload` (whole hex bytes) before submitting, matching the admission rules Ferrum Edge v0.9.7 added (ferrum-edge#5683, #5688); the mock admin gateway refuses both with Edge's messages (#385, #439).
- A versioned compatibility record (`docs/compatibility.md`, `docs/compatibility.json`). It names the Edge image CI qualifies and the Edge release the next Foundry release must pair with. The requirements for that release are ferrum-edge#5661 (atomic concurrent-edit protection, which no published Edge release includes yet), agreement with the starter walkthrough and critical journeys, and a full re-qualification. The record also lists the Edge releases evaluated and rejected, the tested envelope (modes, roles, authentication, deployment path, browser, container platforms, measured scale), what is best-effort, and what is not qualified. Release notes are drafted in `docs/release-notes/UNRELEASED.md`. The release workflow now requires `docs/release-notes/vX.Y.Z.md`, a matching `foundry.version`, and `supported-pairing.mjs release-ready` before building, and publishes those notes as the GitHub release body (#385).
- Role and mode capability parity against the pinned gateway. `scripts/capability-parity-contract.mjs` sends every gateway-backed capability surface a non-mutating probe as `viewer`, `operator`, and `admin`, on a writable gateway and on a second one started with `FERRUM_ADMIN_READ_ONLY`, and fails when the gateway's answer disagrees with the UI's capability model. It also requires every role to receive real collections for the launch surfaces, and a read withheld from a role to be an explicit `403` naming the role rather than a `404`/`503` that Foundry would present as a missing feature (#385).
- A critical-journey release gate: a real browser driving the production-built SPA and BFF, behind the documented identity-aware proxy, in front of the pinned Ferrum Edge gateway and a disposable backend, finishing with real data-plane requests. Six journeys cover the first route end to end, the authorization matrix through the actual proxy, namespace isolation, edit/delete verified against gateway state, transient versus unavailable reads, and a write whose outcome is genuinely unknown. Failures are arranged exactly — `e2e/fault-proxy.mjs` fails the next N requests matching a method and path, and journeys assert their faults were consumed — so nothing passes by retry; `retries: 0`, and `npm run e2e:gate-self-test` refuses every gateway write and requires the critical journey to fail, so the gate cannot go vacuous. Traces, screenshots, video, and stack logs are retained on failure, and image publication waits on the job. See `e2e/README.md` (#380).
- A maintained deployment starter (`deploy/starter/`) and a first-success walkthrough (`docs/getting-started.md`): one Compose stack for the documented production topology, and a `demo` profile that brings up a disposable gateway, backend, and stub identity provider so a new operator can go from nothing to an authenticated request through the real data plane. The group-to-role policy and the four identity headers are shared includes, so the demo exercises the production authorization path rather than a look-alike. `scripts/starter-preflight.mjs` reports configuration, gateway reachability, TLS trust, signing-key/audience compatibility, namespace grants, and the trust boundary, distinguishing an unknown from a pass; `scripts/starter-journey.mjs` executes the walkthrough and asserts anonymous denial, unmapped-user denial, forged-header stripping, role and namespace grants, and authenticated data-plane success. Both run in CI against the production image and the pinned gateway, and publication is gated on them (#384).
- Guided configuration for `key_auth`, `rate_limiting`, `cors`, and `prometheus_metrics`: labelled controls with the schema's own descriptions, enums, bounds, and patterns, inline accessible validation before submission, and explicitly unconfirmed notes for prerequisites only the deployment can satisfy. The advanced JSON editor remains one click away and stays the complete surface. Edits are lossless — unmodelled keys, key order, and the difference between an absent field, an explicit `null`, and an empty value all survive a JSON → guided → JSON round trip — and a configuration the field set cannot represent (a multi-rule rate-limit policy, Istio `StringMatch` CORS origins, an Istio-projected CORS policy) falls back to raw JSON with its reason rather than being rewritten. Field descriptors are transcribed from named `openapi.yaml` components with each component's SHA-256 pinned; `npm run check:plugin-schemas` re-fetches the spec on every pull request and fails on drift. See `docs/plugin-schemas.md` (#383).
- TLS → Validate exposes the full `TlsValidateRequest`: CRL PEM, `allow_expired`, and `cert_expiry_warning_days` with inline validation, and every TLS textarea, inline error, and destructive record button now has an accessible name (#362, #363).
- Vite's dev-server port and `/api` proxy target are configurable through `VITE_DEV_PORT`, `PORT`, and `VITE_BFF_URL`, so Foundry can run alongside another Vite app such as Nexus without editing `vite.config.ts` (#327).
- `VITE_DEV_HOST` selects Vite's listen address (`localhost` by default; `127.0.0.1` forces IPv4 loopback). Dev docs use `localhost` for the SPA origin and BFF cookie host so dual-stack `localhost` vs `127.0.0.1` 401s are not the default path (#344).
- A client-side capability model derived from the session role and the gateway's reported mode. Surfaces a session cannot write — a `viewer` on any gateway, any role on a `file`/`dp`/`mesh`/`node_agent` gateway or one reporting `admin_writes_enabled: false` — render read-only with the reason visible before anything is edited, instead of accepting a full form and failing with `403`. Each surface names the upstream write gate it mirrors, so managed TLS/ACME material is correctly refused in a read-only mode while staying off the config-database failover gate, and rotate/validate stay available. A read-only form still shows everything the editable one does: collapsible sections are forced open and Cancel stays usable. Server-side authorization is unchanged, and an unread health snapshot never downgrades a surface. `MOCK_GATEWAY_MODE` reproduces a read-only admin API against `scripts/mock-admin-gateway.mjs` (#359).

### Fixed

- A failed initial `GET /api/settings` no longer renders `DEFAULT_SETTINGS` as though they were the server's configuration. The form now keeps an explicit unobserved-read state: a terminal failure shows a persistent "Unable to load settings" card with an inline Retry, a `403` is presented as a permission denial rather than unavailable data, and no immutable/mutable conclusion, authentication mode, issuer, or timeouts are asserted until a settings response has actually loaded. Retry adopts the canonical response and restores the appropriate controls (#438).
- A proxy, upstream, or consumer save or delete that Ferrum Edge answers with the committed-but-not-live `503` (`X-Ferrum-Config-Cursor` or `applied: false`) is now handled as the committed write it is, not as a failure. There is no "API Error 503" popup — the live-apply banner already reports the lag — cached reads are refreshed, and the editor says the change was saved and is not yet proven live instead of "Failed to update". The editor reseeds its form and write-guard baseline from one fresh read, so pressing Save again is no longer refused as a concurrent edit listing the operator's own change; a committed delete leaves the page like any delete and retires the seeded detail and list caches. Targets and ACL edits that commit this way close like a success, and a credential write keeps the committed marker. Restore, the live-apply monitor, and the client share one predicate for the distinction. See `docs/concurrent-edits.md` (#430).
- Authorization and write-safety fixes. Switching an `mcp_gateway` configuration to transparent mode and back restores its aggregate state exactly — including an empty one that relied on the gateway's default policy — instead of merging in a sample deny-by-default policy with a `github.search_issues` allow rule (#412). After a `412`, the write guard refuses rather than sending an unconditional `PUT` when the re-read comes from the untagged cached-config fallback, which could revert the commit that caused the `412` (#413). The effective-policy views count a proxy-scoped plugin only when the proxy's `plugins` list names it, so an orphaned auth plugin no longer shows an anonymous route as protected (#414).
- Saves no longer drop or invent configuration. Kubernetes service discovery `address_type` is modelled, and every provider key the form does not model survives an upstream save (#415). Picking a plugin on the create page seeds its default config before the guided editor mounts, so `key_auth` keeps `key_location` (#416). Empty guided integer fields and a cleared ACME expiry-warning field are no longer coerced to `0`, and whitespace typed over a stored secret is flagged instead of replacing it (#417). An empty HTTP method restriction is refused inline instead of reaching the gateway as `allowed_methods: []`, and Enter in the proxy picker selects the first match instead of submitting the plugin form (#426).
- BFF: a proxied write whose body the gateway refused unread (or never reached) now closes the client connection, instead of stranding the next request on that keep-alive socket until the 305 s request timeout (#418). The SPA fallback serves `index.html` only for `GET`/`HEAD` page navigations, and answers `404` for missing `/assets/` chunks, other methods, and `/api` (#419). Runtime-selected admin origins can no longer reach private IPv4 ranges through NAT64, 6to4, or IPv4-compatible IPv6 spellings, which are now judged by the IPv4 address they embed, so a DNS64-synthesized public origin still works; local-use NAT64 and site-local ranges are blocked (#420).
- Cache and state consistency. Plugin membership plans refresh cached proxy details, and deleting or renaming a namespace retires every query scoped under the old name (#421). The audit log starts at its first page after a namespace switch, and TLS Inventory and Events no longer share one page offset (#422). Mesh views render a `403` as a denial and a `500` as an unknown state, not as "only served in mesh mode", and keep the last data on a failed poll (#423). The proxy, upstream, and consumer editors and consumer credential drafts stay mounted across tab switches, a refused target save keeps its draft and removing a row above an open target editor no longer moves it to another target, and the Edit Namespace dialog no longer overwrites a rename typed while details load (and stays editable if they fail to load) (#424).
- Metrics: the dashboard's requests per second ignores a stored sample from an earlier visit, the status page no longer flashes a stale warning on every refresh, and a latency percentile beyond the top histogram bucket renders as a lower bound (#425). The mock gateway's `/metrics` now matches Edge's Prometheus exposition (#429).
- Bounded loading. A consumer editor loads its matched-proxy policy only when that tab opens, analyzes only that consumer, and never traverses the consumer collection. A plugin editor traverses proxies only for a `proxy_group` plugin. The API spec and TLS traversals take the Query's abort signal, and ACME orders poll only while one can still change (#427).
- Accessibility: one shared `TagInput` labels its field and names each remove button, and collapsible sections expose `aria-expanded` (#428).
- A read the gateway refuses with `403` is presented as a denial for the session, not as missing data. On the TLS page a `viewer` — whom Ferrum Edge refuses every TLS read — previously saw "No TLS material found" and empty certificate, ACME, and event lists; each panel now says the read is not permitted for this session. `ReadStateNotice` does the same for every other read it guards, instead of a generic "unavailable" (#385).
- The concurrent-edit guard now covers consumers, plugin configurations, and deletes. A consumer Details or ACL save, and a plugin configuration save, is refused with the stale-write dialog if the resource changed since the editor opened, and is sent with `If-Match` from the read it was checked against. A consumer save's credentials come from that same read, so a rotation landing in the gap is re-read rather than replayed. Every write inside a plugin membership plan is now conditional on the read its `updated_at` preflight compared, which also catches a change that did not move `updated_at`. Deleting a proxy, upstream, consumer, or plugin configuration from its detail page is refused, with the same dialog and no "delete anyway", if another writer changed it since the page last showed it. `labels` are left out of the consumer and plugin comparisons: those saves never send them and Edge preserves an omitted map, so a provisioner stamping a label is not a conflict. Plugin configurations can now reach the conflict dialog, so its redaction also covers header-shaped secrets inside a plugin's `config` (`Authorization`, `Cookie`, bearer values). `scripts/mock-admin-gateway.mjs` implements the `ETag`/`If-Match` contract so all of this can be exercised locally. See `docs/concurrent-edits.md`.
- Guarded full-replacement saves of proxies, upstreams, and upstream targets are now atomic on a gateway that implements ferrum-edge#5661: the `PUT` carries `If-Match` with the `ETag` of the verification read the guard just compared, so a writer that commits between that read and the write is refused with `412` instead of overwritten. After a `412` the guard re-verifies; a change to a field the save would overwrite opens the stale-write dialog, and a change only to fields it leaves alone (a plugin association, upstream settings during a targets save) is re-sent against the fresh tag, at most three times. A read without a strong `ETag` — an older gateway, the cached-config fallback — keeps the previous verification-read behavior. `scripts/concurrent-edit-contract.mjs` now asserts the `412` on a gateway that tags reads instead of failing on it. See `docs/concurrent-edits.md`.
- Full-replacement saves from a detail editor no longer silently revert another session's accepted change. The editor captures the content it was seeded with, the API layer re-reads and compares it immediately before the `PUT`, and a mismatch refuses the write without sending anything — including a change made by a second Foundry deployment, the seeding scripts, or any direct admin-API client. The refused draft is preserved and shown against the gateway's current content with credential-shaped values redacted; there is no "save anyway" and nothing is ever resent automatically. On its own this narrows the race to one round trip rather than closing it; `scripts/concurrent-edit-contract.mjs` records the gateway's behavior against the pinned image on every pull request. See `docs/concurrent-edits.md` (#381).
- A proxy-scoped plugin created or retargeted through the UI is now verified to be attached to its proxy, and attached when the gateway did not do it. `openapi.yaml` states that a proxy-scoped plugin "applies only when the target proxy lists it in `plugins` — `proxy_id` alone never attaches it" and that the gateway appends the association in the same transaction; the pinned gateway image answers `201` without appending it. The visible consequence was attaching key authentication to a route, being told it worked, and the route continuing to serve anonymous traffic. The check is a read-back, so a gateway that performs the side effect is never written to twice, and a reconciliation that fails is reported (and the unattached plugin removed) rather than leaving something that looks like a configured policy.
- The client-side capability model observes `FERRUM_ADMIN_READ_ONLY` on `database`/`cp` gateways (`admin_writes_enabled: false` with health `status` other than `degraded`), denies configuration export on `node_agent`, and presents disabled fieldset descendants and denied `WriteAction` buttons with the same greyed appearance as controls that pass `disabled` directly (#373).
- Cluster backend capabilities on a control plane explain that probes belong to a data plane instead of showing a permanent read error and Re-probe All (#364).
- Overload protection shows disabled file-descriptor shedding and unconfigured request limits instead of a misleading `current / 0` ratio (#360).
- Keep proxy, consumer, upstream, and plugin editors mounted through failed background reads, preserving unsaved fields and group membership with a retry notice (#299).
- Distinguish unknown reads from empty or current data across policy relationships, SPIFFE trust, federation, remote clusters, waypoints, dashboard, audit, and API specs. Hide unavailable collection actions and add dashboard refresh controls and observation times (#298).
- The active namespace is resolved against the principal's grants during render, so the first request after a load or an identity-grant change no longer carries an ungranted namespace and is no longer refused `403 Namespace access denied` behind a modal error dialog (#296).
- A restore whose outcome Foundry could not observe — a response-phase BFF timeout, a `502 FERRUM_BFF_UPSTREAM_FAILURE`, a client timeout, or a dropped connection — is reported as an unknown outcome that clears the pinned backup and refreshes cached reads, instead of a generic failure toast that left the destructive confirmation armed for a one-click replay. An upload-phase timeout still proves the restore did not run and stays retryable (#295).

### Security

- Request bodies proxied to the gateway are bounded by an absolute upload deadline (`FERRUM_UPLOAD_TIMEOUT`) and a global in-flight upload cap (`FERRUM_MAX_ACTIVE_UPLOADS`) in addition to the idle write timeout, so a slowly progressing upload can no longer hold sockets, upstream requests, or upload permits indefinitely.
- The agent-dispatch skills no longer tell dispatched workers to run `npm ci`, builds, tests, typecheck, or lint locally. Those commands execute repository-controlled code from the branch under review on a host that holds provider and maintainer credentials. Workers now inspect source only and use remote CI on the exact pushed head as the build and test gate.

## [0.1.0] - 2026-09-03

First public release of Ferrum Foundry.

### Added

- Trusted-proxy authentication mode that turns a proxy-asserted actor, role, and namespace grants into the downstream Ferrum admin JWT (#149).
- Downstream-aware readiness at `GET /api/health/ready` plus a container `HEALTHCHECK` on `GET /api/health/live` (#149).
- Namespace registry management from the Settings page: create, rename, edit the description, and delete with a gateway-driven cascade confirmation (#115).
- Mesh trust lifecycle: create, edit, rotate, resolve revision conflicts, view publication status, and revoke, with canonical wire-shape validation (#152).
- ACME certificate get, import, and replace APIs and UI, with explicit import-versus-replace semantics and confirmation before deletion (#152).
- Per-instance restore and API-spec upload capacity limiting through `FERRUM_MAX_LARGE_UPLOADS` (#149).
- `FERRUM_BIND_ADDRESS` to select the interface the BFF listens on, defaulting to `0.0.0.0`.
- `FERRUM_SHUTDOWN_TIMEOUT` to bound how long `SIGTERM` and `SIGINT` wait for in-flight requests.
- Production deployment guide, security policy, and a complete environment-variable reference.

### Changed

- Proxy and upstream edits preserve every canonical field across full replacement, with explicit inherit and clear controls (#150).
- Consumer credential builders match the canonical Key, Basic, JWT, and HMAC schemas and keep secret bytes exact (#150).
- List, search, and relationship reads use one active query over complete collections instead of double queries and fixed caps (#151).
- Restore's API-spec deletion override became a typed, namespace-pinned, phrase-gated second confirmation with exactly one retry (#151).
- Gateway response metadata is retained so cached reads are flagged and committed-but-not-live writes are distinguished from pre-commit `503`s (#151).
- Admin JWT signing is centralized so the BFF and the demo seeder share one role, audience, and namespace claim contract (#155).
- The container base and CI runtime move to Node.js 24 LTS; Node.js 22 remains the minimum supported local version.
- Dependencies refreshed across frontend, server, and tooling, including adoption of ESLint 10.
- The BFF trusts forwarded client addresses from exactly the directly connected identity proxy through an explicit predicate, after Fastify 5.12.1 stopped honoring the numeric hop-count form.
- Trusted-proxy CSRF tokens are stateless, so replicas no longer depend on shared server-side grant state.
- Repository agent skill setup mirrored from Ferrum Edge for local review workflows (#154).

### Fixed

- Deep links and refreshes on nested routes such as `/proxies/<id>` no longer break authentication, and unknown routes render a styled not-found page instead of bare text.
- Proxy-group membership writes use complete pagination, preflight validation, serialized version checks, and compensating rollback with precise manual recovery targets (#150).
- Consumer and proxy relationships resolve from enabled global, direct, and associated group plugins with canonical ACL precedence (#150).
- Restore rollback outcomes are surfaced instead of being reported as plain success (#151).
- Apply-status monitoring polls without replaying the original mutation, and a newer mutation cancels a superseded monitor (#151).
- Renaming or deleting a namespace no longer pops a spurious `404` over the success toast (#115).
- Stale correlation-ID and rate-limit plugin defaults corrected against a real gateway (#155).
- The README no longer claims virtual scrolling that the tables do not use (#151).

### Security

- Production startup fails closed unless trusted-proxy authentication is configured; the static token flow is development-only behind an explicit unsafe override (#149).
- Browser bearer authentication replaced with an HttpOnly, SameSite server-managed session plus CSRF protection, so no reusable administrator credential reaches browser storage (#149).
- Trusted-proxy identity assertions must carry the `X-Ferrum-Auth-Secret` proof header, compared in constant time before any body parsing (#149).
- Admin JWTs are minted per principal with complete role, namespace, and audience claims and are cached by every signing input (#149).
- Encoded and dot-segment proxy-route boundary bypasses are rejected over a real HTTP socket (#149).
- CA bundles must resolve inside an approved root, and contained Kubernetes-style projections reload safely after rotation (#149).
- Gateway DNS results are checked against a private and special-purpose network policy, with `FERRUM_ADMIN_ALLOWED_CIDRS` as the explicit opt-in (#149).
- Runtime settings are immutable by default and accept only allowlisted, validated fields when enabled (#149).
- Strict browser security headers, a self-only content security policy, and suppressed production source maps (#149).
- Private JWK material is rejected in trust forms, and trust and ACME key buffers are never written to browser storage and are cleared on close (#152).
- Publication is gated on zero-warning lint, tests, coverage floors, a production dependency audit, a pinned real-gateway contract, exact-image smoke tests, vulnerability scanning, SBOM generation, and provenance (#155).
- Deny-by-default Docker build context, digest-pinned multi-architecture bases, and full commit SHA pins for every third-party GitHub Action (#155).
- Release channels are monotonic: tags are validated and ancestry-checked before registry access, prereleases never advance stable tags, and promotion runs through a fail-closed FIFO queue (#155).
- Scheduled live branch deletion replaced with dry-run planning plus a separately approved, exact-SHA-revalidated deletion path (#155).

[Unreleased]: https://github.com/ferrum-edge/ferrum-foundry/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v1.2.0...v1.4.0
[1.2.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.5.6...v1.0.0
[0.5.6]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.5.5...v0.5.6
[0.5.5]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.5.4...v0.5.5
[0.5.4]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.5.3...v0.5.4
[0.5.3]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/ferrum-edge/ferrum-foundry/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/ferrum-edge/ferrum-foundry/releases/tag/v0.1.0
