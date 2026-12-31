# Guided plugin configuration

Four plugins — `key_auth`, `rate_limiting`, `cors`, and `prometheus_metrics` —
can be edited with labelled controls instead of raw JSON. The raw JSON editor
is still available and remains the complete surface. Guided editing is
assistance: the gateway alone decides whether a configuration is valid.

## Where the fields come from

Every label, description, enum, bound, and pattern in `src/lib/pluginSchemas.ts`
is transcribed from a named schema component in the Ferrum Edge `openapi.yaml`:

| Plugin | Components |
| --- | --- |
| `key_auth` | `KeyAuthConfig` |
| `rate_limiting` | `RateLimitingConfig`, `RateLimitingRuleConfig` |
| `cors` | `CorsConfig` |
| `prometheus_metrics` | `PrometheusMetricsConfig` |

## Provenance and the drift check

Foundry keeps no copy of `openapi.yaml`. It stores the reviewed descriptors and
the SHA-256 of each source component block instead:

- `PLUGIN_SCHEMA_SPEC` pins the upstream commit
  (`ferrum-edge/ferrum-edge@4b510626b22ca87b3625f7d3db5a550a617899a8`, Edge v1.7.0,
  `info.version: 1.7.0`).
- `PLUGIN_SCHEMA_PROVENANCE` pins one digest per component.

`scripts/plugin-schema-drift.mjs` (`npm run check:plugin-schemas`) fetches
`openapi.yaml`, extracts each block, and compares digests. A changed or missing
block fails, naming the component. By default the **Pinned Gateway Contract**
CI job checks the current `edge.source_commit` from `docs/compatibility.json`.

The check also fails when `PLUGIN_SCHEMA_SPEC.ref` is not the ref it checked,
even if every digest is unchanged. After an Edge pin bump whose components did
not change, the digests alone would still pass while the recorded ref, and the
export's `reviewed_ref`, named a commit nobody re-read. The plugin sensitivity
check refuses a stale `PLUGIN_SENSITIVITY_SOURCE.commit` the same way, and
`scripts/plugin-schema-drift.test.mjs` fails until the recorded ref is the
pinned `edge.source_commit`.

To compare the digests against a newer spec, set the ref. The run then reports
the reviewed ref as stale, as expected until the descriptors are re-read there:

```bash
FERRUM_SPEC_REF=main npm run check:plugin-schemas
```

