# Supported Foundry–Edge pairing

Foundry is qualified against **one** Ferrum Edge image at a time. Passing CI
with that image says nothing about any other Edge build, older or newer.
[`compatibility.json`](compatibility.json) is the machine-readable current
pairing record, and CI reads the gateway image from it.

**Record version 2, status: released; qualification: qualified.** Foundry
v1.7.0 is published and pairs with published Ferrum Edge v1.7.0; it vendors
canonical `contracts-edge-1.7.0`. Earlier 1.x finalized records are kept under
`docs/release-notes/` (for example,
[`release-notes/v1.6.0.compatibility.json`](release-notes/v1.6.0.compatibility.json));
pre-1.0 pairings and their final publication records are archived at commit
[`211192e6`](https://github.com/ferrum-edge/ferrum-foundry/tree/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes);
see [History](#history).

## The released pairing

| | Foundry | Ferrum Edge |
| --- | --- | --- |
| Version | [Foundry v1.7.0](https://github.com/ferrum-edge/ferrum-foundry/releases/tag/v1.7.0); previous release [v1.6.0](https://github.com/ferrum-edge/ferrum-foundry/releases/tag/v1.6.0) | [Ferrum Edge v1.7.0](https://github.com/ferrum-edge/ferrum-edge/releases/tag/v1.7.0) |
| Source commit | `0f57d2e9a2f927803e4ee0bcd5598982f55fa8f1`, `v1.7.0` tag target | `4b510626b22ca87b3625f7d3db5a550a617899a8`, immutable `v1.7.0` tag target |
| Image | `ferrumedge/ferrum-foundry@sha256:331cf91b705cbb074ecb06a919648afa69eae714abc57286afa641e17461ba04` (`ferrumedge/ferrum-foundry:v1.7.0`, `ghcr.io/ferrum-edge/ferrum-foundry:v1.7.0`) | `ferrumedge/ferrum-edge@sha256:e64576587891c0a674c8c998f2ad932443ecb86c7e76eb40bafa4fdc15c2da69` |
| Platforms | `linux/amd64` `sha256:a73762c918126703868bc2773f10a72b7bb1d38f126a8a8e29da1c715dc16c7d`; `linux/arm64` `sha256:d0704676a5a49394ccc2e403d2253b6677c017f5c4a81813701e660308b0bcd6` | `linux/amd64` `sha256:93490dc5a06f831769da62b4ac57639ceb882df1732046e5c829db924fc8a974`; `linux/arm64` `sha256:123fd4f7b9a083d2a450025d77f85dca28fb33fbb03f2a53968b17ececc6e68e` |
| Qualification | [Release run 53045654328](https://github.com/ferrum-edge/ferrum-foundry/actions/runs/53045654328) (attempt 1, `Pre-publication Gates` on tag commit `0f57d2e9a2f927803e4ee0bcd5598982f55fa8f1`); also [main push CI run 53044464029](https://github.com/ferrum-edge/ferrum-foundry/actions/runs/53044464029) (attempt 1, same commit) | [Edge release run 52942040459](https://github.com/ferrum-edge/ferrum-edge/actions/runs/52942040459) (attempt 2); distribution evidence only |
| Publication | Release run 53045654328; GitHub release 505884696, published 2026-12-31 22:13:23 UTC | GitHub release 505352563, published 2026-12-31 12:46:14 UTC |

Ferrum Edge v1.7.0 is a 1.x minor release, and Foundry moves to it from v1.6.0.
`openapi.yaml` keeps 121 operations across 75 paths. The changes Foundry
reviewed are in [Admin API changes in v1.7.0](#admin-api-changes-in-v170), and
the full list is in Edge's
[upgrade guide](https://github.com/ferrum-edge/ferrum-edge/blob/v1.7.0/docs/upgrade_guide.md#upgrading-to-170).
It retains everything Foundry adopted from v1.0.1, v1.1.0, v1.2.0, v1.4.0,
v1.5.0 and v1.6.0.

## The CI pin

Every gateway-backed gate reads `edge.image`, the published v1.7.0 default
multi-architecture index above. Edge release `505352563` was
published at 2026-12-31 12:46:14 UTC from tag commit `4b510626b22ca87b3625f7d3db5a550a617899a8`.
Release run `52942040459` completed all 20 jobs successfully in attempt 2,
including all platform builds, default and eBPF manifests, signing,
attestation, GitHub release creation, anonymous image pull smoke, and release
gates. In attempt 1 the `linux/amd64` image build failed, and the manifest,
signing and GitHub release jobs did not run. Docker Hub tags `1.7.0` and `v1.7.0`
(and GHCR `v1.7.0`) resolve to the recorded index digest and two platform
manifests. `edge.release.binary_sha256` records the seven published binary
hashes; each equals its GitHub API asset digest.

The image layers were not downloaded for this move, so
`distribution.default_image_binaries_match_release_assets` is `null`: no byte
comparison of the image's `ferrum-edge` and `ferrum-cni` binaries with the
release assets is claimed. Edge's release workflow builds the default image
from the same build artifacts it publishes as assets (`Dockerfile.release`
copies them), and the hosted gates run the image itself. No binary or image
ran locally for this preparation.

Anonymous GHCR pull of the v1.7.0 default image is verified by Edge release
run `52942040459` (`Anonymous image pull smoke`). Published
Edge configs have no revision label. Source identity rests on the immutable
release tag and the release run's attestation gate; no local cryptographic
verification is claimed. The `v1.7.0-ebpf` and `1.7.0-ebpf-tools` variants are
published but outside the v1.7.0 qualification target.

The raw canonical OpenAPI at the immutable Edge source has SHA-256
`866ca3b1bc55f23c66fda380393d06333cf0f3826022944eea4aeb750a712aa4`, with
`info.version: 1.7.0`.

## Qualification evidence

1. **Canonical contracts re-vendored (`contracts-edge-1.7.0`).**
   Tag
   [contracts-edge-1.7.0](https://github.com/ferrum-edge/ferrum-contracts/tree/bdc4689f733ce70b4fcd4c60344712774216f67e)
   (`bdc4689f733ce70b4fcd4c60344712774216f67e`, 39 scoped files) is vendored byte-exact in
   `contracts/ferrum-contracts/PIN`. Relative to `contracts-edge-1.6.0` only the
   `plugin-catalog`, `plugin-config-sensitivity` and `provisioned-by`
   vocabularies change, and only in their release texts and Edge provenance.
   The 82 plugins with their phases, priorities (`PLUGIN_PRIORITY`), stream
   protocols (`src/lib/pluginProtocols.ts`), sensitivity rules, invalid
   expectations and the `service-manifest` v1 schema and fixtures are unchanged.
   The five admin and egress schemas that `contracts-edge-1.7.0` repins are not
   in Foundry's scope.

   The vocabularies bind Edge v1.7.0 and its OpenAPI SHA-256.
   `scripts/ferrum-contracts.test.mjs` maps `contracts-edge-1.7.0` to
   `["v1.7.0"]` and binds the vocabularies directly to
   `docs/compatibility.json`.
2. **Guided schema and subset traffic-policy static review complete.** At
   `4b510626b22ca87b3625f7d3db5a550a617899a8`, `KeyAuthConfig`,
   `RateLimitingConfig`, `RateLimitingRuleConfig`, `CorsConfig`,
   `PrometheusMetricsConfig` and `SubsetTrafficPolicy` are byte-identical to
   v1.6.0. `PLUGIN_SCHEMA_SPEC.ref` (`info.version: 1.7.0`) and
   `SUBSET_TRAFFIC_POLICY_SOURCE` move to that commit.
   [Plugin schemas](plugin-schemas.md#review-history) records the review.
3. **Sensitivity and Edge source parity re-read.** Edge v1.7.0 changes no file
   in `src/admin` and not `src/plugins/builtin_parity.rs`, so these tables move
   only their provenance commits: `PLUGIN_SENSITIVITY` (82 plugins), the
   namespace allowlist (`EDGE_NAMESPACE_SCOPED_KINDS`, digest
   `54c76ecf58faa1bf0206d6c1e411e9b28094701e7afffceb5e34d952bb2c9a2b`), `METRICS_MODES`
   / `NO_PROXY_STATE_MODES` and `PLUGIN_DEFAULT_PRIORITY`.
   `docs/admin-api-coverage.md` classifies the same 121 operations across 75
   paths at the new spec SHA-256.
4. **Hosted pairing qualification.** Every job in `QUALIFICATION_JOBS`
   runs as **Pre-publication Gates** (`.github/workflows/ci.yml`) inside
   `.github/workflows/release.yml` directly on the tagged commit before any
   image or GitHub release is published:
   Qualification Source, Quality Gate (Node 22 and Node 24), Pinned Gateway
   Contract (including writable and read-only capability parity), Deployment
   Starter, Starter Production Profile, Critical Journeys (Chromium, Firefox,
   and WebKit), Gateway Modes (`file`, `cp-dp`, `mesh`, `postgres`, `mysql`,
   and `mongodb`), and both Container Gates (`linux/amd64` and `linux/arm64`).
   Foundry v1.6.0's evidence against Edge v1.6.0 cannot qualify this pin. For
   v1.7.0, every one of these jobs passed in `Release` run
   `53045654328` (attempt 1) on tag
   commit `0f57d2e9a2f927803e4ee0bcd5598982f55fa8f1`, and on `main` push CI run
   `53044464029` (attempt 1) at the same commit.
5. **Foundry publication.** After `Pre-publication Gates` passed, `Release`
   run `53045654328` published the image index above to Docker Hub and GHCR and
   created GitHub release `505884696`. The post-release update on `main`
   recorded the published `foundry` artifacts, flipped `status` to
   `"released"`, and recorded that `Release` run in `qualification`.

The database profiles, Node floors and `viewer` / `operator` / `admin` tiers are
unchanged. The tested browsers are the ones that `@playwright/test` 1.66.1
bundles. Like v0.5.2 through v1.6.0, this release includes the initial
untagged-write refusal of the adopted guarded-write policy #542 (see
[below](#guarded-write-initial-validator-policy-542)).

## The Edge release to pair with

A Foundry release pairs with one **published** Ferrum Edge release, which
qualifies only if:

1. **It includes ferrum-edge#5661**: a strong `ETag` on resource reads and
   `If-Match` on `PUT`/`DELETE` of proxies, upstreams, consumers, and plugin
   configurations. See
   [Conditional writes on the paired release](#conditional-writes-on-the-paired-release).
2. **Its proxy-association and namespace-identity behavior matches what
   Foundry's walkthrough and critical journeys assert:**
   - Edge attaches the proxy association itself when a proxy-scoped plugin
     configuration is written (ferrum-edge#4611).
     `scripts/starter-journey.mjs` checks that the configuration protects the
     route as soon as it is created, and that attaching it again by hand
     changes nothing.
   - Edge keys proxies, upstreams, plugin configurations, and API specs on
     `(namespace, id)` (ferrum-edge `5db1d77a8`).
     `e2e/journeys/namespace-isolation.spec.ts` checks that two namespaces
     holding the same id stay isolated for reads, writes, deletes, and the UI.

   A release that changes either must pass the gates without weakening what
   they check.
3. **The full qualification is re-run against it.** The pull request that sets
   `edge.release` and moves `edge.image` to that release must pass every job
   before any Foundry release is published: Quality Gate, Pinned Gateway
   Contract (including capability parity, writable and read-only), Deployment
   Starter, Starter Production Profile, Critical Journeys (Chromium, Firefox
   and WebKit), Gateway Modes (file, CP + DP, mesh, PostgreSQL, MySQL and
   MongoDB), and Container Gate.
   `QUALIFICATION_JOBS` in `scripts/hosted-qualification.mjs` is that list;
   `.github/workflows/release.yml` calls `.github/workflows/ci.yml` as
   **Pre-publication Gates** directly on the tagged commit, runs **Verify
   Pre-publication Gates** (`node scripts/hosted-qualification.mjs verify-current-run`)
   to confirm every required job plus `Qualification Source` completed with
   `conclusion: "success"` (never `skipped`), and blocks release image builds
   and publication until every job succeeds. No separate
   qualification-recording pull request is needed before tagging.

`node scripts/supported-pairing.mjs release-ready` validates the record before
building. The release workflow refuses a tag while `edge.release` still holds
`RELEASE-STEP` placeholders or `edge.image` is not that release.
It also refuses a record that is no longer the unreleased `candidate`: tag the
merged release commit whose `foundry.source_commit`, `image`, and
`ci_evidence` are still null and whose `qualification.status` is `pending` (with
all four hosted evidence fields null, so a tag cannot carry stale qualification
metadata from an earlier pairing). The tag's `Release` workflow run
(`Pre-publication Gates`) is the hosted qualification evidence.
The post-release update on `main` fills `foundry.source_commit`, `foundry.image`,
and `foundry.ci_evidence`, sets `status: "released"`, and records that
qualifying run in `qualification`, so no later commit can publish the same
version again (see `docs/release-security.md`, "Release version tags are never
reassigned").

Plugin-config `PUT`/`DELETE` also send Edge's `expected_proxy_ids` association
precondition
([ferrum-edge-git-forge-ops#569](https://github.com/ferrum-edge/ferrum-edge-git-forge-ops/issues/569),
[ferrum-edge#6744](https://github.com/ferrum-edge/ferrum-edge/pull/6744)). It is
a requirement of this pairing (`edge_dependencies` records ferrum-edge#6744):
Edge refuses a plugin-config update or delete without it with `400`, and refuses
one with `412`, atomically with the write, when it would detach a proxy outside
the expected set, closing the race between Foundry's membership listing and the
write; see
[plugin membership](plugin-membership.md#scope-changes-and-proxy-scoped-plugins).

### Admin API changes in v1.7.0

Edge v1.7.0 changes no Admin API path, operation or answer relative to v1.6.0. It
has no new setting and no database migration, and it refuses no configuration that
v1.6.0 accepted. It changes only AI plugins. Foundry has no guided form for these
plugins: they are edited as JSON. The changes that matter for Foundry's users are:

- **A new path in `ai_semantic_firewall`.** `extraction.response_json_paths` accepts
  `$.candidates[*].groundingMetadata`, the sources of a Gemini answer, and the
  default list has it. Foundry's template sets no `extraction`, so a configuration
  made from it reads these sources and sends them to its embedding provider. A
  configuration with its own list does not read them until you add the path. Edge
  v1.6.0 refuses the path: remove it before you go back.
- **AI plugins read more text.** `ai_response_guard`, `ai_semantic_firewall`,
  `ai_prompt_shield` and `ai_request_guard` read the sources that an answer cites,
  and the input and results of tools that Google runs. Your rules can match this
  text, and `max_prompt_characters` and `max_completion_length` count a part of it.
- **`ai_tool_governor` governs custom tool calls of the OpenAI Responses API.**
  Foundry's template denies a tool without a key, so such a call is refused until
  the tool has a key under its name in `tools`.
- **A security fix.** With `ai_semantic_firewall` (request inspection) or
  `ai_semantic_cache`, one AI request can use up the memory of a gateway with Edge
  v1.6.0 or earlier
  ([GHSA-7qw3-mh9h-85g8](https://github.com/ferrum-edge/ferrum-edge/security/advisories/GHSA-7qw3-mh9h-85g8)).
- **Description text only.** `max_prompt_characters` of `ai_request_guard`.

Edge v1.7.0's ConfigSync build identity is `1.7.0+configsync.r12`: control
planes and data planes run the same release.

### Admin API changes in v1.6.0

Edge v1.6.0 changes no Admin API path or operation relative to v1.5.0. It has no
new setting and no database migration. It changes one plugin default and refuses
some configurations that v1.5.0 accepted. The changes on surfaces Foundry tracks
are:

- **A busy namespace answers `503` with `Retry-After: 1`.** This happens when
  another writer holds the namespace for the whole wait of 120 seconds. Edge v1.5.0
  answered as for an unavailable database. Nothing is stored. Foundry shows
  "Change was not committed" and does not send the change again. Foundry's own
  limit for an answer to a save is 60 seconds by default (`FERRUM_READ_TIMEOUT`),
  so it usually reports a timeout first.
- **A restore of a busy namespace has no `failure_class`.** Edge v1.5.0 answered
  `failure_class: "connectivity"`, and Foundry reported a connectivity failure.
  The restore card now says "Restore could not complete; review the recovery
  details" and shows Edge's message, which asks to retry later. Nothing is
  deleted. Foundry also waits 120 seconds by default for the answer to a restore,
  so it can report a timeout with an unknown outcome instead. An unavailable
  database still gets the `connectivity` class.
- **FIPS rules at the write.** A gateway in FIPS enforce mode answers `400` when an
  enabled plugin configuration breaks its FIPS rules, also in a restore. Before,
  Edge stored it, and the next load refused it. The rules now include the option
  that allows plaintext endpoints in eight more plugins, such as `opa` and
  `otel_tracing`. Foundry shows Edge's error, and no plugin template sets such an
  option.
- **`backend_scheme` of a proxy with a `listen_port`.** An HTTP proxy that also has
  a `listen_path` gets the default `https`. Edge v1.5.0 refused it without a
  scheme. The proxy form always sends the scheme.
- **Subset names.** The schema allows up to 255 characters instead of 128. Edge
  already accepted 255 bytes, and Foundry has no limit of its own.
- **Group configurations that no proxy lists.** A proxy save no longer deletes
  them. Edge deletes a `proxy_group` configuration only when a write removes its
  last member, so a new group stays while its members are being attached.
- **Plugin settings without a guided form.** `ai_semantic_firewall` has a larger
  default for `streaming.max_window_bytes`: 65536 instead of 4096 for the windows
  `sentence`, `paragraph` and `tokens`. The plugin template does not set the
  field. `mesh_authz` refuses patterns that Edge cannot apply, and `a2a_gateway`
  accepts the method `SetTaskPushNotificationConfig` in `policy.methods`. These
  plugins are edited as JSON.
- **Refused optional plugins.** When Edge leaves out a stored optional plugin
  configuration that it cannot load, it now always sets `config_rejected` in the
  health snapshot, which the Status page shows. Several such configurations can be
  repaired or deleted one at a time.
- **Description text only.** The `admin_mutation` events of the audit log, which
  Foundry lists like every other event, and the circuit breaker `target`.

Edge v1.6.0's ConfigSync build identity is `1.6.0+configsync.r12`: control
planes and data planes run the same release.

### Admin API changes in v1.5.0

Edge v1.5.0 changes no Admin API path or operation relative to v1.4.0. It has no
new setting and changes no default. The changes on surfaces Foundry tracks are:

- **A blocked restore names the stored resource.** An unconditional
  `POST /restore` that stops because a stored resource cannot be decoded answers
  `500` with `failure_class: "data_integrity"`, as before. The answer has a new
  field, `restore_error_details`, with the `resource_type` and, when it is known,
  the `resource_id`. Foundry reads the known fields of this answer and ignores
  the new one. The restore card shows `restore_errors`, which names the same
  resource. Nothing is deleted.
- **A stored gateway trust bundle that cannot be decoded (SQL).** The same restore
  now gets that `500`. Edge v1.4.0 answered `503` with
  `failure_class: "connectivity"`, and Foundry reported a connectivity failure.
  It now reports a data-integrity failure. Restoring again does not help until
  the stored bundle is repaired. A conditional restore still gets a `503`, but
  Foundry does not send `If-Match` on `POST /restore`.
- **Resource ids in `restore_errors` (MongoDB).** The text of that `500` names a
  resource by its id. Before, it was the document `_id`, which includes the
  namespace.
- **A database migration.** The first v1.5.0 gateway that starts on a database
  adds one index to `config_changes` (SQL migration `V002`, MongoDB index plan
  version 2). Edge v1.4.0 refuses to start on the migrated database. Edge owns
  the database, so Foundry needs no change.
- **List revisions.** Edge finds the `pagination.revision` of a list faster. The
  value and its rules are unchanged, and Foundry does not send `if_revision`.

Edge v1.5.0's ConfigSync build identity is `1.5.0+configsync.r12`: control
planes and data planes run the same release.

### Admin API changes in v1.4.0

Edge v1.4.0 changes no Admin API path or operation relative to v1.2.0. This
section covers v1.2.1, v1.3.0 and v1.4.0, because Foundry was not paired with
the first two. Edge v1.2.1 changes neither `openapi.yaml` components nor
`src/admin`. The changes on surfaces Foundry tracks are:

- **Two new plugin settings (v1.3.0).** `jwks_auth` accepts
  `cache_verified_tokens` (default `true`), and `ai_semantic_cache` accepts
  `redis_local_copy_max_bytes` (0 to 1073741824, default `0`). Neither plugin has
  a guided form, so both are edited as JSON. The plugin templates leave them out,
  which keeps Edge's defaults. Edge before v1.3.0 refuses both keys.
- **A control plane broadcasts an admin write soon after the commit (v1.3.0).**
  Before, data planes got it at the next `FERRUM_DB_POLL_INTERVAL` tick. Foundry
  sends each save as its own request and never sends `apply=async`, so a proxy
  that is saved before its authentication plugin serves traffic without the
  plugin until the plugin is saved and broadcast too. The response still does
  not wait for the data planes.
- **Restore checks implied plugin attachments (v1.4.0).** `POST /restore` answers
  `400` for a plugin configuration with `scope: proxy` whose `proxy_id` names a
  proxy that does not support the plugin, and names it in `validation_errors`.
  Nothing is deleted. Foundry's error message lists the first 10 of these errors.
- **MySQL refuses values that are too long (v1.4.0).** On a server without strict
  mode such a write used to succeed with a cut value. It now fails and stores
  nothing. Foundry shows Edge's error.
- **Description text only.** The `409` of `POST /batch`, which Foundry does not
  send, the `apply` parameter, and `allowed_ws_origins`.
- **Error classes (v1.3.0, v1.4.0).** Some backend failures get another existing
  class, such as `connection_pool_error` instead of `connection_closed`. Foundry
  does not interpret the classes.

Edge v1.4.0's ConfigSync build identity is `1.4.0+configsync.r12`: control
planes and data planes run the same release.

### Admin API changes in v1.2.0

Edge v1.2.0 changes no Admin API path or operation relative to v1.1.0. The
changes on surfaces Foundry tracks are:

- **Backend paths are path prefixes.** A proxy `backend_path` or an upstream
  target `path` that contains `?`, `#` or whitespace is refused with `400`
  (ferrum-edge#7894). The proxy and target forms check it before sending
  (`src/lib/backendPath.ts`). A stored value keeps loading, but a save that
  changes another field of the same proxy or upstream is refused until the path
  is fixed, and so is a restore of a backup that holds one.
- **Native alert channels.** `proxy_alerts` accepts `pagerduty` and `opsgenie`
  channels (ferrum-edge#7613). Edge withholds their credentials from
  non-admin reads, and Foundry follows the same rules (item 3 above). The
  channels are edited as JSON, like the rest of `proxy_alerts`.
- **Restore on MongoDB without a replica set.** `POST /restore` answers `409`
  with `confirmation_required: "confirm_non_atomic=true"` unless the request
  carries that confirmation (ferrum-edge#7980). Foundry does not send it: it
  shows Edge's explanation, and nothing is deleted. A replica set, the MongoDB
  topology Foundry is qualified on, restores as before.
- **`failure_class` on more answers.** The `503` for an unavailable
  configuration database carries `failure_class: "connectivity"`
  (ferrum-edge#7912). Foundry's restore flow already reads the field.
- **Data-plane configuration age.** `dp_config` in `GET /health` adds
  `cp_source_stale_seconds` and the reason `cp_source_unavailable`
  (ferrum-edge#7904). The Status page shows both, and warns while the control
  plane cannot read its source.
- **Mesh gateways list their namespace.** `GET /namespaces` on a `mesh` gateway
  returns the namespace it serves (ferrum-edge#7936). The header selector uses
  the list; its fallback for an empty list stays for older gateways.
- **Shared Redis key prefixes.** An operator bounded to a namespace may
  introduce a `redis_key_prefix` only when it is that namespace or starts with it
  and `:`; the rule does not apply to an admin
  (ferrum-edge#7976). Foundry shows Edge's refusal.
- **`config` is required in the schema for ten more plugins**
  (ferrum-edge#7953). Foundry always sends `config`.
- **Schema additions Foundry does not model.** `jwks_auth` token-type options
  (ferrum-edge#8033) and four passive health check fields (ferrum-edge#7609)
  are kept when a stored configuration that has them is saved.

Edge v1.2.0's ConfigSync build identity is `1.2.0+configsync.r12`: control
planes and data planes run the same release.

### Admin API changes in v1.1.0

Edge v1.1.0 changes no Admin API path or operation and no `src/admin` source
relative to v1.0.1. Its `openapi.yaml` changes, none of which needs a Foundry
change, are:

- **Description text only.** `Proxy.backend_path` documents joining with
  exactly one slash (ferrum-edge#7567); `ConsumerCredentialsInput` and
  `KeyAuthCredential` say key uniqueness is per namespace and document custom
  credential types (returned only by admin-role reads such as `GET /backup` and
  `GET /consumers/{id}/verification`); `AiRateLimiterConfig` documents the
  non-retryable `400` for a request larger than the whole budget; and
  `AiFederationConfig` `providers[].base_url` documents the complete request
  URL. Foundry transcribes none of these descriptions.
- **Version strings.** `info.version` and example `ferrum_version` / data-plane
  `version` values move from `1.0.1` to `1.1.0`.

Runtime changes outside the Admin API (repeated query credential refusal,
`oidc_relying_party` repeated callback parameter refusal, the `ai_rate_limiter`
oversized-request `400`, ConfigSync build identity `1.1.0+configsync.r10`, and
the data-plane failover fix, ferrum-edge#7571) do not change what Foundry reads
or writes.

### Admin API changes in v1.0.1

Edge v1.0.1 (published 2026-12-04 UTC) was the paired GA Edge release for
Foundry v1.0.0; v1.1.0, v1.2.0, v1.4.0, v1.5.0, v1.6.0 and v1.7.0 retain all of
it. On top of the v0.9.21 baseline (non-admin TLS-material, destination-path, and
trigger-operand redaction, exact `[REDACTED]` reservation, consumer credential
`If-Match` preconditions, external-identity trigger predicates, cleartext egress
enforcement, and database mTLS DNS admission fence reporting), the changes on
surfaces Foundry tracks are:

- **Health `HEAD` probes.** `openapi.yaml` adds `HEAD /live`, `HEAD /health`,
  and `HEAD /status` (121 operations across 75 paths), classified in
  [Admin API coverage](admin-api-coverage.md).
- **Exact-path namespace route guards.** `namespace_scoped_resource_kind`
  narrows `config` to exact `["config", "export"]` and `gateway-trust` to exact
  `["gateway-trust", "status"]`; `server/proxy-path.ts` matches both guards.
- **Conditional managed TLS writes.** Managed TLS `GET` item reads now issue a
  strong `ETag`, and `PUT` / `DELETE` enforce `If-Match` atomically under the
  TLS store lock. `replaceManagedRecord` (`src/api/tls.ts`) fails closed without
  a strong `ETag`, sends `If-Match`, and surfaces `412` as
  `ManagedRecordChangedError`.
- **List search, bulk ID resolution, effective-proxy filtering, and collection
  revisions.** Edge v1.0.1 adds `q=`, `ids=`, `applies_to_proxy=`, and
  `pagination.revision` / `if_revision` on list endpoints (see
  [Post-1.0.0 Admin API adoption](#post-100-admin-api-adoption)).

## Evaluated and rejected

No Edge image is currently rejected (`edge.rejected_images` is empty). A
rejected digest may appear only in history files (`CHANGELOG.md`, this page,
`compatibility.json`, published release notes);
`scripts/supported-pairing.test.mjs` fails if any other file names it.

## History

Pre-1.0 pairings (Foundry `v0.2.0` through `v0.5.6`, pairing with Ferrum Edge
`v0.9.7` through `v0.9.20`) and their release notes and final immutable
publication records (`v0.4.0.compatibility.json` through
`v0.5.6.compatibility.json`) are archived at commit
[`211192e6`](https://github.com/ferrum-edge/ferrum-foundry/tree/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes)
(for example, the final
[v0.5.6 compatibility record](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.6.compatibility.json)).

The finalized 1.x records (published artifacts, `status: "released"`, and each
tag's qualifying `Release` run) are kept at version-specific paths that do not
change when `compatibility.json` moves to the next candidate:

- Foundry v1.7.0 / Ferrum Edge v1.7.0:
  [`release-notes/v1.7.0.compatibility.json`](release-notes/v1.7.0.compatibility.json)
- Foundry v1.6.0 / Ferrum Edge v1.6.0:
  [`release-notes/v1.6.0.compatibility.json`](release-notes/v1.6.0.compatibility.json)
- Foundry v1.5.0 / Ferrum Edge v1.5.0:
  [`release-notes/v1.5.0.compatibility.json`](release-notes/v1.5.0.compatibility.json)
- Foundry v1.4.0 / Ferrum Edge v1.4.0:
  [`release-notes/v1.4.0.compatibility.json`](release-notes/v1.4.0.compatibility.json)
- Foundry v1.2.0 / Ferrum Edge v1.2.0:
  [`release-notes/v1.2.0.compatibility.json`](release-notes/v1.2.0.compatibility.json)
- Foundry v1.1.0 / Ferrum Edge v1.1.0:
  [`release-notes/v1.1.0.compatibility.json`](release-notes/v1.1.0.compatibility.json)
- Foundry v1.0.0 / Ferrum Edge v1.0.1:
  [`release-notes/v1.0.0.compatibility.json`](release-notes/v1.0.0.compatibility.json)

## Tested support

The gates run on every pull request and again before publication against
`edge.image`. The machine-readable `tested` dimensions describe the qualified
envelope; they do not qualify other Edge images or gateway modes.

| Dimension | Qualification target | Evidence gate |
| --- | --- | --- |
| Gateway mode | `database` on SQLite, admin writes enabled, admin JWT with audience and `FERRUM_ADMIN_REQUIRE_NAMESPACE_CLAIM=true` | Pinned Gateway Contract, Deployment Starter, Critical Journeys, Container Gate |
| Read-only admin API | `database` started with `FERRUM_ADMIN_READ_ONLY=true` | Pinned Gateway Contract (capability parity, read-only half) |
| Database backends | `database` on PostgreSQL, on MySQL and on MongoDB (a one-member replica set), from the digest-pinned images in `scripts/gateway-modes/up.sh`, each from an empty database | Gateway Modes (postgres), (mysql), (mongodb): seed twice and verify the canonical backup, writable capability parity, every page read through the BFF |
| Control plane | `cp` on SQLite, distributing to a data plane over plaintext gRPC | Gateway Modes (cp-dp): a proxy created through Foundry on the CP is served by the DP's admin API and routed by its data plane within a bounded wait, each side reports the other connected, writable capability parity on the CP, every page read through the BFF, the metrics placeholders |
| Read-only gateway modes | `file` (a fresh configuration file), the `dp` of that CP + DP pair, and a `mesh` sidecar on a local mesh document (file protocol, a throwaway root and X.509-SVID) | Gateway Modes (file), (cp-dp), (mesh): read-only capability parity, every page read through the BFF, the metrics placeholders |
| Roles | `viewer`, `operator`, `admin` | capability parity (every surface and the launch reads, per role); critical journeys through the identity proxy |
| Authentication | `trusted-proxy` behind the starter's nginx identity proxy, with the shared group-to-role policy | Deployment Starter, Critical Journeys |
| Production identity path | The starter's `production` profile as shipped: TLS nginx and oauth2-proxy (OIDC with PKCE S256, `--trusted-proxy-ip` set to the stack's subnet) against a mock OIDC provider, with no gateway | Starter Production Profile |
| Deployment path | `deploy/starter` (Compose) with the production Foundry image | Deployment Starter, Critical Journeys |
| Browser | Chromium bundled with `@playwright/test` 1.66.1, Desktop Chrome profile | Critical Journeys |
| Other browser engines | Firefox (Desktop Firefox profile) and WebKit (Desktop Safari profile) bundled with the same `@playwright/test` | Critical Journeys (firefox), Critical Journeys (webkit): the same journeys as Chromium |
| Container platforms | `linux/amd64`, `linux/arm64` | Container Gate (both builds start and serve a protected request) |
| BFF Node.js | 22.22.2 and 24.15.0 minimums (the image ships 24) | Quality Gate matrix |

The production identity path row and its gate are new for v0.5.6: v0.5.5 was
not qualified on it. It adds a required gate, not a
dimension of the machine-readable `tested` record, which describes the
gateway, roles, authentication mode and deployment the gates run and stays
as v0.5.5 recorded it, apart from the Playwright version. The Browser row
and `tested.browsers` name the `@playwright/test` version `package-lock.json`
locks, which the Critical Journeys install (v0.5.5 ran 1.63.0), and
`scripts/supported-pairing.test.mjs` fails when they differ.

Dependabot therefore never bumps Playwright in the weekly
`npm-minor-and-patch` group. Every `@playwright/test`, `playwright` or
`playwright-core` update, a major included, arrives as its own `playwright`
group pull request (`.github/dependabot.yml`), whose CI fails until that pull
request also moves the Browser row and `tested.browsers` to the new version.
While `docs/compatibility.json` is a released record, the browsers it states
are what that release was qualified on, so hold the Playwright pull request
for the next release candidate's record rather than editing a released one.
`scripts/supported-pairing.test.mjs` fails if the group stops covering a
Playwright package the project declares, if the weekly group stops excluding
it, or if an `ignore` rule names it: a rule by name alone would also
suppress its security updates, and any rule would stop proposing the bumps
the record has to move with.

The database backend, control plane, read-only gateway mode and other browser
engine rows are new for 1.0.0 and gate it (`QUALIFICATION_JOBS` in
`scripts/hosted-qualification.mjs`); no earlier release was qualified on them.
The machine-readable `tested` record in `docs/compatibility.json` records them.
"Every page read through the BFF" is `server/routes/page-reads.gateway.test.ts`.
Each list, proxy-detail filtered read (`/plugins/config?proxy_id=…`, verifying
the seeded proxy-bound plugin in database mode and an empty page for an absent
proxy; and `/api-specs?offset=0&limit=2&proxy_id=…`, verifying the empty-state
pagination contract on database-backed mode fixtures and the recorded `503`
where the fixture lacks a database), and summary read a Foundry page
sends, as an unrestricted and as a namespace-scoped administrator, must answer
`200` with the fields the page consumes (the list envelope, the metrics gateway
block, the cluster `connected_mesh_nodes`, `data_planes` and `mesh_nodes`
fields on a control plane, the mesh snapshot shapes, the runtime overlay
through the same rules as its decoder).
Where the job's fixture leaves a feature off, the read must give exactly the
recorded `404` or `503` instead, per mode: API specs, audit and gateway trust
need a configuration database, the mesh observability reads are served by the
mesh sidecar (slice drift by the control plane), and no fixture configures mesh
federation or a waypoint. Losing a read the fixture enables fails. It also
opens the first addressable row of each collection as the editors do, requires
the fixture's proxy in the list where the job created one (and, in mesh mode,
requires the runtime-generated sidecar proxy and `__mesh_spiffe_identity`
plugin before checking their `400` detail refusals), checks that `/health` is
ready in the expected mode, and that `adminMetricsReporting` hides exactly the
`/admin/metrics` values the gateway serves as placeholders (Edge's
no-proxy-state skeleton on a control plane). It reads; it does not render the
pages, so the mesh views are qualified at the API boundary on a mesh sidecar
with no control plane, not against a populated mesh, and the federation and
waypoint views only for their not-served state.

### Tested scale

Scale claims stop at what has been measured. These are the 1.0 limits, not
targets:

- **Against the real gateway:** 1,000 proxies and 1,000 upstreams in one
  namespace, seeded and read back through Foundry's BFF on every Pinned
  Gateway Contract run (`server/routes/scale.gateway.test.ts`, step "Measure
  1,000-record collections through the BFF"). The run asserts that every page
  and every record comes back and writes requests, bytes and elapsed time to
  the job summary. Measured on the v0.9.21 pin (hosted `ubuntu-26.04` runner,
  [run 46069000787](https://github.com/ferrum-edge/ferrum-foundry/actions/runs/46069000787)):

  | Read through the BFF | Requests | Response bytes | Elapsed |
  | --- | ---: | ---: | ---: |
  | Proxy list, first page (50 rows) | 1 | 75.2 KB | 19 ms |
  | Proxy list, last page (50 rows) | 1 | 75.2 KB | 10 ms |
  | Open one proxy | 1 | 1.5 KB | 4 ms |
  | Every proxy (pages of 250) | 4 | 1.5 MB | 73 ms |
  | Every upstream (pages of 250) | 4 | 485 KB | 38 ms |

  Seeding both collections with one `POST /batch` took 433 ms. Elapsed is
  measured around in-process requests to the BFF (`app.inject`), from the
  request to the decoded response: it includes the BFF's own handling and
  JSON decoding as well as the gateway round trip, on one hosted runner. It
  is not browser latency, and it is evidence for this envelope, not a
  guarantee for larger ones. The complete traversals use Foundry's own
  `collectBoundedPages` and must return exactly the seeded ids. The other
  journeys use the demo seed and contract fixtures (tens of resources across
  two namespaces).
- **Request budget, synthetic:** `src/api/dataLoadingBudget.test.ts` counts
  requests and response bytes at 500 and 50,000 records per collection against
  a synthetic gateway ([data-loading.md](data-loading.md)). That is not browser
  latency, and no latency is claimed.

## Capability parity

`scripts/capability-parity-contract.mjs` asks the pinned gateway the same
questions the UI's capability model (`src/lib/capabilities.ts`) answers, as
each role, and fails on any disagreement. It also checks that every role gets
real collections for the launch surfaces, and that a read withheld from a role
is an explicit `403` naming that role. The writable half runs inside
`npm run test:gateway-contract`; the read-only half runs against a second
container of the same image started with `FERRUM_ADMIN_READ_ONLY=true`. See
[capabilities.md](capabilities.md#drift) for what it probes and how.

## Admin API coverage

[Admin API coverage](admin-api-coverage.md) lists every operation in the
paired Edge release's `openapi.yaml` and says whether the UI uses it, the BFF
forwards it unused, or the BFF denies it, and whether a namespace-scoped session
may reach it. `scripts/admin-api-coverage.test.mjs` checks the table against
the BFF and the recorded `edge.source_commit`, and the Pinned Gateway Contract
job checks it against the spec, so a pin move cannot add an unclassified
operation silently.

## Best-effort

Expected to work because nothing Foundry does depends on them, but not run in
CI. Report problems; they do not block releases.

- Other Chromium-based browsers, and Firefox and Safari releases other than
  the engines Playwright bundles (the journeys run Playwright's Firefox and
  WebKit builds, not the branded browsers).
- A mesh data plane that receives its slice from a control plane (native,
  xDS or Kubernetes protocol) rather than a local mesh document.
- Kubernetes or any other deployment that reproduces the documented
  trusted-proxy contract ([deployment.md](deployment.md)).
- Static-token authentication (development only).

## Not qualified

These are deliberate limits of what a Foundry release qualifies and supports, stated for
every release from 1.0.0 onward; a change to them is recorded here and in the
release notes.

- `node_agent` gateway mode. It needs the Kubernetes API, eBPF capabilities
  and the `-ebpf` image variant, none of which a CI runner provides. Foundry
  treats it as a read-only gateway without proxy state
  ([capabilities.md](capabilities.md)): every configuration write and the
  managed TLS material are read-only, and configuration export is unavailable;
  the fleet operations (the backend-capability refresh and the mesh egress
  dry-run) are unavailable, with Edge's typed `503` as the reason; the
  ungated actions (TLS rotation and validation, and BFF settings) stay
  available to an unrestricted operator or administrator, as Edge serves them
  (without admin TLS live reload a node agent registers no reload watcher,
  so Edge answers a rotation with `404`; one serving admin HTTPS with
  `FERRUM_FRONTEND_TLS_LIVE_RELOAD_ENABLED=true` and refreshable sources
  registers an `admin_https` watcher, and rotating `admin`, `admin_https` or
  `all` answers `202`); configuration reads answer Edge's no-database `503`,
  which the list pages show as unavailable; and the Metrics page and Dashboard
  show its zeroed runtime values as not reported. The mock admin gateway
  (`MOCK_GATEWAY_MODE=node_agent`) reproduces those answers, modelling a node
  agent without admin TLS live reload; no real node agent runs in CI.
- Support applies to published releases only: any published Foundry release
  against an Edge release other than the one its immutable record names
  ([History](#history)) is unsupported, as is any unpublished build. The tagged
  candidate commit (`status: "candidate"` in
  [`compatibility.json`](compatibility.json)) must pass all **Pre-publication
  Gates** (`.github/workflows/ci.yml`) in `.github/workflows/release.yml` before
  any image or GitHub release is published
  (see [The Edge release to pair with](#the-edge-release-to-pair-with)).
  Previous successful qualification cannot qualify a moved pin.
- For the version in `foundry.version`, any Ferrum Edge release other than
  `edge.release` and any Ferrum Edge image other than `edge.image`, including
  the eBPF variants of the same release.
- Browser latency, more than one operator editing at scale, and anything above
  the [tested scale](#tested-scale).
- ACME order creation, finalization and renewal. Edge builds them only with its
  optional `acme` Cargo feature, and the published Edge images (the paired
  `edge.image` included) are built without it: `POST /admin/tls/acme/orders`,
  `.../finalize` and `/admin/tls/acme/renew/{id}` answer
  `501 {"error":"ACME order creation requires the 'acme' Cargo feature"}` before
  doing anything. Foundry shows that message as a definite refusal, and the
  operator may submit again once the gateway supports it. Reading, importing,
  replacing and deleting ACME certificate records work on every image.

Guided plugin editing covers four plugins (`key_auth`, `rate_limiting`, `cors`,
`prometheus_metrics`); every other plugin is edited as raw JSON and admitted
by Edge ([plugin schemas](plugin-schemas.md)). Seven shipped plugin templates
are refused by the gateway until the operator supplies an environment-specific
value ([plugin defaults](plugin-defaults.md#templates-that-need-operator-input)).

## Conditional writes on the paired release

ferrum-edge#5661 provides a strong `ETag` on resource reads and `If-Match` on
`PUT`/`DELETE` of proxies, upstreams, consumers, and plugin configurations, and
ferrum-edge#7393 extends `If-Match` to indexed consumer credential deletes.

Foundry sends `If-Match` whenever its verification read carries a strong tag.
With a strong tag, a full-replacement save or a detail-page delete is atomic: a
writer that commits between the guard's verification read and the write is
refused with `412` and nothing is written.

The contract `scripts/concurrent-edit-contract.mjs` requires the pinned gateway
to issue the tags, refuse a stale and an invented tag with `412`, and refuse a
malformed `If-Match` and one on a create with `400`. See
[concurrent-edits.md](concurrent-edits.md).

### Guarded-write initial-validator policy (#542)

`guardedReplace` and `guardedRemove` require the initial fresh verification
read to return one nonempty quoted visible-ASCII strong validator; without one
they send no `PUT` or `DELETE`. These guarded operations therefore have no
initial unconditional fallback on older gateways, modes without a database, and
cached reads (`X-Data-Source: cached`), including cached reads from the paired
release. See [the precise scope](concurrent-edits.md#without-a-tag).

## Checking against Edge main

The pin binds every gate above to a published Edge release, so none of them
sees a breaking change that has landed only on Edge `main`. The **Edge Main
Drift** workflow (`.github/workflows/edge-main-drift.yml`) fills that gap as
an early warning (ferrum-edge/ferrum-contracts#76). It runs weekly and on
`workflow_dispatch`, and is never a required check.

- **Which Edge.** The `latest` tag of `ghcr.io/ferrum-edge/ferrum-edge`, which
  Edge's Main Latest Image workflow moves only to a `main` commit whose push
  CI passed. The tag is resolved to its digest once; the digest must carry
  that workflow's keyless Cosign signature on `refs/heads/main`, and the Edge
  commit is the signed image's `org.opencontainers.image.revision` label,
  which must be on `main`'s history. The image can trail `main` by the
  commits not yet built; the report says how many.
- **What runs.** The guided plugin schema, plugin sensitivity and server-owned
  subset `traffic_policy` field comparisons against the Edge sources at that
  commit, plus the plugin trigger predicate lists Foundry redacts by
  (`TRIGGER_CLIENT_FIELD_PREDICATES` and `TRIGGER_VISIBLE_PREDICATES`), and the
  Edge source parity tables (below)
  (`scripts/edge-main-drift.mjs`;
  only content is compared, since the recorded refs never name a `main`
  commit), then the Pinned Gateway Contract job's gateway steps with
  `FERRUM_EDGE_IMAGE` set to the Edge `main` image, then the editors'
  unchanged proxy and upstream saves over the seeded namespace
  (`src/api/editorSave.gateway.test.ts`: `mergeFormUpdatePayload` output, as
  the detail editors send it, with `If-Match`). The editor saves catch a field
  the payload builders add that Edge no longer accepts (#701); the contract
  smoke writes fixture spreads and cannot. `scripts/edge-main-drift.test.mjs`
  derives the gateway step list from `ci.yml`, so a step added to or removed
  from the Pinned Gateway Contract job fails it until this workflow follows,
  and fails when a copied step's script differs.
- **What it reports.** One issue labelled `edge-main-drift` whose body starts
  with `<!-- edge-main-drift -->`, opened or updated on a finding, and also
  when the check could not run (an unresolvable or unsigned image, a failed
  install, a run that stopped early), and closed only by the next clean run.
  An issue without that marker is never edited or closed. It names the Edge
  commit, the image digest, how far `main` has moved past it, and the commit
  of ferrum-contracts' `main_branch_delta` (the contracts record of what Edge
  `main` changes) with whether it covers the checked commit. Only the issue
  job holds `issues: write`, with the repository's own `GITHUB_TOKEN`.

A finding is not a qualification result. It is time to ship a compatible
Foundry release before Edge releases the change.

A sensitivity rule Edge `main` adds can be adopted before the pin moves. List
it in `UNRELEASED_PLUGIN_SENSITIVITY` (`src/api/pluginSensitivity.ts`): Foundry
withholds the field at once, the Edge `main` comparison expects the rule, and
the pinned comparison still requires `PLUGIN_SENSITIVITY` to equal the pinned
source exactly. That is safe against the pinned release because Foundry then
withholds a value that release would still show, never the reverse. A rule Edge
`main` changes or removes stays a finding until the pin moves.

### Edge source parity

Three decisions Foundry takes from Edge's source, not from an admin API
answer, are transcribed with the commit they were read at and re-read by
`npm run check:edge-source-parity` (`scripts/edge-source-parity.mjs`) in the
Pinned Gateway Contract job, and against Edge `main` by the Edge Main Drift
workflow:

| Foundry table | Edge source | What a stale copy breaks |
| --- | --- | --- |
| `PLUGIN_DEFAULT_PRIORITY` (`src/lib/pluginChainOrder.ts`) | `BUILTIN_PLUGIN_PARITY_META` in `src/plugins/builtin_parity.rs` | Effective policy orders each proxy's chain by it, which decides whether a Consumer is authenticated before another plugin can refuse it |
| `EDGE_NAMESPACE_SCOPED_KINDS` and the route digest (`server/proxy-path.ts`) | `namespace_scoped_resource_kind` (its arms, and the whole function by digest), `is_namespace_scoped_route`, `ceiling_global_route_is_allowed` and `ns_claim_global_route_is_allowed` in `src/admin/mod.rs` | The BFF's namespace route ceiling: a scoped request reaches Edge only on a route class Edge treats as namespace-scoped |
| `METRICS_MODES` and `NO_PROXY_STATE_MODES` (`src/lib/adminMetricsReporting.ts`) | `ADMIN_METRICS_MODES` and the positive mode list of the `contract_fixtures` branch that assigns `proxy_serving_fixture` in `src/admin/metrics.rs` | Which `/admin/metrics` values the Metrics page and Dashboard hide as placeholders |

The parsers fail closed on a shape they do not understand. The route
functions are compared by digest (comments removed, whitespace collapsed), so
any change to them, an early return around unchanged match arms included,
means re-reading them. Behaviour is checked as well:
`src/api/effectivePolicy.gateway.test.ts` (Pinned Gateway Contract step
"Verify effective policy against the gateway") compares `analyzeProxyPolicy`
with the data plane for a fixture of global, proxy-scoped and proxy-group
`key_auth` and `access_control` plugins, including a shadowed global
`key_auth` and an ACL whose only allow-list is `allowed_external_identities`;
an authenticator pair (a `key_auth` on `Authorization` that runs before a
`jwt_auth`) in `single` and in `multi` auth mode, where a JWT-only Consumer is
refused in the first and admitted in the second; and a TCP stream proxy, where
HTTP-only authentication is not counted and the global ACL closes every
connection. Multi-instance authentication on a TLS stream listener (two
`mtls_auth` hooks that must both accept a certificate) is modelled as
request-dependent and unit-tested; the contract gateway has no frontend TLS
for a client-certificate fixture.

## Changing the pairing

Moving the Edge pin is a re-qualification, not a tag edit:

1. Choose a **published** Edge release that meets the
   [requirements](#the-edge-release-to-pair-with). Read its multi-architecture
   index digest and per-platform manifest digests from the registry.
2. Fill `edge.release` in `docs/compatibility.json`, and move `edge.image`,
   `edge.source_commit`, and `edge.platform_manifests` to the same release.
   Update the `demo-gateway` image in `deploy/starter/compose.yaml`, the
   local-run command in `CLAUDE.md`, and the tables on this page.
   `scripts/supported-pairing.test.mjs` fails until they agree with the record,
   and reports any other file that still names a different Edge image (the
   draft `docs/release-notes/UNRELEASED.md` must name none).
3. Re-read Edge's plugin configuration projection table at the new
   `edge.source_commit`, update `src/api/pluginSensitivity.ts` to match, and
   record that commit in `PLUGIN_SENSITIVITY_SOURCE`. Move each
   `UNRELEASED_PLUGIN_SENSITIVITY` rule the release has into
   `PLUGIN_SENSITIVITY`. Recheck read/write behavior
   for masked secrets and add endpoint or authorization probes for new admin routes.
   `scripts/plugin-sensitivity-drift.test.mjs` fails until the recorded commit
   is the pinned one, and `npm run check:plugin-sensitivity` (Pinned Gateway
   Contract) fails while the table differs from Edge's. Likewise re-read the
   `readOnly` properties of `SubsetTrafficPolicy` in `openapi.yaml` (and
   `Upstream::validate_operator_provided_fields`), bring
   `SUBSET_TRAFFIC_POLICY_SERVER_OWNED` in `src/api/subsetTrafficPolicy.ts` in
   line and record the commit in `SUBSET_TRAFFIC_POLICY_SOURCE`:
   `scripts/subset-traffic-policy-drift.test.mjs` fails until it is the pinned
   one, and `npm run check:subset-traffic-policy` fails while the list differs.
   Likewise re-read the three [Edge source parity](#edge-source-parity)
   tables and record the commit in `PLUGIN_CHAIN_ORDER_SOURCE`,
   `EDGE_NAMESPACE_ROUTE_SOURCE` and `ADMIN_METRICS_SOURCE`:
   `scripts/edge-source-parity.test.mjs` fails until each is the pinned one,
   and `npm run check:edge-source-parity` fails while a table differs.
4. Review the actual hosted schema producer artifact before changing schema
   refs/digests, and adopt only a qualified, published canonical contract tag.
   Record pending qualification until every existing gate passes.
   `PLUGIN_SCHEMA_SPEC.ref` must become the new `edge.source_commit` even when
   no digest changed: `scripts/plugin-schema-drift.test.mjs` and
   `npm run check:plugin-schemas` fail until it does.
5. Open a pull request. Every gateway-backed gate (contract, capability
   parity, starter, critical journeys, container) runs against the new image.
   A failure is a compatibility finding to review, not a test to relax.

If the candidate fails, restore the previous `edge.image`, record the candidate
in `edge.rejected_images` with its finding and CI run, and add it to
[Evaluated and rejected](#evaluated-and-rejected).

## Post-1.0.0 Admin API adoption

**Explicit v1.0.0 scope decision:** An earlier pre-1.0 checklist proposed
adopting Edge's four new Admin API list parameters (`q=`, `ids=`,
`applies_to_proxy=`, and `pagination.revision` / `if_revision`) inside the
1.0.0 pin pull request. For v1.0.0 GA, Foundry deliberately keeps its verified,
qualified `offset`/`limit` traversal and defers those four list-query
optimizations to 1.x minor releases so v1.0.0 ships without rewriting list
hooks during the GA release bump (while adopting Edge v1.0.1's `HEAD` health
operations, exact-path namespace route guards, atomic `If-Match` managed TLS
precondition, and `plugin-config-sensitivity` vocabulary parity in v1.0.0).
Foundry v1.1.0 (Edge v1.1.0), v1.2.0 (Edge v1.2.0), v1.4.0 (Edge v1.4.0),
v1.5.0 (Edge v1.5.0), v1.6.0 (Edge v1.6.0) and v1.7.0 (Edge v1.7.0) re-pin to
releases that retain these parameters unchanged, and do not adopt them yet:

- **Server-side list search (`q=`), bulk ID resolution (`ids=`), and
  `pagination.revision` / `if_revision` (proxies, consumers, upstreams, and
  plugin configs), plus `applies_to_proxy=` (`GET /plugins/config`).** Adopt
  Edge v1.0.1's server-side list parameters across `src/api/proxies.ts`,
  `src/api/upstreams.ts`, `src/api/consumers.ts`, `src/api/plugins.ts`, and
  `src/api/pagination.ts` (preserving API specs' client-side search until Edge
  ships parity filtering).
