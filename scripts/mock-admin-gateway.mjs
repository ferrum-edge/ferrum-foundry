#!/usr/bin/env node
/* ------------------------------------------------------------------ */
/*  Mock Ferrum Edge admin API for local Foundry development.         */
/*                                                                    */
/*  Serves realistic sample data for every admin surface the UI       */
/*  consumes — CRUD resources, TLS management, ACME, audit, cluster,  */
/*  mesh observability, overload/runtime/chargeback metrics — so the  */
/*  dashboard can be exercised without a running gateway.             */
/*                                                                    */
/*    node scripts/mock-admin-gateway.mjs   # 127.0.0.1:9000          */
/* ------------------------------------------------------------------ */

import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SUBSET_TRAFFIC_POLICY_SERVER_OWNED } from '../src/api/subsetTrafficPolicy.ts';

const YAML_TITLE_PATTERN = /^\s*title:\s*['"]?(.+?)['"]?\s*$/m;
const HEX_BYTES_PATTERN = /^(?:[0-9a-fA-F]{2})*$/;
const TRAILING_SLASHES_PATTERN = /\/+$/;
const API_SPEC_BY_PROXY_PATH_PATTERN = /^\/api-specs\/by-proxy\/([^/]+)$/;
const API_SPEC_PATH_PATTERN = /^\/api-specs\/([^/]+)$/;
const TLS_ROTATE_PATH_PATTERN = /^\/admin\/tls\/rotate\/([^/]+)$/;
const ACME_ORDER_PATH_PATTERN = /^\/admin\/tls\/acme\/orders\/([^/]+)(\/finalize)?$/;
const ACME_RENEW_PATH_PATTERN = /^\/admin\/tls\/acme\/renew\/([^/]+)$/;
const MANAGED_TLS_PATH_PATTERN =
  /^\/admin\/tls\/(certificates|ca-bundles|crls|ocsp-responses|jwks)(?:\/([^/]+))?$/;
const NAMESPACE_PATH_PATTERN = /^\/namespaces\/([^/]+)$/;
const MCP_TOOLS_PATH_PATTERN = /^\/proxies\/([^/]+)\/mcp\/tools$/;
const PROXIES_PATH_PATTERN = /^\/proxies(?:\/([^/]+))?$/;
const CONSUMERS_PATH_PATTERN = /^\/consumers(?:\/([^/]+))?$/;
const PLUGIN_CONFIGS_PATH_PATTERN = /^\/plugins\/config(?:\/([^/]+))?$/;
const UPSTREAMS_PATH_PATTERN = /^\/upstreams(?:\/([^/]+))?$/;
const CREDENTIAL_PATH_PATTERN = /^\/consumers\/([^/]+)\/credentials\/([^/]+)(?:\/(\d+))?$/;

const PORT = Number(process.env.MOCK_ADMIN_PORT ?? 9000);
// The admin API is writable and unauthenticated, so it listens on loopback
// only unless MOCK_ADMIN_BIND names another address (for example 0.0.0.0 when
// a container must reach it).
const BIND_ADDRESS = process.env.MOCK_ADMIN_BIND?.trim() || '127.0.0.1';
/**
 * Gateway operating mode the mock reports on `/health` and enforces on writes.
 *   MOCK_GATEWAY_MODE=file node scripts/mock-admin-gateway.mjs
 * reproduces a read-only admin API without a gateway build.
 */
const GATEWAY_MODE = (process.env.MOCK_GATEWAY_MODE ?? 'database').trim().toLowerCase();
const now = () => new Date().toISOString();
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

/* ---------------- In-memory stores ---------------- */

const proxies = [
  {
    id: 'proxy-orders-api', namespace: 'ferrum', name: 'Orders API',
    listen_path: '/orders', hosts: ['api.example.com'], backend_scheme: 'https',
    backend_host: 'orders.internal', backend_port: 8443, backend_path: null,
    strip_listen_path: true, preserve_host_header: false,
    backend_connect_timeout_ms: 5000, backend_read_timeout_ms: 30000,
    backend_write_timeout_ms: 30000, backend_tls_verify_server_cert: true,
    auth_mode: 'single', plugins: [{ plugin_config_id: 'plg-rate-limit' }],
    upstream_id: 'upstream-orders', upstream_subset: null, listen_port: null,
    frontend_tls: false, passthrough: false, udp_idle_timeout_seconds: 60,
    allowed_ws_origins: [], response_body_mode: 'stream',
    circuit_breaker: { failure_threshold: 5, success_threshold: 3, timeout_seconds: 30, failure_status_codes: [500, 502, 503, 504], half_open_max_requests: 1, trip_on_connection_errors: true },
    retry: null, api_spec_id: 'spec-orders',
    created_at: ago(2000), updated_at: ago(30),
  },
  {
    id: 'proxy-mqtt-broker', namespace: 'ferrum', name: 'MQTT Broker',
    listen_path: null, hosts: ['mqtt.example.com'], backend_scheme: 'tcps',
    backend_host: 'mqtt.internal', backend_port: 8883, strip_listen_path: true,
    preserve_host_header: false, backend_connect_timeout_ms: 5000,
    backend_read_timeout_ms: 0, backend_write_timeout_ms: 0,
    backend_tls_verify_server_cert: true, auth_mode: 'single', plugins: [],
    listen_port: 8883, frontend_tls: false, passthrough: true,
    stream_proxy_protocol: true, udp_idle_timeout_seconds: 60,
    allowed_ws_origins: [], response_body_mode: 'stream',
    created_at: ago(5000), updated_at: ago(400),
  },
  {
    id: 'proxy-agent-tools', namespace: 'ferrum', name: 'Agent Tools (MCP)',
    listen_path: '/agents', hosts: [], backend_scheme: 'https',
    backend_host: 'agents.internal', backend_port: 8443, backend_path: null,
    strip_listen_path: true, preserve_host_header: false,
    backend_connect_timeout_ms: 5000, backend_read_timeout_ms: 30000,
    backend_write_timeout_ms: 30000, backend_tls_verify_server_cert: true,
    auth_mode: 'single',
    plugins: [{ plugin_config_id: 'plg-mcp-gateway' }, { plugin_config_id: 'plg-tool-calls' }],
    upstream_id: null, listen_port: null, frontend_tls: false, passthrough: false,
    udp_idle_timeout_seconds: 60, allowed_ws_origins: [], response_body_mode: 'stream',
    allowed_methods: null, created_at: ago(900), updated_at: ago(60),
  },
];

const upstreams = [
  {
    id: 'upstream-orders', namespace: 'ferrum', name: 'Orders Pool',
    targets: [
      { host: '10.0.2.11', port: 8443, weight: 2, tags: { version: 'v1' }, locality: 'us-east/az1', path: null },
      { host: '10.0.2.12', port: 8443, weight: 1, tags: { version: 'v2', tier: 'canary' }, locality: 'us-east/az2', path: null },
    ],
    algorithm: 'weighted_round_robin', hash_on: null,
    // `traffic_policy` as a read shows mesh-projected subset policy: Foundry
    // must leave it out of a save, which this mock refuses like Edge.
    subsets: [{
      name: 'canary', labels: { tier: 'canary' },
      traffic_policy: {
        load_balancer_algorithm: 'least_connections',
        tls: { mode: 'simple', insecure_skip_verify: false, sni: 'orders-canary.internal' },
        connect_timeout_ms: 2000,
        http2_max_requests: 100,
      },
    }],
    health_checks: {
      active: { http_path: '/health', interval_seconds: 10, timeout_ms: 5000, healthy_threshold: 3, unhealthy_threshold: 3, healthy_status_codes: [200, 302], probe_type: 'http', use_tls: true },
      passive: { unhealthy_status_codes: [500, 502, 503, 504], unhealthy_threshold: 3, unhealthy_window_seconds: 30, healthy_after_seconds: 30, max_ejection_percent: 50 },
    },
    backend_tls_verify_server_cert: true, backend_tls_sni: 'orders.internal',
    backend_tls_san_allow_list: [], api_spec_id: null,
    created_at: ago(2000), updated_at: ago(100),
  },
];

const consumers = [
  {
    id: 'consumer-mobile-app', namespace: 'ferrum', username: 'mobile-app',
    custom_id: 'crm-4411',
    credentials: {
      keyauth: [{ key: '[REDACTED]' }, { key: '[REDACTED]' }],
      jwt: [{ secret: '[REDACTED]' }],
      mtls_auth: [{ identity: 'CN=mobile.example.com' }],
    },
    acl_groups: ['mobile', 'premium'],
    created_at: ago(9000), updated_at: ago(600),
  },
];

const pluginConfigs = [
  {
    id: 'plg-rate-limit', namespace: 'ferrum', plugin_name: 'rate_limiting',
    config: { limit_by: 'consumer', requests_per_second: 400, sync_mode: 'local', expose_headers: true },
    scope: 'proxy', proxy_id: 'proxy-orders-api', enabled: true,
    priority_override: null, trigger: null, api_spec_id: null,
    created_at: ago(2000), updated_at: ago(2000),
  },
  {
    id: 'plg-waf', namespace: 'ferrum', plugin_name: 'waf',
    config: { mode: 'enforce', paranoia_level: 1, include_default_rules: true },
    scope: 'global', proxy_id: null, enabled: true, priority_override: null,
    trigger: { when: { match: { path: { prefix: ['/orders'] } } } },
    api_spec_id: null, created_at: ago(1500), updated_at: ago(100),
  },
  {
    id: 'plg-ai-guard', namespace: 'ferrum', plugin_name: 'ai_prompt_shield',
    config: { action: 'reject', patterns: ['email', 'credit_card'] },
    scope: 'global', proxy_id: null, enabled: false, priority_override: 2000,
    trigger: null, api_spec_id: null, created_at: ago(300), updated_at: ago(300),
  },
  {
    id: 'plg-mcp-gateway', namespace: 'ferrum', plugin_name: 'mcp_gateway',
    labels: { 'provisioned-by': 'ferrum-nexus' },
    config: {
      mode: 'aggregate_router',
      endpoint: { path: '/mcp' },
      servers: {
        github: {
          upstream_url: 'https://mcp-github.internal.example.com/mcp',
          namespace: 'github', expose_tools: true,
        },
        orders: {
          namespace: 'orders',
          openapi: {
            operations: [
              { name: 'list_orders', method: 'GET', path: '/agents/orders', description: 'List recent orders.' },
              {
                name: 'cancel_order', method: 'DELETE', path: '/agents/orders/{order_id}',
                description: 'Cancel one order.',
                parameters: [{ name: 'order_id', in: 'path', required: true }],
              },
            ],
          },
        },
      },
      discovery: { on_new_tool: 'hide_until_configured' },
      policy: {
        default_action: 'deny',
        tools: {
          'github.search_issues': { action: 'allow' },
          'orders.list_orders': { action: 'allow', allowed_groups: ['support'] },
          'orders.cancel_order': { action: 'deny' },
        },
      },
    },
    scope: 'proxy', proxy_id: 'proxy-agent-tools', enabled: true,
    priority_override: null, trigger: null, api_spec_id: null,
    created_at: ago(900), updated_at: ago(60),
  },
  {
    id: 'plg-tool-calls', namespace: 'ferrum', plugin_name: 'rate_limiting',
    config: {
      limit_by: 'consumer', expose_headers: true,
      limits: [{ scope: 'default', requests_per_minute: 60 }],
      mcp_tool_calls: { endpoint_path: '/mcp' },
    },
    scope: 'proxy', proxy_id: 'proxy-agent-tools', enabled: true,
    priority_override: null, trigger: null, api_spec_id: null,
    created_at: ago(900), updated_at: ago(900),
  },
];

/**
 * What the demo's upstream MCP servers list, by server id. The mock's catalog
 * is built from these plus each `openapi` server's operations, with the
 * policy read from the stored `mcp_gateway` configuration, so a policy save
 * shows up in the next catalog read as it would once a real node reloads.
 */
export const MOCK_UPSTREAM_MCP_TOOLS = {
  github: [
    {
      name: 'search_issues', title: 'Search issues',
      description: 'Search issues across the organization.',
      annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
    {
      name: 'create_issue', title: 'Create issue',
      description: 'Open a new issue in a repository.',
      annotations: { destructiveHint: false, openWorldHint: true },
      inputSchema: { type: 'object', properties: { repo: { type: 'string' }, title: { type: 'string' } } },
    },
  ],
};
const MCP_CATALOG_REFRESHED_AT = ago(2);

const AVAILABLE_PLUGINS = [
  'access_control', 'adaptive_concurrency', 'a2a_gateway', 'ai_federation',
  'ai_prompt_compressor', 'ai_prompt_shield', 'ai_rate_limiter', 'ai_request_guard',
  'ai_response_guard', 'ai_semantic_cache', 'ai_semantic_firewall', 'ai_stream_router',
  'ai_token_metrics', 'ai_tool_governor', 'ai_transcript_audit', 'api_chargeback',
  'api_chargeback_sink', 'basic_auth', 'body_validator', 'bot_detection',
  'compression', 'correlation_id', 'cors', 'fault_injection', 'geo_restriction',
  'graphql', 'grpc_deadline', 'grpc_method_router', 'grpc_web', 'hmac_auth',
  'http_logging', 'ip_restriction', 'jwks_auth', 'jwt_auth', 'kafka_logging',
  'key_auth', 'ldap_auth', 'load_testing', 'loki_logging', 'mcp_gateway',
  'mesh_authz', 'mesh_outbound_registry', 'mesh_route_dispatch', 'mtls_auth',
  'oauth2_introspection', 'oidc_relying_party', 'opa', 'openapi_validator',
  'otel_tracing', 'prometheus_metrics', 'proxy_alerts', 'rate_limiting',
  'request_deduplication', 'request_mirror', 'request_size_limiting',
  'request_termination', 'request_transformer', 'response_caching',
  'response_mock', 'response_size_limiting', 'response_transformer',
  'security_headers', 'serverless_function', 'soap_ws_security', 'spec_expose',
  'spiffe_identity', 'sse', 'statsd_logging', 'stdout_logging',
  'tcp_connection_throttle', 'tcp_logging', 'transaction_debugger',
  'transaction_log_schema', 'udp_logging', 'udp_rate_limiting', 'waf',
  'workload_metrics', 'ws_frame_logging', 'ws_logging',
  'ws_message_size_limiting', 'ws_rate_limiting',
];

const managedTls = {
  certificates: [
    { id: 'edge-cert', name: 'Edge Certificate', kind: 'certificate', source_uri: 'managed://certificates/edge-cert', subject: 'CN=api.example.com', issuer: 'CN=Example Intermediate CA', sans: ['api.example.com'], not_before: ago(50000), not_after: new Date(Date.now() + 62 * 86400000).toISOString(), fingerprint_sha256: 'ab12cd34ef56', certificate_count: 2, byte_length: 4096, created_at: ago(50000), updated_at: ago(2000) },
  ],
  'ca-bundles': [
    { id: 'client-ca', name: 'Client CA Bundle', kind: 'ca_bundle', source_uri: 'managed://ca-bundles/client-ca', subject: 'CN=Example Client CA', certificate_count: 3, byte_length: 6144, created_at: ago(40000), updated_at: ago(40000) },
  ],
  crls: [], 'ocsp-responses': [], jwks: [
    { id: 'auth-jwks', name: 'Auth Server JWKS', kind: 'jwks', source_uri: 'managed://jwks/auth-jwks', byte_length: 2048, created_at: ago(10000), updated_at: ago(500) },
  ],
};

const acmeCerts = [
  { id: 'acme-edge', domains: ['edge.example.com'], directory_url: 'https://acme-v02.api.letsencrypt.org/directory', status: 'issued', source_uri: 'acme://certificates/acme-edge', subject: 'CN=edge.example.com', not_after: new Date(Date.now() + 21 * 86400000).toISOString(), issued_at: ago(80000), created_at: ago(80000), updated_at: ago(80000) },
];
const acmeOrders = [
  { id: 'order-renew-edge', certificate_id: 'acme-edge', domains: ['edge.example.com'], directory_url: 'https://acme-v02.api.letsencrypt.org/directory', status: 'pending_challenges', http01_challenges: [{ identifier: 'edge.example.com', token: 'tok123', key_authorization: 'tok123.abc', path: '/.well-known/acme-challenge/tok123' }], created_at: ago(10), updated_at: ago(5) },
];

const auditEvents = Array.from({ length: 24 }, (_, i) => ({
  id: randomUUID(),
  ts: ago(i * 47 + 3),
  actor: i % 3 === 0 ? 'ci-deployer' : 'admin@example.com',
  action: ['create', 'update', 'delete', 'update'][i % 4],
  resource_type: ['proxy', 'plugin_config', 'consumer', 'upstream'][i % 4],
  resource_id: ['proxy-orders-api', 'plg-rate-limit', 'consumer-mobile-app', 'upstream-orders'][i % 4],
  namespace: 'ferrum',
  source_address: '10.1.0.5',
  request_id: `req-${1000 + i}`,
  outcome: i % 7 === 6 ? 'denied' : 'success',
  diff: { changed: { enabled: { from: false, to: true } } },
}));

// Mirror the real gateway: the spec summary title comes from the document's
// info.title, not a hardcoded placeholder.
function extractSpecTitle(doc) {
  try {
    if (doc.trimStart().startsWith('{')) {
      const title = JSON.parse(doc)?.info?.title;
      if (title) return String(title);
    } else {
      const m = doc.match(YAML_TITLE_PATTERN);
      if (m) return m[1];
    }
  } catch {
    // fall through to placeholder
  }
  return 'Imported Spec';
}

const apiSpecs = [
  {
    id: 'spec-orders', proxy_id: 'proxy-orders-api', namespace: 'ferrum',
    spec_version: '3.1.0', spec_format: 'yaml', title: 'Orders API',
    info_version: '2.4.0', description: 'Order management API', contact_name: null,
    contact_email: 'api@example.com', license_name: 'Apache-2.0',
    license_identifier: 'Apache-2.0', tags: ['orders', 'commerce'],
    server_urls: ['https://api.example.com/orders'], operation_count: 14,
    uncompressed_size: 48213, content_hash: 'deadbeef01', content_encoding: 'gzip',
    created_at: ago(20000), updated_at: ago(120),
  },
];
const specDocuments = {
  'spec-orders': `openapi: 3.1.0\ninfo:\n  title: Orders API\n  version: 2.4.0\nx-ferrum-proxy:\n  listen_path: /orders\n  backend_scheme: https\n  backend_host: orders.internal\n  backend_port: 8443\npaths:\n  /orders:\n    get:\n      summary: List orders\n      responses:\n        "200":\n          description: OK\n`,
};

const trustBundle = {
  id: 'ferrum', namespace: 'ferrum', trust_domain: 'prod.example.com',
  bundle: {
    local: { trust_domain: 'prod.example.com', x509_authorities: ['MIIB...'], jwt_authorities: [{ key_id: 'kid-1', public_key_pem: '-----BEGIN PUBLIC KEY-----...' }], refresh_hint_seconds: 300 },
    federated: [{ trust_domain: 'partner.example.org', x509_authorities: ['MIIC...'] }],
  },
  revision: 7, updated_by: 'admin@example.com', created_at: ago(30000), updated_at: ago(500),
};

/* ---------------- Namespace registry ---------------- */

const PROTECTED_NAMESPACE = 'ferrum';
const NAMESPACE_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const namespaceRegistry = new Map([
  ['ferrum', { name: 'ferrum', description: 'Default namespace', created_at: ago(90000), updated_at: ago(90000) }],
  ['staging', { name: 'staging', created_at: ago(45000), updated_at: ago(45000) }],
]);

function namespaceHasResources(name) {
  return [...proxies, ...consumers, ...pluginConfigs, ...upstreams, ...apiSpecs]
    .some((r) => r.namespace === name);
}

// Written here rather than imported from `shared/namespace.js`, so the mock
// stays an independent stand-in for Edge rather than an echo of the BFF.
const NAMESPACE_DESCRIPTION_SPACE = /^\p{White_Space}$/u;

/**
 * Trim a description as Edge does (Rust `str::trim`): Unicode `White_Space`,
 * so NEXT LINE (U+0085) is trimmed and the BOM (U+FEFF) is not. JS `trim()`
 * differs on both. Every `White_Space` character is in the BMP.
 */
export function normalizeNamespaceDescription(description) {
  if (typeof description !== 'string') return '';
  let start = 0;
  let end = description.length;
  while (start < end && NAMESPACE_DESCRIPTION_SPACE.test(description[start])) start += 1;
  while (end > start && NAMESPACE_DESCRIPTION_SPACE.test(description[end - 1])) end -= 1;
  return description.slice(start, end);
}

/**
 * Edge's namespace body rules. A description is limited to 1024 Unicode scalar
 * values counted **after** trimming, and a lone surrogate is not a scalar
 * value, so Edge refuses it.
 */
export function validateNamespaceBody(body, nameRequired) {
  const hasName = body.name !== undefined;
  if (nameRequired && !hasName) return 'name is required';
  if (hasName && (typeof body.name !== 'string' || body.name.length > 254 || !NAMESPACE_NAME_PATTERN.test(body.name))) {
    return 'name must match ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ and be at most 254 characters';
  }
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== 'string') return 'description must be a string or null';
    if (!body.description.isWellFormed()) return 'description must be valid Unicode';
    if ([...normalizeNamespaceDescription(body.description)].length > 1024) {
      return 'description must be at most 1024 characters';
    }
  }
  return null;
}