The scheduled Edge Main Drift workflow does this for you against the signed
Edge `main` image's commit, comparing content only, and files an
`edge-main-drift` issue on a change (see
[compatibility.md](compatibility.md#checking-against-edge-main)).

**Do not update a digest without re-reading the schema.** A structured editor
built from an older schema is how fields a newer gateway understands get
stripped. When you re-review, update `PLUGIN_SCHEMA_SPEC.ref` and the digests
together.

A block runs from its four-space key line to the next key at that indentation,
with trailing blank lines dropped. `scripts/plugin-schema-drift.test.mjs` fixes
that rule and checks that every guided plugin's components are pinned.

### Producer export

The checker exports exact fetched component YAML blocks, actual hashes,
comparison findings, raw source hash, source ref and reviewed ref as JSON when
`FERRUM_SCHEMA_EXPORT_PATH` is set. The workflow uploads both nonempty files
only after successful hashing, including when the checker reports drift. Names
are `plugin-schema-producer-<github.sha>-attempt-<github.run_attempt>`: on PRs
`github.sha` is the synthetic merge, while the API run/artifact head is the
branch head. Each attempt preserves its prior evidence; uploads never overwrite
an older attempt. Verify the API run ID, attempt, head, source identity, archive
digest and exported checksum when retrieving evidence. The complete OpenAPI
document is never vendored.

Transport failures are retried; any other fetch error, including an HTTP error,
fails the check. An outage is never reported as drift, and never passes.

### Current schema notes

The reviewed ref and the five component digests are `PLUGIN_SCHEMA_SPEC` and
`PLUGIN_SCHEMA_PROVENANCE` in
[`src/lib/pluginSchemas.ts`](../src/lib/pluginSchemas.ts).

- `RateLimitingConfig` gained `ipv6_prefix` in Edge v0.9.15 (ferrum-edge#6079).
  The guided rate-limiting editor models it in the Policy section as an integer
  from 1 to 128 whose omission means `64`. Like every guided field it is
  written only when the operator sets it, so an untouched configuration keeps
  the key absent and Edge applies its default; `128` restores per-address keys.
- `mcp_tool_calls` deliberately remains unmodelled. Its object, explicit `null`
  and omitted states, nested `tools`, `per_tool` and `endpoint_path`, unrelated
  raw keys and key order survive guided rate edits. No guided control infers
  this mode or inserts defaults; the raw JSON editor is the full surface and
  the gateway remains admission authority.
- `KeyAuthConfig` `key_location` admits an ordered list of 1 to 8 locations
  from Edge v0.9.19. The guided editor models a single location and declines a
  list, so such a configuration is edited as JSON and never flattened.
- `RateLimitingConfig` adds `limit_by: service` (one aggregate budget per
  policy, charged after authentication) and `max_state_entries` (1 to
  10,000,000; omission means 100,000). The guided editor offers both.
- `CorsConfig` bounds `allowed_methods`, `allowed_headers` and
  `exposed_headers` at 128 entries of at most 256 bytes each and adds
  `allow_private_network`. The guided editor enforces the entry count (the
  per-entry byte bound stays with Edge) and models the opt-in.
- `PrometheusMetricsConfig` adds `request_duration_buckets_ms` and
  `session_duration_buckets_ms`. They stay unmodelled and round-trip untouched.

### Review history

Each release's schema review and hosted producer evidence (run and artifact
IDs, archive and export digests, superseded component digests) is preserved in
the [v0.5.5 tagged copy of this page](https://github.com/ferrum-edge/ferrum-foundry/blob/v0.5.5/docs/plugin-schemas.md#v050-hosted-schema-adoption).

#### v0.5.0 hosted schema adoption

See the [v0.5.5 tagged copy](https://github.com/ferrum-edge/ferrum-foundry/blob/v0.5.5/docs/plugin-schemas.md#v050-hosted-schema-adoption).

#### v0.5.1 hosted schema adoption

See the [v0.5.5 tagged copy](https://github.com/ferrum-edge/ferrum-foundry/blob/v0.5.5/docs/plugin-schemas.md#v051-hosted-schema-adoption).

#### v0.5.6 review at Edge v0.9.20

Re-read at `e4a606a00352674daaef08636e3e359e6c48ba18` (#686), against the
v0.9.15 blocks at `25b37395ff61bfea0f3ffd189d9011c4984fa755`:

| Component | v0.9.15 digest | v0.9.20 digest |
| --- | --- | --- |
| `KeyAuthConfig` | `2489182cc16c230dd69d984441a2efcee271df44a934a8ca6d5d868f77da4deb` | `9385df5fb8f1900b720cdda6ac8c5ede0382b90517921d6cf9de5604c182c818` |
| `RateLimitingConfig` | `fc6778eda49ab4999909b430a6c90a8abf38b43f8ddf0bfa1e894c5208033037` | `bdf7cf6c6da35aabe48a79b5f4f6ddd768c37f3e0a39c870d8be2fe2697d7e1a` |
| `RateLimitingRuleConfig` | `baeb7755166ff2af60d33fdc8eff36e94fb04e5b15ef099c69792a064eb2489d` | unchanged |
| `CorsConfig` | `96fcc1b45b3c20b27713b0bc0c7eef23bd92810587b21115a233081da7932bf3` | `e85a83a4743491dc1b7fa8e80e0d2213af269de94392c250c17de2373f8005c3` |
| `PrometheusMetricsConfig` | `ee96fad934766a3195cd0aa2231c55287732973f246bf4a830e4ae890b980623` | `dc406f5e376290918f45dab2b3cac64234582b52951fcbbc480216171a0ac543` |

The descriptor changes are listed under
[Current schema notes](#current-schema-notes). The hosted producer export of
v0.5.6's Pinned Gateway Contract runs reports every component
`unchanged` at the new digests.

#### v1.0.0 review at Edge v1.0.1

Re-read at `a2974b9f1594de32fec3722612f899946486a8ab`, against the v0.9.21
blocks at `f9915358c8032214f4034a17c28cdf72d14006c3`:

| Component | v0.9.21 digest | v1.0.1 digest |
| --- | --- | --- |
| `KeyAuthConfig` | `9385df5fb8f1900b720cdda6ac8c5ede0382b90517921d6cf9de5604c182c818` | unchanged |
| `RateLimitingConfig` | `d378b0338ce52c2664bb9bc968e42adb344a08db59b46966ba5255f0498da5f4` | unchanged |
| `RateLimitingRuleConfig` | `d173852f113c1823ee6231478cea929e2c915c77b778ff4abc8015dec1e270b0` | unchanged |
| `CorsConfig` | `e85a83a4743491dc1b7fa8e80e0d2213af269de94392c250c17de2373f8005c3` | unchanged |
| `PrometheusMetricsConfig` | `dc406f5e376290918f45dab2b3cac64234582b52951fcbbc480216171a0ac543` | unchanged |

All five guided plugin schema components are byte-identical to Edge v0.9.21;
`PLUGIN_SCHEMA_SPEC.ref` moves to `a2974b9f1594de32fec3722612f899946486a8ab`
(`info.version: 1.0.1`). No guided descriptor changed.

#### v1.1.0 review at Edge v1.1.0

Re-read at `2835498fa6b0f270ea3e1110553fed55e2fc3c0c`, against the v1.0.1
blocks at `a2974b9f1594de32fec3722612f899946486a8ab`:

| Component | v1.0.1 digest | v1.1.0 digest |
| --- | --- | --- |
| `KeyAuthConfig` | `9385df5fb8f1900b720cdda6ac8c5ede0382b90517921d6cf9de5604c182c818` | unchanged |
| `RateLimitingConfig` | `d378b0338ce52c2664bb9bc968e42adb344a08db59b46966ba5255f0498da5f4` | unchanged |
| `RateLimitingRuleConfig` | `d173852f113c1823ee6231478cea929e2c915c77b778ff4abc8015dec1e270b0` | unchanged |
| `CorsConfig` | `e85a83a4743491dc1b7fa8e80e0d2213af269de94392c250c17de2373f8005c3` | unchanged |
| `PrometheusMetricsConfig` | `dc406f5e376290918f45dab2b3cac64234582b52951fcbbc480216171a0ac543` | unchanged |

All five guided plugin schema components are byte-identical to Edge v1.0.1
(Edge v1.1.0 changes `openapi.yaml` only in description text outside these
blocks, `info.version`, and example version strings);
`PLUGIN_SCHEMA_SPEC.ref` moves to `2835498fa6b0f270ea3e1110553fed55e2fc3c0c`
(`info.version: 1.1.0`). No guided descriptor changed.

#### v1.2.0 review at Edge v1.2.0

Re-read at `409d89d65fa3df52f014e669d43735337dbd9865`, against the v1.1.0
blocks at `2835498fa6b0f270ea3e1110553fed55e2fc3c0c`:

| Component | v1.1.0 digest | v1.2.0 digest |
| --- | --- | --- |
| `KeyAuthConfig` | `9385df5fb8f1900b720cdda6ac8c5ede0382b90517921d6cf9de5604c182c818` | `9980af3cc79e01cbd052be834f29cfe8c45f2090383fdaf4df4ad6c7d2240ef6` |
| `RateLimitingConfig` | `d378b0338ce52c2664bb9bc968e42adb344a08db59b46966ba5255f0498da5f4` | `0b48abfce5465190d04b16168a676d76fe28c99c9695d523045bcaad1c377c8f` |
| `RateLimitingRuleConfig` | `d173852f113c1823ee6231478cea929e2c915c77b778ff4abc8015dec1e270b0` | unchanged |
| `CorsConfig` | `e85a83a4743491dc1b7fa8e80e0d2213af269de94392c250c17de2373f8005c3` | unchanged |
| `PrometheusMetricsConfig` | `dc406f5e376290918f45dab2b3cac64234582b52951fcbbc480216171a0ac543` | unchanged |

Both changed components change description text only; no property, type, bound
or default moves:

- `KeyAuthConfig.hide_credentials` now removes a configured API-key header in
  every ASCII case and `_` / `-` spelling (ferrum-edge#8113). The guided
  description says so.
- `RateLimitingConfig.mcp_tool_calls` describes how a body under another media
  type or in an encoding is read (ferrum-edge#8159) and refuses a member name
  in another letter case (ferrum-edge#8196). Foundry does not model the field.

`PLUGIN_SCHEMA_SPEC.ref` moves to `409d89d65fa3df52f014e669d43735337dbd9865`
(`info.version: 1.2.0`).

#### v1.4.0 review at Edge v1.4.0

Re-read at `51db83be5d135b3d0351914a5555d52622a98865`, against the v1.2.0
blocks at `409d89d65fa3df52f014e669d43735337dbd9865`. Foundry was not paired with
v1.2.1 or v1.3.0, so this review covers their changes too:

| Component | v1.2.0 digest | v1.4.0 digest |
| --- | --- | --- |
| `KeyAuthConfig` | `9980af3cc79e01cbd052be834f29cfe8c45f2090383fdaf4df4ad6c7d2240ef6` | unchanged |
| `RateLimitingConfig` | `0b48abfce5465190d04b16168a676d76fe28c99c9695d523045bcaad1c377c8f` | unchanged |
| `RateLimitingRuleConfig` | `d173852f113c1823ee6231478cea929e2c915c77b778ff4abc8015dec1e270b0` | unchanged |
| `CorsConfig` | `e85a83a4743491dc1b7fa8e80e0d2213af269de94392c250c17de2373f8005c3` | unchanged |
| `PrometheusMetricsConfig` | `dc406f5e376290918f45dab2b3cac64234582b52951fcbbc480216171a0ac543` | unchanged |

`PLUGIN_SCHEMA_SPEC.ref` moves to `51db83be5d135b3d0351914a5555d52622a98865`
(`info.version: 1.4.0`). No guided descriptor changed. The two plugin settings
that v1.3.0 adds belong to plugins without a guided form, which are edited as
JSON: `cache_verified_tokens` of `jwks_auth` and `redis_local_copy_max_bytes` of
`ai_semantic_cache`.

#### v1.5.0 review at Edge v1.5.0

Re-read at `bb0ac8d7ef7b4730503da236ac2ec4ede0a83366`, against the v1.4.0
blocks at `51db83be5d135b3d0351914a5555d52622a98865`:

| Component | v1.4.0 digest | v1.5.0 digest |
| --- | --- | --- |
| `KeyAuthConfig` | `9980af3cc79e01cbd052be834f29cfe8c45f2090383fdaf4df4ad6c7d2240ef6` | unchanged |
| `RateLimitingConfig` | `0b48abfce5465190d04b16168a676d76fe28c99c9695d523045bcaad1c377c8f` | unchanged |
| `RateLimitingRuleConfig` | `d173852f113c1823ee6231478cea929e2c915c77b778ff4abc8015dec1e270b0` | unchanged |
| `CorsConfig` | `e85a83a4743491dc1b7fa8e80e0d2213af269de94392c250c17de2373f8005c3` | unchanged |
| `PrometheusMetricsConfig` | `dc406f5e376290918f45dab2b3cac64234582b52951fcbbc480216171a0ac543` | unchanged |

`PLUGIN_SCHEMA_SPEC.ref` moves to `bb0ac8d7ef7b4730503da236ac2ec4ede0a83366`
(`info.version: 1.5.0`). No guided descriptor changed. Edge v1.5.0 changes no
plugin configuration schema.

#### v1.6.0 review at Edge v1.6.0

Re-read at `2c97e5870c91b6bef1e553496b6722a6fdb5f832`, against the v1.5.0
blocks at `bb0ac8d7ef7b4730503da236ac2ec4ede0a83366`:

| Component | v1.5.0 digest | v1.6.0 digest |
| --- | --- | --- |
| `KeyAuthConfig` | `9980af3cc79e01cbd052be834f29cfe8c45f2090383fdaf4df4ad6c7d2240ef6` | unchanged |
| `RateLimitingConfig` | `0b48abfce5465190d04b16168a676d76fe28c99c9695d523045bcaad1c377c8f` | unchanged |
| `RateLimitingRuleConfig` | `d173852f113c1823ee6231478cea929e2c915c77b778ff4abc8015dec1e270b0` | unchanged |
| `CorsConfig` | `e85a83a4743491dc1b7fa8e80e0d2213af269de94392c250c17de2373f8005c3` | unchanged |
| `PrometheusMetricsConfig` | `dc406f5e376290918f45dab2b3cac64234582b52951fcbbc480216171a0ac543` | unchanged |

`PLUGIN_SCHEMA_SPEC.ref` moves to `2c97e5870c91b6bef1e553496b6722a6fdb5f832`
(`info.version: 1.6.0`). No guided descriptor changed. The three plugin schemas
that Edge v1.6.0 changes (`a2a_gateway`, `ai_semantic_firewall` and `mesh_authz`)
belong to plugins without a guided form, which are edited as JSON.

#### v1.7.0 review at Edge v1.7.0

Re-read at `4b510626b22ca87b3625f7d3db5a550a617899a8`, against the v1.6.0
blocks at `2c97e5870c91b6bef1e553496b6722a6fdb5f832`:

| Component | v1.6.0 digest | v1.7.0 digest |
| --- | --- | --- |
| `KeyAuthConfig` | `9980af3cc79e01cbd052be834f29cfe8c45f2090383fdaf4df4ad6c7d2240ef6` | unchanged |
| `RateLimitingConfig` | `0b48abfce5465190d04b16168a676d76fe28c99c9695d523045bcaad1c377c8f` | unchanged |
| `RateLimitingRuleConfig` | `d173852f113c1823ee6231478cea929e2c915c77b778ff4abc8015dec1e270b0` | unchanged |
| `CorsConfig` | `e85a83a4743491dc1b7fa8e80e0d2213af269de94392c250c17de2373f8005c3` | unchanged |
| `PrometheusMetricsConfig` | `dc406f5e376290918f45dab2b3cac64234582b52951fcbbc480216171a0ac543` | unchanged |

`PLUGIN_SCHEMA_SPEC.ref` moves to `4b510626b22ca87b3625f7d3db5a550a617899a8`
(`info.version: 1.7.0`). No guided descriptor changed. Edge v1.7.0 changes the
schema of `ai_semantic_firewall` (one more path in `extraction.response_json_paths`
and in its default) and one description of `ai_request_guard`. Neither plugin has
a guided form, so both are edited as JSON.

## What guided editing does to a configuration

### It is lossless

`writeGuidedConfig` starts from a structural copy of the configuration and
touches only the keys the descriptors name:

- **Unmodelled keys round-trip**, including fields from a newer gateway.
- **Key order is preserved**, so JSON → guided → JSON of an untouched
  configuration is byte-identical.
- **Nested siblings survive.** Editing the rate limit in `limits[0]` leaves the
  rule's other keys alone.

### Omission is a value

A full-replacement `PUT` treats an absent key, `null`, and an empty string
differently, and the guided view keeps them apart. An unset field shows
*Not set* with what the gateway does in its absence, and has an explicit control
to set or omit it. A default is never written just because a control needed
something to display. Choosing *Set a value* on an omitted enum (such as
`rate_limiting`'s `limit_by`, `sync_mode`, or `redis_failure_policy`) selects
the value its omission already means, so the control offers its choices and
the configuration still means the same thing until another is chosen.

### Unsupported shapes fall back to JSON

When a configuration is outside what the descriptors model, the editor stays on
raw JSON and states why. Nothing is changed.

| Situation | Why |
| --- | --- |
| `rate_limiting` without a `limits` array, with more than one rule, or whose single rule is not `scope: default` | Per-consumer rules carry their own counters and cross-rule constraints the field set does not express |
| `cors` without an `allowed_origins` array, or with Istio `StringMatch` objects in it | `exact`/`prefix`/`regex` objects match differently from the native string form and must not be rewritten |
| `cors` with `unmatched_preflights` | That marker changes what omitted method, header, and max-age fields mean |
| `key_auth` whose `key_location` is a list | The field models one location; flattening an ordered list would drop credential locations |
| An enum value in a spelling the gateway accepts but the control does not offer (`limit_by: "Consumer"`, the `spiffe` alias, `sync_mode: "Redis"`) | The schema parses these case-insensitively; canonicalising them would rewrite the operator's configuration |

### Secrets are never displayed

`redis_password` is marked secret and read as present-but-blank, so it never
reaches the page, browser storage, or a validation message. Leave it blank to
keep the stored value, type a new one to replace it, or omit the field to remove
it. Editing other fields never requires re-entering it.

## Validation

Client-side checks cover what the schema states: required fields, enum
membership, numeric bounds, patterns, list bounds, and cross-field rules (a
rate-limit rule uses preset rates **or** the custom window pair, never both;
`sync_mode: redis` needs `redis_url`). Errors are inline, set `aria-invalid` and
`aria-describedby`, and are announced with `role="alert"`.

A combination the gateway accepts but does not apply as written is a warning.
It is shown at the field with `role="status"` and never blocks a save. CORS
credentials with a wildcard origin (`*`) are one: the gateway logs a warning and
disables credentials.

Client validation may be looser than the gateway but never stricter. Where a
pattern cannot express the schema exactly (for example the Redis URL's `2^31-1`
database bound), the guided pattern is the looser one. A configuration that
passes here can still be refused; the gateway's error is shown unchanged.

Prerequisites only the deployment can satisfy — consumers holding a key-auth
credential, Redis reachable through the gateway's egress policy, TLS trust
material — are shown as unconfirmed notes, never as satisfied.

## Templates and tests

Guided editing starts from the [plugin templates](plugin-defaults.md), which the
gateway contract admits against the pinned gateway. `pluginGuidedConfig.test.ts`
checks that each guided plugin's template is representable and round-trips
unchanged.

| Concern | Test |
| --- | --- |
| Losslessness, omission/clear semantics, secrets, unsupported shapes, validation | `src/lib/pluginGuidedConfig.test.ts` |
| Labelled controls, inline accessible errors, submit refusal, JSON round trip, fallback reason | `src/components/forms/PluginConfigForm.guided.test.tsx` |
| Block extraction, digest stability, pinned-component coverage | `scripts/plugin-schema-drift.test.mjs` |
| Digests match the pinned spec | `scripts/plugin-schema-drift.mjs` (CI) |

Adding a guided plugin means adding its descriptors and pinned digests; the rest
is shared. There is no per-plugin form builder and no Foundry database.
