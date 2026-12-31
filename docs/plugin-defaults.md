# Plugin configuration templates

The plugin picker and JSON editor take their starting configuration from
`src/lib/pluginConfigDefaults.ts`. Templates are starting points: replace the
example endpoints, identities, keys, and policy values with your own. A template
the gateway admits has not proved that a directory, provider, or log destination
is reachable. For deployment requirements, see the Edge
[OpenAPI contract](https://github.com/ferrum-edge/ferrum-edge/blob/main/openapi.yaml)
and [plugin documentation](https://github.com/ferrum-edge/ferrum-edge/blob/main/docs/plugins.md).

## Template notes

| Plugin | What the template sets |
| --- | --- |
| `ldap_auth` | Direct bind: `ldap_url`, `bind_dn_template` (with `{username}`), and `canonical_identity_attribute` (`uid` in the example; set it to your directory's authoritative attribute). The loopback URL needs a local directory; use LDAPS or STARTTLS for a remote one. Search-then-bind uses different, service-account fields. |
| `mcp_gateway` | Aggregate-router mode with `endpoint`, upstream `servers`, and tool `policy`. `discovery.public_base_url` belongs to the A2A gateway schema and is not set. |
| `mesh_authz` | Native Edge `MeshPolicy` documents under `mesh_policies` (`name`, `namespace`, `scope`, `rules`, and a per-rule `action`), not a Kubernetes CRD envelope. The example denies `/admin/*` namespace-wide and allows one SPIFFE service account. The proxy `namespace` and `labels` drive `PolicyScope` filtering. Mesh mode is not required. |
| `soap_ws_security` | Timestamp checking is on. UsernameToken (`username_token.credentials`), X.509 (`x509_signature.trusted_certs`), and SAML are off. Before enabling one, supply credentials or trust material and choose a replay scope. `nonce.max_cache_size` bounds the nonce cache; retention time is set by the gateway. |
| `tcp_connection_throttle` | `max_connections_per_key: 100`, per consumer (falling back to client IP) per gateway process. Attach it to a TCP or TCP+TLS proxy, or to a global policy that covers a TCP listener. |
| `response_caching` | Caches `GET`/`HEAD` responses with status 200, 301, or 404. The query string and the caller partition are always part of the cache key; there is no `cache_key_include_*` switch. |
| `ip_restriction` | `allow` and `deny` lists only. Deny always wins and a non-empty `allow` list rejects every other address, so there is no `mode`. |
| `jwks_auth` | One provider with `jwks_uri` on the loopback IP literal `127.0.0.1` (HTTPS is required for any other host, including the name `localhost`) and `audiences` as a list. There is no singular `audience`. |
| `compression` | Strong ETags are always preserved; there is no ETag switch. |
| `loki_logging` | `include_proxy_id_label` labels streams by proxy. |
| `transaction_debugger` | `redacted_headers` lists headers to redact (it is not a capture allowlist). Body capture is off. |
| `ai_federation` | One OpenAI provider with `default_model` and `model_patterns`, plus status-code fallback. There is no `preserve_original_model` switch. |
| `ai_prompt_shield` | `patterns`, `redaction_placeholder`, and `exclude_roles` configure detection and redaction. The built-in US phone pattern is `phone_us`; `phone` is invalid. |
| `ai_response_guard` | `pii_patterns` (also `phone_us`) and `redaction_placeholder` configure response redaction. |
| `ai_request_guard` | Model allow/block lists, token caps, message count, prompt length, and temperature range. There is no `required_fields` key. |
| `ai_semantic_firewall` | Dry-run mode with an OpenAI-compatible embedding `provider`. The template sets no `extraction`, so the gateway reads its default paths. Since Edge v1.7.0 they include the sources of Gemini answers (`$.candidates[*].groundingMetadata`). All text that the plugin reads goes to the embedding provider, also in dry-run mode. |
| `ai_tool_governor` | `mode: enforce` with `default_action: deny`: a call of a tool that has no key under `tools` is refused. Since Edge v1.7.0 this includes custom tool calls of the OpenAI Responses API. |
| `ws_message_size_limiting`, `ws_rate_limiting` | `close_reason` sets the WebSocket close text. |

## Templates that need operator input

Eight templates need something only the operator or the gateway environment
can supply. This is a deliberate 1.0 limitation: Foundry ships no placeholder
secret, certificate or broker list that the gateway would accept, so these
templates are starting points, not working configurations. Seven are rejected
as shipped, and the contract records each exact
error body and its `400` status. The eighth, `oidc_relying_party`, ships with
an empty `session.encryption_secret` that the form requires the operator to
fill before it can be enabled; the contract injects a fresh secret and then
expects admission, so it is never counted as an unmodified-template admission.

| Template | What to supply |
| --- | --- |
| `hmac_auth` | A `replay_scope` for `ferrum-hmac-v2` that matches your replica topology. |
| `mtls_auth` | `allowed_issuers[0].ca_certificate_pem`: a currently valid CA certificate (CA:TRUE, keyUsage keyCertSign) whose subject CN matches `cn`; an issuer name alone cannot pin trust. The template sets no `allowed_ca_fingerprints_sha256`; add it only with at least one fingerprint, since Edge refuses an empty list. |
| `ai_stream_router` | Provider API keys in the gateway environment (the template references `${FERRUM_PLUGIN_SECRET_OPENAI_API_KEY}` first). |
| `load_testing` | A trigger `key` of at least 32 characters. The template sets no `gateway_addresses`; add it only with at least one address, since Edge refuses an empty list. |
| `proxy_alerts` | `FERRUM_PLUGIN_SECRET_ALERTS_SLACK_WEBHOOK` in the gateway environment. |
| `kafka_logging` | Under the default restrictive backend egress policy, either every broker of a trusted cluster listed in `FERRUM_KAFKA_ALLOWED_BROKERS` on every node that admits or runs the plugin (Edge v0.9.19+), or an unrestricted egress policy. Otherwise the gateway refuses librdkafka during field validation (the error starts with `Invalid plugin config fields: kafka_logging:`), before contacting a broker. Use another log sink if egress must stay restricted. |
| `openapi_validator` | Proxy scope, on a proxy with an attached API spec. |
| `oidc_relying_party` | A valid `session.encryption_secret`; the shipped template deliberately leaves it empty. |

## Contract gate

The **Pinned Gateway Contract** CI job runs `scripts/gateway-contract-smoke.mjs`,
which calls `verifyPluginDefaults` in `scripts/plugin-defaults-contract.mjs`
against the Ferrum Edge image pinned as `edge.image` in
[the compatibility record](compatibility.md). It imports the real TypeScript
templates and:

1. checks that Foundry's 81 non-internal templates match the gateway's
   `GET /plugins` catalog;
2. in a separate disposable namespace, submits each template with
   `enabled: true`, one at a time, and deletes it before the next — unmodified,
   except `oidc_relying_party`, whose empty `session.encryption_secret` is
   first filled with a fresh operator value (the raw template is asserted
   empty). TCP throttling gets a TCP proxy fixture and OpenAPI validation an
   HTTP proxy fixture; every other template is global;
3. expects 74 `201` admissions (each read back as enabled) — 73 unmodified
   templates plus `oidc_relying_party` with its supplied secret — and the
   seven exact rejections above;
4. for `load_testing` and `mtls_auth`, whose rejection is only the missing
   operator field, submits the template again with just that field supplied
   (`OPERATOR_COMPLETIONS`: a generated 32-character `key`, and the public
   self-signed "Ferrum Dev CA" certificate in
   `scripts/fixtures/ferrum-dev-ca.pem`) and expects a `201`, so a second
   problem behind the first refusal cannot hide.

It runs before the demo seeds, because the seeded `prometheus_metrics` plugin
owns a process-wide registry that a separate namespace cannot isolate.

The gate fails on an unexpected success, a changed error body or status, a
refused operator-completed template, a missing or extra catalog member, or a
failed cleanup. Admission failures are
collected across the catalog; a cleanup failure stops further submissions,
because isolation is no longer assured. `scripts/plugin-defaults-contract.test.mjs`
covers these failure paths.

Passing establishes compatibility with the pinned image only. Treat any
divergence as a compatibility change to review: do not widen the rejection
table or move the image pin to make a failure go away.

## Shared plugin catalog contract

Foundry pins the plugin catalog and the `provisioned-by` vocabulary from
[ferrum-edge/ferrum-contracts](https://github.com/ferrum-edge/ferrum-contracts),
the org's central contract store, in
[`contracts/ferrum-contracts/PIN`](../contracts/ferrum-contracts/PIN).
The pinned files and the local plugin names and provisioning markers are checked
by `scripts/ferrum-contracts.test.mjs` in the normal contract test suite.
The canonical pin is `contracts-edge-1.7.0` at
`bdc4689f733ce70b4fcd4c60344712774216f67e`, mapped to Edge v1.7.0. Besides the
plugin catalog, the plugin-config sensitivity vocabulary, the provisioning
vocabulary and their vocabulary schemas, the pin includes the implemented
service-manifest schema, every shared manifest fixture and the canonical
invalid-expectations file for the
[Alloy preview consumer](alloy-manifest-preview.md). Every adopted file is
byte-identical to the canonical commit. Foundry's 39-file scope includes no
deployment, egress-policy, diagnostic or header schemas or profile
implementation. Release and qualification evidence is in
[the compatibility record](compatibility.md).

Edge v0.9.15 confines every plugin-config environment reference to
`FERRUM_PLUGIN_SECRET_<NAME>` (`<NAME>` uppercase `[A-Z_][A-Z0-9_]*`) and
refuses any other name with `400` (ferrum-edge#6089). The `ai_semantic_firewall`,
`ai_stream_router`, `api_chargeback_sink` and `proxy_alerts` templates name
variables in that namespace; set them in the gateway environment, directly or
through a `_FILE` / `_VAULT` / `_AWS` / `_AZURE` / `_GCP` source. The
`serverless_function` Azure and GCP credential fallbacks now read
`FERRUM_PLUGIN_SECRET_AZURE_FUNCTIONS_KEY` and
`FERRUM_PLUGIN_SECRET_GCP_CLOUD_FUNCTIONS_BEARER_TOKEN`. The `ldap_auth`
template never set `consumer_mapping`, which v0.9.15 removes and refuses.

Ferrum Edge closes every plugin configuration: an unknown key at any depth is
refused with `400`. It also refuses a cleartext endpoint off loopback for `opa`,
`serverless_function`, `otel_tracing`, `workload_metrics`, and `request_mirror`
unless the plugin sets `allow_plaintext: true`, so the `opa` template names an
`https://` OPA host and `request_mirror` points at `127.0.0.1`. The contract
gate above verifies every template against the pinned Edge v1.7.0 image
(`contracts-edge-1.7.0`).

To bump the pin, choose a `contracts-edge-*` release, download the adopted
vocabulary and schema files from that tag into the same paths, resolve the tag
to its commit SHA, and update `PIN` with the new commit and each file's SHA-256.
Then update this document if the adopted file set changes and run CI; the
contract test fails if a vendored file or local copy drifts.

`PIN` uses the one format ferrum-contracts defines for every consumer
([`docs/consumer-pins.md`](https://github.com/ferrum-edge/ferrum-contracts/blob/main/docs/consumer-pins.md)):
a `tag <tag>` line, a `commit <sha>` line, an optional `edge_version <version>`
line, then one `sha256sum`-style `<hash>  <path>` row per vendored file, sorted
by path byte for byte. `scripts/contracts-pin.mjs` parses it strictly: an
unknown, repeated, misplaced, malformed or unsorted line fails the test rather
than being skipped. From `contracts/ferrum-contracts/`,
`grep -E '^[0-9a-f]{64}  ' PIN | shasum -a 256 -c` checks the digests by hand.
`.gitattributes` marks the directory `-text`, so no checkout rewrites its line
endings.