/* ---------------- Helpers ---------------- */

function paginate(items, url) {
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const limit = Number(url.searchParams.get('limit') ?? 100) || 100;
  return {
    data: items.slice(offset, offset + limit),
    pagination: { offset, limit, total: items.length },
  };
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
  });
}

const AUTH_MODES = ['single', 'multi'];
const PLUGIN_SCOPES = ['global', 'proxy', 'proxy_group'];
// Field order matches ferrum-edge `PluginConfig` (`#[serde(deny_unknown_fields)]`).
const PLUGIN_CONFIG_FIELDS = [
  'labels', 'id', 'plugin_name', 'namespace', 'config', 'scope', 'proxy_id',
  'enabled', 'priority_override', 'trigger', 'api_spec_id', 'created_at', 'updated_at',
];
const PROVISIONED_BY_LABEL = 'provisioned-by';

function invalidBody(message) {
  return { error: `Invalid body: ${message}` };
}

function variantLabel(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Edge `AuthMode`: only `single` | `multi`. Omitted defaults to `single`. */
export function validateProxyWrite(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (!Object.hasOwn(body, 'auth_mode')) return null;
  if (AUTH_MODES.includes(body.auth_mode)) return null;
  return invalidBody(
    `unknown variant \`${variantLabel(body.auth_mode)}\`, expected \`single\` or \`multi\``,
  );
}

/**
 * The `subsets[].traffic_policy` fields Edge projects from a mesh
 * DestinationRule and refuses on an operator write. The mock reads Foundry's
 * own list (`src/api/subsetTrafficPolicy.ts`), which
 * `scripts/subset-traffic-policy-drift.mjs` checks against the `readOnly`
 * properties of `SubsetTrafficPolicy` in the pinned Edge `openapi.yaml`, so
 * the mock and the editor cannot disagree.
 */
export const MESH_PROJECTED_SUBSET_POLICY_FIELDS = SUBSET_TRAFFIC_POLICY_SERVER_OWNED;

/**
 * The first mesh-projected field an upstream write sets, as Edge names it, or
 * `null`. Like Edge, a field that is absent, `null` or empty is not set.
 */
function meshProjectedUpstreamField(body) {
  if (!body || typeof body !== 'object') return null;
  const nonEmpty = (value) => value != null && typeof value === 'object' && Object.keys(value).length > 0;
  if (nonEmpty(body.port_overrides)) return 'port_overrides';
  if (body.source_locality != null) return 'source_locality';
  if (nonEmpty(body.source_labels)) return 'source_labels';
  if (body.locality_lb_strict === true) return 'locality_lb_strict';
  if (body.locality_lb_setting != null) return 'locality_lb_setting';
  for (const [index, subset] of (Array.isArray(body.subsets) ? body.subsets : []).entries()) {
    const policy = subset?.traffic_policy;
    if (!policy || typeof policy !== 'object') continue;
    const field = MESH_PROJECTED_SUBSET_POLICY_FIELDS.find((name) => policy[name] != null);
    if (field) return `subsets[${index}].traffic_policy.${field}`;
  }
  return null;
}

/**
 * Edge v0.9.7 refuses an active health check whose `http_path` does not start
 * with `/` (a path such as `@169.254.169.254/` was spliced after `host:port`
 * and probed another host) and a `udp_probe_payload` that is not even-length
 * hex (ferrum-edge#5683, #5688).
 */
export function validateUpstreamWrite(body) {
  const projected = meshProjectedUpstreamField(body);
  if (projected) {
    return { error: `${projected} is projected from a mesh DestinationRule and cannot be set directly via the admin API` };
  }
  const active = body?.health_checks?.active;
  if (!active || typeof active !== 'object') return null;
  if (active.http_path !== undefined
    && (typeof active.http_path !== 'string' || !active.http_path.startsWith('/'))) {
    return { error: '`health_checks.active.http_path` must start with a slash' };
  }
  if (active.udp_probe_payload != null
    && (typeof active.udp_probe_payload !== 'string'
      || !HEX_BYTES_PATTERN.test(active.udp_probe_payload))) {
    return { error: '`health_checks.active.udp_probe_payload` must be an even-length hex string' };
  }
  return null;
}

/** The identifier rule every resource id, and the `proxy_id` list filter, follows. */
const RESOURCE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

/**
 * `GET /plugins/config?proxy_id=` (Edge v0.9.7, ferrum-edge#5726): exact match
 * on `proxy_id`, paginated over the filtered set; an unknown id is an empty
 * page and an invalid one is `400`. Returns `{ rows }` or `{ refusal }`.
 */
export function filterPluginConfigList(rows, url) {
  if (!url.searchParams.has('proxy_id')) return { rows };
  const proxyId = url.searchParams.get('proxy_id');
  if (proxyId.length > 254 || !RESOURCE_ID.test(proxyId)) {
    return { refusal: [400, { error: `Invalid proxy_id '${proxyId}'` }] };
  }
  return { rows: rows.filter((row) => row.proxy_id === proxyId) };
}

/** Edge `PluginConfigCreate` / `PluginConfigReplace` wire contract. */
export function validatePluginConfigWrite(body, method) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return invalidBody('invalid type: expected a JSON object');
  }
  for (const key of Object.keys(body)) {
    if (!PLUGIN_CONFIG_FIELDS.includes(key)) {
      const expected = PLUGIN_CONFIG_FIELDS.map((name) => `\`${name}\``).join(', ');
      return invalidBody(`unknown field \`${key}\`, expected one of ${expected}`);
    }
  }
  if (!Object.hasOwn(body, 'plugin_name')) {
    return invalidBody('missing field `plugin_name`');
  }
  if (!Object.hasOwn(body, 'scope')) {
    return invalidBody('missing field `scope`');
  }
  if (typeof body.plugin_name !== 'string') {
    return invalidBody('invalid type: expected a string');
  }
  if (!PLUGIN_SCOPES.includes(body.scope)) {
    return invalidBody(
      `unknown variant \`${variantLabel(body.scope)}\`, expected one of \`global\`, \`proxy\`, \`proxy_group\``,
    );
  }
  // Edge rejects PUT before serde when `enabled` is omitted (`validate_raw_body`).
  if (method === 'PUT' && !Object.hasOwn(body, 'enabled')) {
    return {
      error: "PUT is a full replace: 'enabled' is required (openapi.yaml declares it required). Send the field explicitly.",
    };
  }
  if (body.plugin_name === 'mcp_gateway') return validateMcpGatewayPolicy(body.config);
  return null;
}

const MCP_TOOL_ACTIONS = ['allow', 'deny', 'hide_from_discovery'];
const MCP_DISCOVERY_BEHAVIORS = ['allow', 'hide_until_configured'];
const MCP_INITIALIZE_STRATEGIES = ['lazy', 'passthrough'];

function isObjectValue(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The spellings Ferrum Edge main removed from `mcp_gateway` (ferrum-edge#7136,
 * #7114): `discovery.hide_denied_items` is an unknown key
 * (`policy.hide_denied_tools` is the only switch), `discovery.on_new_tool` /
 * `on_schema_change` accept only `allow` or `hide_until_configured`, and
 * `sessions.initialize_upstreams` / `servers.<id>.initialize_strategy` only
 * `lazy` or `passthrough`. Edge's own wording is not reproduced; the status is.
 */
function retiredMcpGatewaySpelling(config) {
  const discovery = config?.discovery;
  if (isObjectValue(discovery)) {
    if (Object.hasOwn(discovery, 'hide_denied_items')) return 'discovery: unknown key hide_denied_items';
    for (const key of ['on_new_tool', 'on_schema_change']) {
      if (discovery[key] != null && !MCP_DISCOVERY_BEHAVIORS.includes(discovery[key])) {
        return `discovery.${key} must be allow or hide_until_configured`;
      }
    }
  }
  const initialize = config?.sessions?.initialize_upstreams;
  if (initialize != null && !MCP_INITIALIZE_STRATEGIES.includes(initialize)) {
    return 'sessions.initialize_upstreams must be lazy or passthrough';
  }
  if (isObjectValue(config?.servers)) {
    for (const [id, server] of Object.entries(config.servers)) {
      const strategy = server?.initialize_strategy;
      if (strategy != null && !MCP_INITIALIZE_STRATEGIES.includes(strategy)) {
        return `servers.${id}.initialize_strategy must be lazy or passthrough`;
      }
    }
  }
  return null;
}

/**
 * The `policy.tools` rules Ferrum Edge v0.9.9 applies to an `mcp_gateway`
 * configuration (`McpGatewayConfig` schema plus plugin load): a closed entry
 * with a known action, groups only on `allow`, never empty, never naming a
 * group in both lists, and catalog policy only in `aggregate_router`. The
 * spellings Edge main removed are refused first (`retiredMcpGatewaySpelling`).
 * Edge's own wording is not reproduced; the status is.
 */
export function validateMcpGatewayPolicy(config) {
  const refuse = (message) => ({ error: `Invalid mcp_gateway config: ${message}` });
  const retired = retiredMcpGatewaySpelling(config);
  if (retired) return refuse(retired);
  const tools = config?.policy?.tools;
  if (tools == null) return null;
  if (config.mode !== 'aggregate_router') {
    return refuse('policy.tools requires mode aggregate_router');
  }
  if (typeof tools !== 'object' || Array.isArray(tools)) return refuse('policy.tools must be an object');
  for (const [name, entry] of Object.entries(tools)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return refuse(`policy.tools.${name} must be an object`);
    }
    const unknown = Object.keys(entry).find((key) => !['action', 'allowed_groups', 'denied_groups'].includes(key));
    if (unknown) return refuse(`policy.tools.${name} has unknown field \`${unknown}\``);
    if (!MCP_TOOL_ACTIONS.includes(entry.action)) {
      return refuse(`policy.tools.${name}.action must be one of ${MCP_TOOL_ACTIONS.join(', ')}`);
    }
    for (const key of ['allowed_groups', 'denied_groups']) {
      const groups = entry[key];
      if (groups == null) continue;
      if (entry.action !== 'allow') return refuse(`policy.tools.${name}.${key} requires action allow`);
      if (!Array.isArray(groups) || groups.length === 0) {
        return refuse(`policy.tools.${name}.${key} must be a non-empty array`);
      }
      if (groups.some((group) => typeof group !== 'string' || group.trim() === '')) {
        return refuse(`policy.tools.${name}.${key} entries must be non-blank strings`);
      }
    }
    const overlap = (entry.allowed_groups ?? []).find((group) => (entry.denied_groups ?? []).includes(group));
    if (overlap !== undefined) return refuse(`policy.tools.${name} names group '${overlap}' as both allowed and denied`);
  }
  return null;
}

/** Edge `provisioner()`: first `X-Ferrum-Provisioned-By` value, trimmed. */
export function provisionerFromHeaders(headers) {
  const raw = headers?.['x-ferrum-provisioned-by'];
  if (raw == null) return null;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Edge `stamp()`: fill absent `provisioned-by`; keep an explicit body value. */
export function stampProvisionedBy(labels, provisioner) {
  if (provisioner && !Object.hasOwn(labels, PROVISIONED_BY_LABEL)) {
    labels[PROVISIONED_BY_LABEL] = provisioner;
  }
  return labels;
}

function cloneLabels(body) {
  const source = body?.labels;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
  return { ...source };
}

function omitEmptyLabels(item) {
  if (
    item.labels &&
    typeof item.labels === 'object' &&
    !Array.isArray(item.labels) &&
    Object.keys(item.labels).length === 0
  ) {
    delete item.labels;
  }
  return item;
}

function applyCreateLabels(body, provisioner) {
  const labels = stampProvisionedBy(cloneLabels(body), provisioner);
  if (Object.keys(labels).length === 0) {
    if (body && Object.hasOwn(body, 'labels')) {
      const next = { ...body };
      delete next.labels;
      return next;
    }
    return body;
  }
  return { ...body, labels };
}

/* ---------------- Conditional writes (ferrum-edge#5661) ---------------- */

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

/**
 * The strong `ETag` Edge issues on `GET /proxies|upstreams|consumers|
 * plugins/config/{id}`: a MAC over the key-sorted full stored resource, bound
 * to its kind, namespace, and id, with proxy plugin associations compared
 * order-independently. Edge keys it with a subkey of the admin JWT secret;
 * the mock needs no secrecy and uses a plain digest of the same input.
 */
export function resourceEtag(kind, item) {
  const representation = kind === 'proxies' && Array.isArray(item.plugins)
    ? { ...item, plugins: [...item.plugins].sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b))) }
    : item;
  const digest = createHash('sha256')
    .update(`${kind}\0${item.namespace ?? 'ferrum'}\0${item.id}\0${canonicalJson(representation)}`)
    .digest('hex')
    .slice(0, 32);
  return `"${digest}"`;
}

/**
 * Parse an `If-Match` list: `1#entity-tag` separated by commas with optional
 * whitespace. A comma may appear inside a quoted tag, so this tokenizes rather
 * than splitting. Returns the members verbatim, or `null` when malformed.
 */
function parseEntityTags(value) {
  const member = /[ \t]*((?:W\/)?"[\x21\x23-\x7e\x80-\xff]*")[ \t]*(,|$)/y;
  const tags = [];
  while (member.lastIndex < value.length) {
    const start = member.lastIndex;
    const match = member.exec(value);
    if (!match || match.index !== start) return null;
    tags.push(match[1]);
    if (match[2] === '') break;
  }
  return tags.length > 0 && member.lastIndex === value.length ? tags : null;
}

/**
 * Evaluate `If-Match` the way Edge does: `*` requires only existence, a list
 * matches if any member does, comparison is strong (a weak `W/"…"` member
 * never matches), and a malformed or empty header is `400` — never treated as
 * absent. Returns `null` to proceed, or `[status, body]` to refuse.
 */
export function evaluateIfMatch(header, currentTag) {
  if (header === undefined) return null;
  const value = header.trim();
  if (value === '*') return null;
  const members = parseEntityTags(value);
  if (!members) return [400, { error: 'Malformed If-Match header' }];
  return members.includes(currentTag)
    ? null
    : [412, { error: 'Precondition Failed: the resource changed since the supplied ETag was issued' }];
}

/**
 * Edge's `DELETE /plugins/config/{id}` removes the configuration from every
 * proxy in the same namespace that lists it, in the same transaction, and
 * advances those proxies' `updated_at` (and so their tags). Call it only after
 * the delete itself succeeded.
 */
const MOCK_RESOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Edge's association precondition on `PUT`/`DELETE /plugins/config/{id}`
 * (forge-ops #569): the required `expected_proxy_ids` query parameter names
 * every proxy the caller expects to reference the configuration. Parsing
 * (absent/repeated/malformed → `400`) happens before the `404`, like Edge's
 * query parse; the set comparison runs after `If-Match`. Returns
 * `{ expected }`, `{ refusal: [status, body] }`, from the two stages.
 */
export function parseExpectedProxyIds(url) {
  const values = url.searchParams.getAll('expected_proxy_ids');
  if (values.length === 0) {
    return { refusal: [400, { error: 'expected_proxy_ids query parameter is required: list every proxy that may reference this plugin config (empty value expects none)' }] };
  }
  if (values.length > 1) {
    return { refusal: [400, { error: 'expected_proxy_ids must not be supplied more than once' }] };
  }
  const expected = new Set();
  if (values[0] !== '') {
    for (const entry of values[0].split(',')) {
      if (entry.length > 254 || !MOCK_RESOURCE_ID.test(entry)) {
        return { refusal: [400, { error: `expected_proxy_ids: invalid resource ID '${entry}'` }] };
      }
      if (expected.has(entry)) {
        return { refusal: [400, { error: `expected_proxy_ids lists proxy '${entry}' more than once` }] };
      }
      expected.add(entry);
    }
  }
  return { expected };
}

export function associationPreconditionRefusal(proxies, ns, id, expected, kept) {
  const unexpected = proxies
    .filter((proxy) => (proxy.namespace ?? 'ferrum') === ns && Array.isArray(proxy.plugins)
      && proxy.plugins.some((association) => association.plugin_config_id === id))
    .map((proxy) => proxy.id)
    .filter((proxyId) => proxyId !== kept && !expected.has(proxyId))
    .sort();
  if (unexpected.length === 0) return null;
  return [412, { error: `plugin config '${id}' is referenced by proxies outside expected_proxy_ids: ${unexpected.join(', ')}; re-read the namespace and retry with the current referencing set` }];
}

export function detachDeletedPluginConfig(proxies, ns, id) {
  for (const proxy of proxies) {
    if ((proxy.namespace ?? 'ferrum') !== ns || !Array.isArray(proxy.plugins)) continue;
    if (!proxy.plugins.some((association) => association.plugin_config_id === id)) continue;
    proxy.plugins = proxy.plugins.filter((association) => association.plugin_config_id !== id);
    proxy.updated_at = now();
  }
}

/** Item paths whose `PUT`/`DELETE` evaluate `If-Match`; everywhere else it is `400`. */
export const IF_MATCH_ROUTES = [
  /^\/proxies\/[^/]+$/,
  /^\/upstreams\/[^/]+$/,
  /^\/consumers\/[^/]+$/,
  /^\/plugins\/config\/[^/]+$/,
  /^\/admin\/tls\/(certificates|ca-bundles|crls|ocsp-responses|jwks)\/[^/]+$/,
];

// The consumer credential endpoints take the consumer's tag
// (ferrum-edge#7393): `PUT`/`POST`/`DELETE` per type, and the indexed `DELETE`.
const CREDENTIAL_TYPE_ROUTE = /^\/consumers\/[^/]+\/credentials\/[^/]+$/;
const CREDENTIAL_INDEX_ROUTE = /^\/consumers\/[^/]+\/credentials\/[^/]+\/[^/]+$/;

export function ifMatchRouteRefusal(method, path, header) {
  if (header === undefined || method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  if ((method === 'PUT' || method === 'DELETE') && IF_MATCH_ROUTES.some((route) => route.test(path))) return null;
  if (['PUT', 'POST', 'DELETE'].includes(method) && CREDENTIAL_TYPE_ROUTE.test(path)) return null;
  if (method === 'DELETE' && CREDENTIAL_INDEX_ROUTE.test(path)) return null;
  return [400, { error: `If-Match is not supported on ${method} ${path}` }];
}

/**
 * A consumer credential endpoint write, as Edge evaluates it
 * (ferrum-edge#7393): `If-Match` is compared with the consumer's own tag
 * before anything changes, and an indexed `DELETE` removes exactly that
 * position, so a selection made from an older read is refused with `412`
 * instead of removing whatever moved into its place. Other credential writes
 * keep the mock's echo of the consumer. Returns `[status, body]`.
 */
/** Edge reads and writes an item only in the request's namespace. */
const inNamespace = (item, ns) => (item.namespace ?? 'ferrum') === ns;

/**
 * The consumer a credential route addresses: the id in the request's
 * namespace only, so a revoke under another `X-Ferrum-Namespace` is a `404`
 * and never touches this consumer (review sol F1 on #713).
 */
export function findConsumerInNamespace(list, id, ns) {
  return list.find((consumer) => consumer.id === id && inNamespace(consumer, ns));
}

export function credentialWrite(consumer, method, credType, index, ifMatch) {
  const refusal = evaluateIfMatch(ifMatch, resourceEtag('consumers', consumer));
  if (refusal) return refusal;
  if (method === 'DELETE' && index !== undefined) {
    const entries = consumer.credentials?.[credType];
    const position = Number(index);
    if (!Array.isArray(entries) || position >= entries.length) {
      return [404, { error: `Credential index ${position} out of range` }];
    }
    entries.splice(position, 1);
    if (entries.length === 0) delete consumer.credentials[credType];
    consumer.updated_at = now();
    return [200, consumer];
  }
  if (method === 'DELETE') return [204, null];
  return [200, consumer];
}

/**
 * `precondition.kind` is the collection name and `precondition.ifMatch` the raw
 * request header; without a `kind` no tag is issued or evaluated. A third
 * tuple member carries response headers (the `ETag` on an item `GET`).
 */
export function crud(list, url, method, id, body, defaults = {}, ns = 'ferrum', validate, provisioner, precondition = {}) {
  const { kind, ifMatch, proxies } = precondition;
  // The real gateway isolates resources per namespace; list responses must
  // reflect that or namespace occupancy counts are meaningless.
  if (method === 'GET' && !id) {
    const rows = list.filter((x) => (x.namespace ?? 'ferrum') === ns);
    const filtered = kind === 'plugins/config' ? filterPluginConfigList(rows, url) : { rows };
    if (filtered.refusal) return filtered.refusal;
    return [200, paginate(filtered.rows, url)];
  }
  if (method === 'GET') {
    const item = list.find((x) => x.id === id && inNamespace(x, ns));
    if (!item) return [404, { error: 'not found' }];
    return kind ? [200, item, { etag: resourceEtag(kind, item) }] : [200, item];
  }
  // RFC 9110 §13.2.1: a request that would be 404 without the precondition is
  // still 404; otherwise the precondition is evaluated before anything else.
  if (id && (method === 'PUT' || method === 'DELETE')) {
    // The association precondition's query parse precedes the 404, as on
    // Edge; its set comparison follows If-Match.
    let expectedProxyIds;
    if (kind === 'plugins/config') {
      const parsed = parseExpectedProxyIds(url);
      if (parsed.refusal) return parsed.refusal;
      expectedProxyIds = parsed.expected;
    }
    const existing = list.find((x) => x.id === id && inNamespace(x, ns));
    if (!existing) return [404, { error: 'not found' }];
    const refusal = kind ? evaluateIfMatch(ifMatch, resourceEtag(kind, existing)) : null;
    if (refusal) return refusal;
    if (kind === 'plugins/config' && proxies) {
      const kept = method === 'PUT' && (body?.scope ?? existing.scope) === 'proxy'
        ? (body?.proxy_id ?? existing.proxy_id)
        : undefined;
      const associationRefusal = associationPreconditionRefusal(proxies, ns, id, expectedProxyIds, kept);
      if (associationRefusal) return associationRefusal;
    }
  }
  if (method === 'POST' || method === 'PUT') {
    const rejection = validate?.(body, method);
    if (rejection) return [400, rejection];
  }
  if (method === 'POST') {
    // Edge stamps the header on Create only (`handle_create` → `stamp`).
    const attributed = applyCreateLabels(body, provisioner);
    const item = omitEmptyLabels({
      id: randomUUID(), namespace: ns, ...defaults, ...attributed, created_at: now(), updated_at: now(),
    });
    list.push(item);
    return [201, item];
  }
  if (method === 'PUT') {
    const index = list.findIndex((x) => x.id === id && inNamespace(x, ns));
    if (index < 0) return [404, { error: 'not found' }];
    // Edge PUT does not stamp the header (`handle_update` passes provisioner None).
    // Absent `labels` preserves the stored map; a supplied map replaces it; `{}` clears.
    list[index] = omitEmptyLabels({ ...list[index], ...body, id, updated_at: now() });
    return [200, list[index]];
  }
  if (method === 'DELETE') {
    const index = list.findIndex((x) => x.id === id && inNamespace(x, ns));
    if (index < 0) return [404, { error: 'not found' }];
    list.splice(index, 1);
    return [204, null];
  }
  return [405, { error: 'method not allowed' }];
}

/* ---------------- Static payloads ---------------- */

/**
 * Modes that report `read_only: true` unconditionally, so every admin mutation
 * behind Ferrum Edge's read-only gate is refused with `403`. Their
 * configuration is owned by a file, the control plane, mesh policy sources, or
 * the node agent. A node agent with `FERRUM_NODE_AGENT_ADMIN_ENABLED=true`
 * serves the full admin router with no database, cached configuration or
 * proxy state; `nodeAgentResponse()` reproduces the answers that follow.
 */
export const READ_ONLY_GATEWAY_MODES = new Set(['file', 'dp', 'mesh', 'node_agent']);

/**
 * Paths whose non-GET methods reach a store behind the read-only gate.
 *
 * Two upstream gates land here. `/proxies` … `/restore` go through
 * `AdminState::admit_write` (observable as `admin_writes_enabled`), while
 * `/admin/tls/*` goes through `admit_non_config_db_write`, which applies the
 * read-only gate to the independent managed TLS/ACME stores without the
 * config-DB failover gate. Both are refused identically in a read-only mode.
 */
const READ_ONLY_GATED_PATHS = [
  /^\/proxies(\/|$)/, /^\/consumers(\/|$)/, /^\/plugins\/config(\/|$)/,
  /^\/upstreams(\/|$)/, /^\/api-specs(\/|$)/, /^\/namespaces(\/|$)/,
  /^\/gateway-trust-bundles(\/|$)/, /^\/batch$/, /^\/restore$/,
  /^\/admin\/tls\//,
];

/**
 * Operational actions admitted by `admit_audited_operation`, which deliberately
 * does not apply the read-only gate. TLS rotate and validate persist no store
 * row and stay available in every read-only mode.
 */
const OPERATIONAL_ACTION_PATHS = [
  /^\/admin\/tls\/rotate(\/|$)/, /^\/admin\/tls\/validate$/,
];

/** The read-only-mode refusal Ferrum Edge returns for a gated mutation. */
export function readOnlyModeRefusal(mode, method, path) {
  if (!READ_ONLY_GATEWAY_MODES.has(mode)) return null;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  if (OPERATIONAL_ACTION_PATHS.some((pattern) => pattern.test(path))) return null;
  if (!READ_ONLY_GATED_PATHS.some((pattern) => pattern.test(path))) return null;
  return [403, { error: 'Admin API is in read-only mode' }];
}

/** Edge's TLS rotation surface aliases (`requested_surfaces`, tls_management.rs). */
const TLS_ROTATE_SURFACES = new Map([
  ['frontend', 'proxy_https'], ['proxy_https', 'proxy_https'],
  ['backend', 'backend_tls'], ['backend_tls', 'backend_tls'],
  ['admin', 'admin_https'], ['admin_https', 'admin_https'],
  ['dtls', 'dtls'], ['frontend_dtls', 'dtls'],
  ['db', 'database_tls'], ['database', 'database_tls'], ['database_tls', 'database_tls'],
  ['cp_grpc', 'cp_grpc'], ['cp_grpc_tls', 'cp_grpc'],
  ['dp_grpc', 'dp_grpc'], ['dp_grpc_tls', 'dp_grpc'],
]);

/** Configuration reads served by `handle_list`/`handle_get` (crud.rs). */
const NODE_AGENT_CONFIG_READ_PATHS = [
  /^\/proxies(\/[^/]+)?$/, /^\/consumers(\/[^/]+)?$/,
  /^\/upstreams(\/[^/]+)?$/, /^\/plugins\/config(\/[^/]+)?$/,
  /^\/gateway-trust-bundles(\/[^/]+)?$/,
];

/**
 * The answers of a node agent's admin API (Edge `src/modes/node_agent.rs`
 * builds `AdminState` with `db`, `cached_config` and `proxy_state` all `None`)
 * where they differ from the generic read-only gateway, or `null`. Checked
 * before the read-only gate, because `POST /restore` reports the missing
 * database first (`require_db` precedes `admit_write`).
 */
export function nodeAgentResponse(method, path) {
  if (path === '/restore' && method === 'POST') return [503, { error: 'No database' }];
  if (method === 'GET' && path === '/backup') {
    return [503, { error: 'No database configured and no cached config available' }];
  }
  if (method === 'GET' && NODE_AGENT_CONFIG_READ_PATHS.some((pattern) => pattern.test(path))) {
    return [503, { error: 'No database and no cached config available' }];
  }
  // `handle_gateway_trust_status` answers before reading any snapshot.
  if (method === 'GET' && path === '/gateway-trust/status') return [503, { error: 'No database' }];
  if (method === 'GET' && /^\/api-specs(\/|$)/.test(path)) {
    return [503, { error: 'No database configured' }];
  }
  const rotate = method === 'POST' ? path.match(TLS_ROTATE_PATH_PATTERN) : null;
  if (rotate) {
    const surface = rotate[1];
    if (surface === 'all') {
      return [404, {
        error: 'No active TLS source reload watchers are registered and gateway SVID sources are not configured',
        available_surfaces: [],
      }];
    }
    if (surface === 'svid' || surface === 'gateway_svid') {
      return [404, { error: 'proxy state is unavailable in this mode; gateway SVID cannot be reloaded' }];
    }
    const normalized = TLS_ROTATE_SURFACES.get(surface);
    if (!normalized) {
      return [400, {
        error: `unsupported TLS rotation surface '${surface}'; use proxy_https, backend_tls, admin_https, dtls, database_tls, cp_grpc, dp_grpc, svid, or all`,
      }];
    }
    return [404, {
      error: `No active TLS source reload watcher is registered for surface '${surface}'`,
      requested_surface: surface,
      normalized_surface: normalized,
      available_surfaces: [],
    }];
  }
  return null;
}

const health = {
  status: 'ok', ready: true, admin_writes_enabled: true, timestamp: now(),
  mode: 'database',
  database: { status: 'connected', type: 'sqlite', pool: { size: 5, idle: 4, active: 1, max_connections: 10 } },
  fips: { mode: 'off', enforcing: false, build_capable: false, build_profile: 'crypto-ring', provider: 'ring', module_self_test_passed: false, provider_algorithms_approved: false, certified: false, boundary_documentation: 'docs/fips.md' },
  cached_config: { available: true, loaded_at: ago(2), proxy_count: proxies.length, consumer_count: consumers.length },
  gateway_listeners: { config_generation: 1, desired_listeners: 0, active_listeners: 0, failed_ports: 0, active_failures: 0, retained_failures: 0, truncated: false, overflowed: false, active_by_category: [], failures: [] },
  database_polling: { status: 'ok', consecutive_identical_rejections: 0, current_backoff_bucket: 'none', current_backoff_seconds: 0, last_poll_completed_at: now() },
  logging: { stdout: null, stderr: null },
  log_sink_record_loss: { dropped_total: 0, accepted_total: 0, dropped_by_plugin: {} },
  jwks_trust: { fresh: 0, grace: 0, expired: 0, max_age_seconds: { fresh: 0, grace: 0, expired: 0 } },
  kafka_logging: [], ai_transcript_audit: [],
  // Ordinary audit collection is off by default upstream. The demo's existing
  // records remain readable; absence of new records must not imply no writes.
};

/** Health snapshot for `mode`; file mode has no configured database. */
export function buildHealth(mode, base = health) {
  const readOnly = READ_ONLY_GATEWAY_MODES.has(mode);
  const snapshot = { ...base, mode, admin_writes_enabled: !readOnly };
  if (mode === 'file') delete snapshot.database;
  // A node agent has neither a database nor a cached configuration. Edge's
  // detailed tier still emits `cached_config`, as `{ available: false }`, when
  // there is no cached configuration (`src/admin/mod.rs`, health handler).
  if (mode === 'node_agent') {
    delete snapshot.database;
    snapshot.cached_config = { available: false };
  }
  if (!['database', 'cp'].includes(mode)) delete snapshot.database_polling;
  if (!['database', 'file', 'dp'].includes(mode)) delete snapshot.gateway_listeners;
  snapshot.namespace = {
    active: ['cp', 'node_agent'].includes(mode) ? null : 'ferrum',
    serving_scope: mode === 'cp' ? 'control-plane' : mode === 'node_agent' ? 'no-data-plane' : 'single-namespace-data-plane',
    data_plane_single_namespace: !['cp', 'node_agent'].includes(mode),
  };
  return snapshot;
}

const modeHealth = buildHealth(GATEWAY_MODE);

/** Demo uptime the mock reports at startup. */
const MOCK_UPTIME_OFFSET_SECONDS = 86423;
const MOCK_STARTED_AT_MS = performance.now();

/**
 * Process uptime as Edge reports it: whole seconds that advance with the
 * monotonic clock. Foundry's request-rate sampler refuses a pair of samples
 * whose uptime did not advance with the time between them (a replaced
 * process), so a constant uptime would keep every rate at "Collecting".
 */
export function mockUptimeSeconds(elapsedMs = performance.now() - MOCK_STARTED_AT_MS) {
  return MOCK_UPTIME_OFFSET_SECONDS + Math.floor(elapsedMs / 1000);
}

/** The proxy-backed `/admin/metrics` payload, `elapsedMs` after mock startup. */
export const adminMetricsPayload = (elapsedMs) => ({
  gateway: {
    mode: 'database', ferrum_version: '1.4.2', uptime_seconds: mockUptimeSeconds(elapsedMs),
    total_requests: 1523401, requests_per_second: 118,
    status_codes_total: { 200: 1420031, 201: 52011, 404: 21892, 429: 3312, 500: 1204, 502: 240 },
    status_codes_per_second: { 200: 104, 201: 6, 404: 5, 429: 2, 500: 1 },
    metrics_window_seconds: 30, config_last_updated_at: ago(12),
    config_source_status: 'online', proxy_count: proxies.length,
    consumer_count: consumers.length, upstream_count: upstreams.length,
    plugin_config_count: pluginConfigs.length,
  },
  connection_pools: {
    http: { total_pools: 3, max_idle_per_host: 32, idle_timeout_seconds: 90, entries_per_host: { 'orders.internal:8443:tls': 12, 'mqtt.internal:8883:tls': 2 } },
    grpc: { total_connections: 4 }, http2: { total_connections: 9 }, http3: { total_connections: 2 },
  },
  circuit_breakers: [
    { namespace: 'ferrum', proxy_id: 'proxy-orders-api', target: '10.0.2.11:8443', state: 'closed', failure_count: 0, success_count: 0 },
    { namespace: 'ferrum', proxy_id: 'proxy-orders-api', target: '10.0.2.12:8443', state: 'half_open', failure_count: 5, success_count: 2 },
  ],
  health_check: {
    unhealthy_target_count: 1,
    unhealthy_targets: [{ namespace: 'ferrum', upstream_id: 'upstream-orders', target: '10.0.2.12:8443', type: 'active', since_epoch_ms: Date.now() - 320000 }],
  },
  load_balancers: {
    active_connections: [
      { namespace: 'ferrum', upstream_id: 'upstream-orders', targets: { '10.0.2.11:8443': 34, '10.0.2.12:8443': 11 } },
    ],
  },
  caches: {
    router: { prefix_cache_entries: 210, regex_cache_entries: 44, prefix_eviction_count: 3, regex_eviction_count: 0, max_cache_entries: 10000 },
    dns: { cache_entries: 12 },
  },
  consumer_index: { total_consumers: 1, key_auth_credentials: 2, basic_auth_credentials: 0, mtls_credentials: 1, jwt_credentials: 1, hmac_credentials: 0, identity_credentials: 3 },
  rate_limiting: { tracked_key_count: 412 },
  adaptive_concurrency: { policy_count: 1, tracked_target_count: 2, limit_total: 64, in_flight_total: 5 },
  tcp_connection_throttle: { enforcement_scope: 'process_local', replica_limit_behavior: 'configured_limit_per_replica', active_connections: 12 },
});

/** Modes Edge builds without proxy state (`empty_proxy_metrics`). */
const NO_PROXY_STATE_MODES = new Set(['cp', 'node_agent']);

/**
 * `/admin/metrics` for `mode`, shaped as Edge serves it. A control plane or a
 * node agent has no proxy state: Edge zeroes every runtime counter (uptime and
 * the metrics window included), returns empty pools and caches, sets
 * `config_last_updated_at` to `null`, and still reports `mode`,
 * `ferrum_version` and `config_source_status` (`online`/`offline` on a CP,
 * `n/a` on a node agent). Other modes serve the full proxy-backed payload;
 * only a DB-backed source reports `online`.
 */
export function buildAdminMetrics(mode, base = adminMetricsPayload()) {
  const configSourceStatus = ['database', 'cp'].includes(mode) ? 'online' : 'n/a';
  if (!NO_PROXY_STATE_MODES.has(mode)) {
    return { ...base, gateway: { ...base.gateway, mode, config_source_status: configSourceStatus } };
  }
  return {
    gateway: {
      mode, ferrum_version: base.gateway.ferrum_version, uptime_seconds: 0,
      total_requests: 0, status_codes_total: {}, requests_per_second: 0,
      status_codes_per_second: {}, metrics_window_seconds: 0,
      config_last_updated_at: null, config_source_status: configSourceStatus,
      proxy_count: 0, consumer_count: 0, upstream_count: 0, plugin_config_count: 0,
    },
    connection_pools: {},
    circuit_breakers: [],
    health_check: { unhealthy_target_count: 0, unhealthy_targets: [] },
    load_balancers: { active_connections: [] },
    caches: {},
    consumer_index: { total_consumers: 0, key_auth_credentials: 0, basic_auth_credentials: 0, mtls_credentials: 0, jwt_credentials: 0, hmac_credentials: 0, identity_credentials: 0 },
    rate_limiting: { tracked_key_count: 0 },
    // `AdminMetricsAdaptiveConcurrency::empty()` and
    // `AdminMetricsTcpConnectionThrottle::process_local(0)`.
    adaptive_concurrency: { policy_count: 0, tracked_target_count: 0, limit_total: 0, in_flight_total: 0 },
    tcp_connection_throttle: { enforcement_scope: 'process_local', replica_limit_behavior: 'configured_limit_per_replica', active_connections: 0 },
  };
}

const overload = {
  level: 'normal', draining: false, active_connections: 342, active_requests: 57,
  red_drop_probability_pct: 0, port_exhaustion_events: 0,
  pressure: {
    file_descriptors: { current: 812, max: 65536, ratio: 0.012, enforced: true },
    connections: { current: 342, max: 20000, ratio: 0.017 },
    requests: { current: 57, max: 8000, ratio: 0.007 },
    event_loop_latency_us: 180,
  },
  actions: { disable_keepalive: false, reject_new_connections: false, reject_new_requests: false },
};

const runtimeMetrics = () => ({
  timestamp: now(), uptime_seconds: mockUptimeSeconds(), mode: 'database', ferrum_version: '1.4.2',
  system: {
    sampled_at_unix_ms: Date.now(), platform: 'linux',
    cpu: { process_percent: 8.4, system_percent: 22.1, cpu_count: 8 },
    memory: { rss_bytes: 412_000_000, virtual_bytes: 1_800_000_000, host_percent: 5.1 },
    file_descriptors: { current: 812, max: 65536, ratio: 0.012, enforced: true },
    ephemeral_ports: { range_size: 28000, exhaustion_events: 0, active_outbound_estimate: 220 },
  },
  http: {
    total_requests: 1523401, requests_per_second_1s: 121, requests_per_second_1m: 118,
    requests_per_second_5m: 102, client_disconnects: 89,
    status_codes: { totals: { 200: 1420031, 404: 21892 }, rate_1m: { 200: 104, 404: 5 } },
  },
  errors: { by_class: { upstream_timeout: { http: 42 }, connect_failure: { http: 11, stream: 2 } } },
  dns: { lookups_total: 48211, cache_hits: 47100, cache_misses: 1111, stale_serves: 40, errors: 3, hit_ratio: 0.977, error_ratio: 0.0001, cache_entries: 12 },
  connections: { active: 342, active_requests: 57, pool_handshakes_total: { https: 1211 } },
  logs: { by_level: { info: 152000, warn: 214, error: 37 } },
  overload,
});

const charges = {
  currency: 'USD', generated_at: now(),
  registry: { entries: 2, max_entries: 100000, retained_bytes: 18211, max_retained_bytes: 104857600, dropped_charges_total: 0 },
  consumers: {
    'mobile-app': {
      total_charges: 42.1875, total_calls: 421875, per_call_charges: 42.1875,
      proxies: { 'proxy-orders-api': { proxy_id: 'proxy-orders-api', currency: 'USD', total_calls: 421875, total_charges: 42.1875 } },
    },
    anonymous: { total_charges: 1.02, total_calls: 10200 },
  },
};

const cluster = { mode: 'database', message: 'Standalone database-mode gateway — CP/DP topology not active.' };

const backendCapabilities = {
  entries: [
    { key: 'https|orders.internal|8443||||true|', plain_http: { h1: 'supported', h2_tls: 'supported', h3: 'supported' }, grpc_transport: { h2_tls: 'supported', h2c: 'unknown' }, hbone: 'unsupported', last_probe_at_unix_secs: Math.floor(Date.now() / 1000) - 300 },
    { key: 'tcps|mqtt.internal|8883||||true|', plain_http: { h1: 'unknown', h2_tls: 'unknown', h3: 'unsupported' }, grpc_transport: { h2_tls: 'unknown', h2c: 'unknown' }, hbone: 'unsupported', last_probe_at_unix_secs: Math.floor(Date.now() / 1000) - 3000, last_probe_error: 'not an HTTP backend' },
  ],
};

const tlsInventory = [
  { id: 'inv-edge-cert', material_kind: 'certificate', source: { kind: 'managed', identifier: 'managed://certificates/edge-cert', refreshable: true }, state: 'loaded', used_by: [{ surface: 'frontend_tls', role: 'server_certificate', resource_type: 'env', resource_id: 'FERRUM_TLS_CERT_PATH', field: 'cert' }], subject: 'CN=api.example.com', not_after: new Date(Date.now() + 62 * 86400000).toISOString(), days_until_expiry: 62, fingerprint_sha256: 'ab12cd34', certificate_count: 2 },
  { id: 'inv-edge-key', material_kind: 'private_key', source: { kind: 'managed', identifier: 'managed://certificates/edge-cert#key', refreshable: true }, state: 'loaded', used_by: [{ surface: 'frontend_tls', role: 'private_key', resource_type: 'env', resource_id: 'FERRUM_TLS_KEY_PATH', field: 'key' }] },
  { id: 'inv-old-ca', material_kind: 'ca_bundle', source: { kind: 'file', identifier: '/etc/ferrum/old-ca.pem', refreshable: true }, state: 'invalid', used_by: [], error: 'PEM parse error at byte 120' },
];

const tlsEvents = [
  { id: 4, at: ago(10), surface: 'backend_tls', outcome: 'recovered', sources: [{ label: 'ca', cert_id: 'inv-old-ca', source_id: 'source-6d9a2e41b0c3f8a1e4b7c092', scheme: 'file', kind: 'ca_bundle' }] },
  { id: 3, at: ago(20), surface: 'proxy_https', outcome: 'rotated', sources: [{ label: 'cert', cert_id: 'inv-edge-cert', source_id: 'source-91a4c8e2d7f03b5a12e84f60', scheme: 'managed', kind: 'cert', fingerprint_sha256: 'ab12cd34' }], revision: 4 },
  { id: 2, at: ago(1500), surface: 'backend_tls', outcome: 'load_error', sources: [{ label: 'ca', cert_id: 'inv-old-ca', source_id: 'source-6d9a2e41b0c3f8a1e4b7c092', scheme: 'file', kind: 'ca_bundle' }], error: 'PEM parse error at byte 120' },
];

const serviceGraphEdges = [
  { source_principal: 'spiffe://prod/ns/web/sa/frontend', source_workload: 'frontend-7d9', source_namespace: 'web', source_app: 'frontend', source_service: 'frontend', destination_principal: 'spiffe://prod/ns/api/sa/orders', destination_workload: 'orders-5f2', destination_namespace: 'api', destination_app: 'orders', destination_service: 'orders', request_protocol: 'http', connection_security_policy: 'mutual_tls', requests_total: 48211, errors_total: 12, duration_ms_total: 482110, duration_ms_avg: 10.0, last_seen_unix_ms: Date.now(), last_seen: now() },
];

const meshData = {
  'service-graph': {
    generated_at_unix_ms: Date.now(), generated_at: now(),
    // Keep the count derived so it always matches the rows the UI renders.
    edge_count: serviceGraphEdges.length,
    edges: serviceGraphEdges,
  },
};

/** Raw by-proxy documents have no UUID envelope. Namespaces bind both reads. */
export function apiSpecByProxyResponse(specs, documents, namespace, proxyId) {
  const spec = specs.find(s => s.namespace === namespace && s.proxy_id === proxyId);
  return spec
    ? [200, documents[spec.id], 'application/yaml']
    : [404, { error: 'API spec not found' }, 'application/json'];
}

export function apiSpecListResponse(specs, url, namespace) {
  const proxyId = url.searchParams.get('proxy_id');
  const filtered = specs.filter(s => s.namespace === namespace && (!proxyId || s.proxy_id === proxyId));
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const limit = Number(url.searchParams.get('limit') ?? 50);
  const items = filtered.slice(offset, offset + limit).map(spec => {
    const summary = { ...spec };
    delete summary.namespace;
    delete summary.content_encoding;
    return summary;
  });
  return { items, limit, offset, next_offset: offset + items.length < filtered.length ? offset + items.length : null, total: filtered.length };
}

export function runtimeOverlayResponse(mode) {
  if (mode !== 'mesh') return [404, { error: 'No active mesh runtime overlay' }];
  return [200, { namespace: 'ferrum', version: 'demo-accepted-1', runtime_overlay: { fields: {
    'ferrum.log.level': { kind: 'string', value: 'info' },
    'ferrum.request_transformer.demo.enabled': { kind: 'bool', value: true },
    'ferrum.fault_injection.demo.abort_percent': { kind: 'fractional_percent', value: { numerator: 1, denominator: 'hundred' } },
  } } }];
}

/* ---------------- MCP tool catalog (Edge v0.9.9, ferrum-edge#5949) ---------------- */

/** The namespace a single-namespace node serves (`FERRUM_NAMESPACE`). */
const MOCK_SERVED_NAMESPACE = 'ferrum';

function mcpSchemaHash(value) {
  return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
}

/** Edge's runtime merge restricted to `mcp_gateway`: associated, else global. */
function effectiveMcpGateways(proxy, configs, namespace) {
  const associated = new Set((proxy.plugins ?? []).map((assoc) => assoc.plugin_config_id));
  const local = configs.filter((plugin) => plugin.enabled && plugin.plugin_name === 'mcp_gateway'
    && (plugin.namespace ?? 'ferrum') === namespace && associated.has(plugin.id)
    && (plugin.scope === 'proxy_group' || (plugin.scope === 'proxy' && plugin.proxy_id === proxy.id)));
  if (local.length > 0) return local;
  return configs.filter((plugin) => plugin.enabled && plugin.plugin_name === 'mcp_gateway'
    && plugin.scope === 'global' && (plugin.namespace ?? 'ferrum') === namespace);
}

function mcpToolEntry(plugin, proxy, server, tool) {
  const config = plugin.config ?? {};
  const policy = config.policy ?? {};
  const discovery = config.discovery ?? {};
  const separator = discovery.namespace_separator ?? '.';
  const name = `${server.namespace}${separator}${tool.name}`;
  const tools = policy.tools ?? {};
  const entry = Object.hasOwn(tools, name) ? tools[name] : null;
  const action = entry?.action ?? policy.default_action ?? 'deny';
  const hideUntilConfigured = (discovery.on_new_tool ?? 'hide_until_configured') === 'hide_until_configured';
  const effective = !entry && hideUntilConfigured ? 'hidden_until_configured' : action;
  const hideDenied = policy.hide_denied_tools ?? true;
  let listed = effective === 'allow' || (effective === 'deny' && !hideDenied);
  let callable = effective === 'allow';
  if (tool.method && Array.isArray(proxy.allowed_methods) && !proxy.allowed_methods.includes(tool.method)) {
    listed = false;
    callable = false;
  }
  const source = tool.method
    ? { type: 'openapi', server_id: server.id, namespace: server.namespace, operation_name: tool.name, method: tool.method, path: tool.path }
    : { type: 'upstream', server_id: server.id, namespace: server.namespace, upstream_name: tool.name };
  return {
    name, plugin_config_id: plugin.id, title: tool.title ?? null, description: tool.description ?? null,
    annotations: tool.annotations ?? null, source,
    policy: { action, configured: entry !== null, effective, listed, callable },
    allowed_groups: Array.isArray(entry?.allowed_groups) ? [...entry.allowed_groups].sort() : null,
    denied_groups: Array.isArray(entry?.denied_groups) ? [...entry.denied_groups].sort() : [],
    schema_hash: mcpSchemaHash(tool.inputSchema),
    discovered_at: MCP_CATALOG_REFRESHED_AT,
  };
}

/** The bridge's method-derived hints: GET read-only, DELETE destructive, PUT idempotent. */
function methodHints(method) {
  if (method === 'GET') return { readOnlyHint: true };
  if (method === 'DELETE') return { destructiveHint: true };
  if (method === 'PUT') return { idempotentHint: true };
  return null;
}

function mcpServerTools(server, discovered) {
  if (server.openapi) {
    return (server.openapi.operations ?? []).map((operation) => ({
      name: operation.name, method: operation.method, path: operation.path,
      title: operation.title ?? null, description: operation.description ?? null,
      annotations: operation.annotations ?? methodHints(operation.method),
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }));
  }
  return discovered[server.id] ?? [];
}

function notServedCatalog(plugin) {
  return {
    plugin_config_id: plugin.id, catalog_state: 'not_served', refreshed_at: null,
    stale: true, tool_count: 0, servers: [],
  };
}

function servedCatalog(plugin, proxy, discovered) {
  const config = plugin.config ?? {};
  const servers = Object.entries(config.servers ?? {}).map(([id, server]) => ({ id, ...server }));
  const base = {
    plugin_config_id: plugin.id, mode: config.mode, enabled: config.enabled ?? true,
    endpoint_path: config.endpoint?.path ?? '/mcp', cache_ttl_seconds: config.discovery?.cache_ttl_seconds ?? 300,
    cached_sessions: 1,
    discovery: {
      on_new_tool: (config.discovery?.on_new_tool ?? 'hide_until_configured') === 'hide_until_configured' ? 'hide_until_configured' : 'allow',
      on_schema_change: (config.discovery?.on_schema_change ?? 'hide_until_configured') === 'hide_until_configured' ? 'hide_until_configured' : 'allow',
    },
    policy: {
      default_action: config.policy?.default_action ?? 'deny',
      hide_denied_tools: config.policy?.hide_denied_tools ?? true,
    },
    limits: { max_catalog_items_per_list: 10000, max_catalog_bytes_per_list: 8388608 },
  };
  if (config.mode !== 'aggregate_router') {
    return {
      catalog: {
        ...base, catalog_state: 'unmediated', refreshed_at: null, stale: true, catalog_version: null,
        tool_count: 0, tools_unavailable: false, servers: [],
      },
      tools: [],
    };
  }
  const tools = [];
  const serverRows = servers.map((server) => {
    const exposed = server.enabled !== false && server.expose_tools !== false;
    if (exposed) tools.push(...mcpServerTools(server, discovered).map((tool) => mcpToolEntry(plugin, proxy, server, tool)));
    return {
      server_id: server.id, namespace: server.namespace, kind: server.openapi ? 'openapi' : 'mcp',
      upstream_url: server.upstream_url ? `${new URL(server.upstream_url).origin}/[REDACTED_PATH]` : null,
      enabled: server.enabled !== false, expose_tools: server.expose_tools !== false,
      tools_refresh: server.enabled === false ? 'disabled' : exposed ? 'ok' : 'not_listed',
      refresh_error: null,
    };
  });
  tools.sort((left, right) => left.name.localeCompare(right.name));
  return {
    catalog: {
      ...base, catalog_state: 'fresh', refreshed_at: MCP_CATALOG_REFRESHED_AT, stale: false,
      catalog_version: 1, tool_count: tools.length, tools_unavailable: false, servers: serverRows,
    },
    tools,
  };
}

/**
 * `GET /proxies/{id}/mcp/tools` (Edge v0.9.9). Node-local like Edge: a
 * control plane (`cp`), a node agent, or a node that does not serve
 * `namespace` reports every instance `not_served` with no tools. Returns
 * `[status, body]`.
 */
export function mcpToolCatalogResponse({
  proxies: proxyList, pluginConfigs: pluginList, mode, namespace, proxyId, url,
  discovered = MOCK_UPSTREAM_MCP_TOOLS,
}) {
  if (!RESOURCE_ID.test(proxyId)) return [400, { error: `Invalid resource id '${proxyId}'` }];
  const proxy = proxyList.find((item) => item.id === proxyId && (item.namespace ?? 'ferrum') === namespace);
  if (!proxy) return [404, { error: 'Proxy not found' }];
  const gateways = effectiveMcpGateways(proxy, pluginList, namespace);
  if (gateways.length === 0) return [404, { error: 'Proxy has no mcp_gateway plugin' }];
  const served = !['cp', 'node_agent'].includes(mode) && namespace === MOCK_SERVED_NAMESPACE;
  const built = gateways.map((plugin) => (served
    ? servedCatalog(plugin, proxy, discovered)
    : { catalog: notServedCatalog(plugin), tools: [] }));
  const catalogs = built.map((entry) => entry.catalog);
  const refreshed = catalogs.map((catalog) => catalog.refreshed_at);
  const body = paginate(built.flatMap((entry) => entry.tools), url);
  return [200, {
    ...body,
    proxy_id: proxyId,
    namespace,
    refreshed_at: refreshed.includes(null) ? null : refreshed.sort()[0],
    stale: catalogs.some((catalog) => catalog.catalog_state !== 'fresh'),
    catalogs,
  }];
}

/* ---------------- Server ---------------- */

export const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname.replace(TRAILING_SLASHES_PATTERN, '') || '/';
  const method = req.method ?? 'GET';
  const raw = await readBody(req);
  let body;
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = { _raw: raw }; }

  const ns = (Array.isArray(req.headers['x-ferrum-namespace'])
    ? req.headers['x-ferrum-namespace'][0]
    : req.headers['x-ferrum-namespace']) || 'ferrum';
  const provisioner = provisionerFromHeaders(req.headers);

  const send = (status, payload, contentType = 'application/json', headers = {}) => {
    res.writeHead(status, { 'content-type': contentType, ...headers });
    res.end(payload == null ? '' : contentType === 'application/json' ? JSON.stringify(payload) : payload);
  };

  // A read-only-mode gateway refuses every gated mutation before routing,
  // exactly as Ferrum Edge does — including the independent managed TLS/ACME
  // stores, which `admit_non_config_db_write` puts behind the same gate.
  const nodeAgent = GATEWAY_MODE === 'node_agent' ? nodeAgentResponse(method, path) : null;
  if (nodeAgent) return send(nodeAgent[0], nodeAgent[1]);
  const refusal = readOnlyModeRefusal(GATEWAY_MODE, method, path);
  if (refusal) return send(refusal[0], refusal[1]);

  // `If-Match` on a mutating route that does not evaluate it is refused, not
  // ignored — ignoring it is the silent last-writer-wins Edge replaced.
  const ifMatch = Array.isArray(req.headers['if-match']) ? req.headers['if-match'].join(',') : req.headers['if-match'];
  const unsupported = ifMatchRouteRefusal(method, path, ifMatch);
  if (unsupported) return send(unsupported[0], unsupported[1]);

  /* health & metrics */
  if (path === '/health' || path === '/status') return send(200, modeHealth);
  if (path === '/admin/metrics') return send(200, buildAdminMetrics(GATEWAY_MODE));
  if (path === '/metrics') {
    // Edge's prometheus_metrics exposition: `proxy_id` first, `status_code`,
    // millisecond histograms, and `namespace` appended last. The Metrics
    // page parses exactly this shape, so the mock must not drift from it.
    const ns = ',namespace="ferrum"';
    const proxy = 'proxy_id="proxy-orders-api"';
    return send(200, [
      '# TYPE ferrum_requests_total counter',
      `ferrum_requests_total{${proxy},method="GET",status_code="200"${ns}} 1420031`,
      `ferrum_requests_total{${proxy},method="POST",status_code="201"${ns}} 52011`,
      `ferrum_requests_total{${proxy},method="GET",status_code="404"${ns}} 21892`,
      '# TYPE ferrum_request_duration_ms histogram',
      `ferrum_request_duration_ms_bucket{${proxy},le="5"${ns}} 402113`,
      `ferrum_request_duration_ms_bucket{${proxy},le="10"${ns}} 1120442`,
      `ferrum_request_duration_ms_bucket{${proxy},le="50"${ns}} 1468201`,
      `ferrum_request_duration_ms_bucket{${proxy},le="250"${ns}} 1492007`,
      `ferrum_request_duration_ms_bucket{${proxy},le="+Inf"${ns}} 1493934`,
      `ferrum_request_duration_ms_sum{${proxy}${ns}} 15234200.00`,
      `ferrum_request_duration_ms_count{${proxy}${ns}} 1493934`,
    ].join('\n'), 'text/plain');
  }
  if (path === '/metrics/runtime') return send(200, runtimeMetrics());
  if (path === '/overload') return send(200, overload);
  if (path === '/charges') return send(200, charges);
  if (path === '/charges/sink/status') {
    return send(200, {
      enabled: true, instance_count: 1, snapshot_finalizations_pending: 0,
      snapshot_finalizations_pending_bytes: 0, snapshot_finalizations_oldest_age_secs: 0,
      snapshot_finalization_recovery_policy: 'replay',
      totals: { per_event: { received_total: 431875, persisted_total: 431872, dropped_total: 0, pending: 3 }, queue: { depth: 3, capacity: 10000, full_drops_total: 0 }, spool: { files: 0, bytes: 0, drops_total: 0, available: true }, export: { events_enqueued_total: 431875, events_exported_total: 431872, failures_total: 0 } },
      instances: [{ plugin_config_id: 'plg-sink', generation: 1, mode: 'per_event', pricing_version: 'v1', clickhouse: { endpoint: 'https://clickhouse.internal:8443/redacted', database: 'ferrum', table: 'charges_raw' }, batch: { size: 500, flush_interval_ms: 2000 }, retry: {}, queue: { depth: 3, capacity: 10000 }, spool: { enabled: true, available: true }, export: { events_exported_total: 431872, failures_total: 0, last_success_at: ago(1) } }],
    });
  }

  /* cluster & capabilities */
  if (path === '/cluster') return send(200, cluster);
  // A control plane or node agent holds no proxy state; Edge answers the
  // backend capability routes and the mesh egress scope with typed 503s.
  if (NO_PROXY_STATE_MODES.has(GATEWAY_MODE)) {
    if (path === '/backend-capabilities' || path === '/backend-capabilities/refresh') {
      return send(503, { error: 'proxy_state unavailable in this mode' });
    }
    if (path === '/mesh/egress-scope' || path === '/mesh/egress-scope/test') {
      return send(503, { error: 'No proxy state available' });
    }
  }
  if (path === '/backend-capabilities' && method === 'GET') return send(200, backendCapabilities);
  if (path === '/backend-capabilities/refresh') return send(200, { status: 'refreshed' });

  /* mesh — sample graph; everything else 404s like a non-mesh gateway */
  if (path === '/mesh/runtime-overlay' && method === 'GET') return send(...runtimeOverlayResponse(GATEWAY_MODE));
  if (path === '/mesh/service-graph') return send(200, meshData['service-graph']);
  if (path.startsWith('/mesh/') || path.startsWith('/node-waypoint') || path.startsWith('/service-waypoint')) {
    return send(404, { error: 'mesh mode not active' });
  }

  /* audit */
  if (path === '/audit') {
    let items = auditEvents.filter(event => event.namespace === ns);
    for (const key of ['actor', 'action', 'resource_type', 'resource_id']) {
      const value = url.searchParams.get(key);
      if (value) items = items.filter((e) => e[key] === value);
    }
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 100);
    const page = items.slice(offset, offset + limit);
    return send(200, { items: page, limit, offset, next_offset: offset + limit < items.length ? offset + limit : null, total: items.length });
  }

  /* trust */
  if (path === '/gateway-trust-bundles' && method === 'GET') return send(200, { data: [trustBundle], pagination: { offset: 0, limit: 100, total: 1 } });
  if (path === '/gateway-trust/status') {
    return send(200, {
      namespace: 'ferrum', configured: true, authority_unresolved: false, generation: 'sha256-77aa',
      bundle: { namespace: 'ferrum', trust_domain: 'prod.example.com', revision: 7, x509_authority_count: 1, jwt_authority_count: 1, federated_count: 1, updated_at: ago(500) },
      process: { published_generations_total: 7, load_rejections_total: 0, ambiguous_authority_total: 0, last_published_unix_seconds: Math.floor(Date.now() / 1000) - 30000, last_failure_reason: 'none' },
    });
  }

  /* api specs */
  if (path === '/api-specs' && method === 'GET') {
    return send(200, apiSpecListResponse(apiSpecs, url, ns));
  }
  if (path === '/api-specs' && method === 'POST') {
    const id = `spec-${randomUUID().slice(0, 8)}`;
    const doc = typeof body._raw === 'string' ? body._raw : JSON.stringify(body);
    specDocuments[id] = doc;
    apiSpecs.push({ id, proxy_id: `proxy-${id}`, namespace: ns, spec_version: '3.1.0', spec_format: doc.trimStart().startsWith('{') ? 'json' : 'yaml', title: extractSpecTitle(doc), info_version: '1.0.0', description: null, contact_name: null, contact_email: null, license_name: null, license_identifier: null, tags: [], server_urls: [], operation_count: 1, uncompressed_size: doc.length, content_hash: 'cafebabe', content_encoding: 'gzip', created_at: now(), updated_at: now() });
    return send(201, { id, proxy_id: `proxy-${id}`, spec_version: '3.1.0', content_hash: 'cafebabe' });
  }
  const byProxyMatch = path.match(API_SPEC_BY_PROXY_PATH_PATTERN);
  if (byProxyMatch && method === 'GET') return send(...apiSpecByProxyResponse(apiSpecs, specDocuments, ns, decodeURIComponent(byProxyMatch[1])));
  const specMatch = path.match(API_SPEC_PATH_PATTERN);
  if (specMatch) {
    const spec = apiSpecs.find((s) => s.id === specMatch[1] && s.namespace === ns);
    if (!spec) return send(404, { error: 'not found' });
    if (method === 'GET') return send(200, specDocuments[spec.id] ?? '# document unavailable', 'application/yaml');
    if (method === 'PUT') {
      specDocuments[spec.id] = typeof body._raw === 'string' ? body._raw : JSON.stringify(body);
      spec.title = extractSpecTitle(specDocuments[spec.id]);
      spec.updated_at = now();
      return send(200, { id: spec.id, proxy_id: spec.proxy_id, spec_version: spec.spec_version, content_hash: 'cafebabe2' });
    }
    if (method === 'DELETE') {
      apiSpecs.splice(apiSpecs.indexOf(spec), 1);
      return send(204, null);
    }
  }

  /* TLS management */
  if (path === '/admin/tls/inventory') return send(200, paginate(tlsInventory, url));
  if (path === '/admin/tls/events') {
    const outcome = url.searchParams.get('outcome');
    const filtered = outcome ? tlsEvents.filter((event) => event.outcome === outcome) : tlsEvents;
    return send(200, paginate(filtered, url));
  }
  if (path === '/admin/tls/validate') return send(200, { valid: true, validated: { cert: { subject: 'CN=test', days_until_expiry: 90 } } });
  const rotateMatch = path.match(TLS_ROTATE_PATH_PATTERN);
  if (rotateMatch) return send(202, { accepted: true, requested_surface: rotateMatch[1], surface: rotateMatch[1] });
  if (path === '/admin/tls/acme/certificates' && method === 'GET') return send(200, paginate(acmeCerts, url));
  if (path === '/admin/tls/acme/orders' && method === 'GET') return send(200, paginate(acmeOrders, url));
  if (path === '/admin/tls/acme/orders' && method === 'POST') {
    // Like Edge, a caller-chosen id names the order and is never reused.
    if (body.id && acmeOrders.some((o) => o.id === body.id)) return send(409, { error: `ACME order already exists: ${body.id}` });
    const order = { id: body.id || `order-${randomUUID().slice(0, 8)}`, domains: body.domains ?? [], directory_url: body.directory_url, status: 'pending_challenges', http01_challenges: (body.domains ?? []).map((d) => ({ identifier: d, token: 'tok', key_authorization: 'tok.abc', path: '/.well-known/acme-challenge/tok' })), created_at: now(), updated_at: now() };
    acmeOrders.push(order);
    return send(201, order);
  }
  if (path === '/admin/tls/acme/accounts') return send(200, paginate([{ account_id: 'https://acme-v02.api.letsencrypt.org/acme/acct/123', directory_url: 'https://acme-v02.api.letsencrypt.org/directory', order_count: 2, certificate_count: 1, has_persisted_credentials: true, last_order_at: ago(10) }], url));
  const acmeOrderMatch = path.match(ACME_ORDER_PATH_PATTERN);
  if (acmeOrderMatch) {
    const order = acmeOrders.find((o) => o.id === acmeOrderMatch[1]);
    if (!order) return send(404, { error: 'not found' });
    if (acmeOrderMatch[2]) {
      order.status = 'valid';
      return send(200, { order, certificate: acmeCerts[0] });
    }
    if (method === 'DELETE') { acmeOrders.splice(acmeOrders.indexOf(order), 1); return send(200, null); }
    return send(200, order);
  }
  const renewMatch = path.match(ACME_RENEW_PATH_PATTERN);
  if (renewMatch) {
    if (body.id && acmeOrders.some((o) => o.id === body.id)) return send(409, { error: `ACME order already exists: ${body.id}` });
    const order = { id: body.id || `order-renew-${randomUUID().slice(0, 6)}`, certificate_id: renewMatch[1], domains: acmeCerts[0].domains, directory_url: acmeCerts[0].directory_url, status: 'processing', created_at: now(), updated_at: now() };
    acmeOrders.push(order);
    return send(201, order);
  }
  const managedMatch = path.match(MANAGED_TLS_PATH_PATTERN);
  if (managedMatch) {
    const [, collection, id] = managedMatch;
    const list = managedTls[collection];
    if (method === 'POST') {
      const kind = { certificates: 'certificate', 'ca-bundles': 'ca_bundle', crls: 'crl', 'ocsp-responses': 'ocsp_response', jwks: 'jwks' }[collection];
      const record = { id: body.id || randomUUID().slice(0, 8), name: body.name || body.id || 'unnamed', kind, source_uri: `managed://${collection}/${body.id || 'new'}`, subject: 'CN=uploaded.example.com', not_after: new Date(Date.now() + 90 * 86400000).toISOString(), byte_length: 2048, created_at: now(), updated_at: now() };
      list.push(record);
      return send(201, record);
    }
    if (method === 'PUT' && id) {
      // In-place rotation: same id, kind and reference; new material metadata.
      const existing = list.find((entry) => entry.id === id);
      if (!existing) return send(404, { error: 'not found' });
      const refusal = evaluateIfMatch(ifMatch, resourceEtag(`admin/tls/${collection}`, existing));
      if (refusal) return send(refusal[0], refusal[1]);
      // Only certificate material has a subject and an expiry; Edge's CRL,
      // OCSP and JWKS summaries carry neither.
      const certificateMaterial = collection === 'certificates' || collection === 'ca-bundles';
      Object.assign(existing, {
        name: body.name ?? existing.name,
        ...(body.description !== undefined && { description: body.description }),
        ...(certificateMaterial && {
          subject: 'CN=rotated.example.com',
          not_after: new Date(Date.now() + 90 * 86400000).toISOString(),
        }),
        updated_at: now(),
      });
      return send(200, existing);
    }
    const [status, payload, headers] = crud(list, url, method, id, body, {}, ns, undefined, undefined, {
      kind: `admin/tls/${collection}`,
      ifMatch,
    });
    return send(status, payload, 'application/json', headers);
  }

  /* backup / restore / batch */
  if (path === '/backup') {
    return send(200, {
      version: '1', ferrum_version: '1.4.2', exported_at: now(), source: 'database',
      counts: { proxies: proxies.length, consumers: consumers.length, plugin_configs: pluginConfigs.length, upstreams: upstreams.length, api_specs: apiSpecs.length, gateway_trust_bundles: 1 },
      proxies, consumers, plugin_configs: pluginConfigs, upstreams,
    });
  }
  if (path === '/restore') {
    return send(200, { restored: { proxies: (body.proxies ?? []).length, consumers: (body.consumers ?? []).length, plugin_configs: (body.plugin_configs ?? []).length, upstreams: (body.upstreams ?? []).length, api_specs: 0, gateway_trust_bundles: 0 } });
  }
  if (path === '/batch') {
    return send(201, { created: { proxies: (body.proxies ?? []).length, consumers: (body.consumers ?? []).length, plugin_configs: (body.plugin_configs ?? []).length, upstreams: (body.upstreams ?? []).length } });
  }

  /* namespaces & plugin registry */
  if (path === '/namespaces') {
    if (method === 'GET') {
      // Union of the durable registry and namespaces derived from resources.
      const derived = [...proxies, ...consumers, ...pluginConfigs, ...upstreams, ...apiSpecs]
        .map((r) => r.namespace)
        .filter(Boolean);
      const names = [...new Set([...namespaceRegistry.keys(), ...derived])].sort();
      return send(200, paginate(names, url));
    }
    if (method === 'POST') {
      const validationError = validateNamespaceBody(body, true);
      if (validationError) return send(400, { error: validationError });
      if (namespaceRegistry.has(body.name) || namespaceHasResources(body.name)) {
        return send(409, { error: `namespace "${body.name}" already exists` });
      }
      const record = { name: body.name, created_at: now(), updated_at: now() };
      const description = normalizeNamespaceDescription(body.description);
      if (description) record.description = description;
      namespaceRegistry.set(record.name, record);
      return send(201, record);
    }
    return send(405, { error: 'method not allowed' });
  }
  const namespaceMatch = path.match(NAMESPACE_PATH_PATTERN);
  if (namespaceMatch) {
    const name = decodeURIComponent(namespaceMatch[1]);
    const existing = namespaceRegistry.get(name);
    if (method === 'GET') {
      if (existing) return send(200, existing);
      // Derived-only names get a synthesized record with observation timestamps.
      if (namespaceHasResources(name)) return send(200, { name, created_at: now(), updated_at: now() });
      return send(404, { error: 'not found' });
    }
    if (method === 'PUT') {
      if (!existing && !namespaceHasResources(name)) return send(404, { error: 'not found' });
      const validationError = validateNamespaceBody(body, false);
      if (validationError) return send(400, { error: validationError });
      const renaming = body.name !== undefined && body.name !== name;
      if (renaming && name === PROTECTED_NAMESPACE) {
        return send(409, { error: 'cannot rename a namespace this gateway is configured to serve (FERRUM_NAMESPACE / FERRUM_CP_NAMESPACES)' });
      }
      if (renaming && (namespaceRegistry.has(body.name) || namespaceHasResources(body.name))) {
        return send(409, { error: `namespace "${body.name}" already exists` });
      }
      // A derived-only namespace is materialized by the update.
      const record = existing ?? { name, created_at: now(), updated_at: now() };
      if ('description' in body) {
        const description = normalizeNamespaceDescription(body.description);
        if (description) record.description = description;
        else delete record.description;
      }
      if (renaming) {
        namespaceRegistry.delete(name);
        record.name = body.name;
        for (const resource of [...proxies, ...consumers, ...pluginConfigs, ...upstreams, ...apiSpecs]) {
          if (resource.namespace === name) resource.namespace = body.name;
        }
      }
      record.updated_at = now();
      namespaceRegistry.set(record.name, record);
      return send(200, record);
    }
    if (method === 'DELETE') {
      if (name === PROTECTED_NAMESPACE) {
        return send(409, { error: 'cannot delete a namespace this gateway is configured to serve (FERRUM_NAMESPACE / FERRUM_CP_NAMESPACES)' });
      }
      if (!existing) return send(404, { error: 'not found' });
      if (namespaceRegistry.size <= 1) return send(409, { error: 'cannot delete the last remaining namespace registry row' });
      if (namespaceHasResources(name) && url.searchParams.get('confirm') !== 'true') {
        return send(409, { error: `namespace "${name}" still has resources; pass confirm=true to cascade-delete` });
      }
      for (const list of [proxies, consumers, pluginConfigs, upstreams, apiSpecs]) {
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].namespace === name) list.splice(i, 1);
        }
      }
      namespaceRegistry.delete(name);
      return send(204, null);
    }
    return send(405, { error: 'method not allowed' });
  }
  if (path === '/plugins' && method === 'GET') return send(200, AVAILABLE_PLUGINS);

  /* MCP tool catalog — read-only and node-local */
  const mcpToolsMatch = path.match(MCP_TOOLS_PATH_PATTERN);
  if (mcpToolsMatch) {
    if (method !== 'GET') return send(405, { error: 'method not allowed' });
    return send(...mcpToolCatalogResponse({
      proxies, pluginConfigs, mode: GATEWAY_MODE, namespace: ns,
      proxyId: decodeURIComponent(mcpToolsMatch[1]), url,
    }));
  }

  /* core CRUD */
  const routes = [
    // The real gateway always returns a plugins association array on proxies;
    // default it on create so upstream-only proxies match that shape. `auth_mode`
    // defaults to `single` the same way Edge's serde Default does.
    [PROXIES_PATH_PATTERN, proxies, { plugins: [], auth_mode: 'single' }, validateProxyWrite, 'proxies'],
    [CONSUMERS_PATH_PATTERN, consumers, {}, undefined, 'consumers'],
    [PLUGIN_CONFIGS_PATH_PATTERN, pluginConfigs, {}, validatePluginConfigWrite, 'plugins/config'],
    [UPSTREAMS_PATH_PATTERN, upstreams, {}, validateUpstreamWrite, 'upstreams'],
  ];
  for (const [pattern, list, defaults, validate, kind] of routes) {
    const match = path.match(pattern);
    if (match) {
      const [status, payload, headers] = crud(list, url, method, match[1], body, defaults, ns, validate, provisioner, { kind, ifMatch, proxies });
      if (kind === 'plugins/config' && method === 'DELETE' && status === 204) {
        detachDeletedPluginConfig(proxies, ns, match[1]);
      }
      return send(status, payload, 'application/json', headers);
    }
  }

  /* consumer credential endpoints — return the consumer */
  const credMatch = path.match(CREDENTIAL_PATH_PATTERN);
  if (credMatch) {
    const consumer = findConsumerInNamespace(consumers, credMatch[1], ns);
    if (!consumer) return send(404, { error: 'not found' });
    const [status, payload] = credentialWrite(consumer, method, credMatch[2], credMatch[3], ifMatch);
    return send(status, payload);
  }

  send(404, { error: `mock: no handler for ${method} ${path}` });
});

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  server.listen(PORT, BIND_ADDRESS, () => {
    const { address, port } = server.address();
    const host = address.includes(':') ? `[${address}]` : address;
    console.log(`Mock Ferrum Edge admin API listening on http://${host}:${port}`);
  });
}
