import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { calculateRequestRates } from "../src/lib/requestRate.ts";
import { auditCollectionState, isDetailedHealth } from "../src/lib/auditStatus.ts";
import {
  adminMetricsPayload,
  buildAdminMetrics,
  mockUptimeSeconds,
  buildHealth,
  apiSpecByProxyResponse,
  apiSpecListResponse,
  runtimeOverlayResponse,
  crud,
  detachDeletedPluginConfig,
  evaluateIfMatch,
  ifMatchRouteRefusal,
  MESH_PROJECTED_SUBSET_POLICY_FIELDS,
  credentialWrite,
  findConsumerInNamespace,
  normalizeNamespaceDescription,
  provisionerFromHeaders,
  resourceEtag,
  READ_ONLY_GATEWAY_MODES,
  readOnlyModeRefusal,
  nodeAgentResponse,
  stampProvisionedBy,
  validateNamespaceBody,
  validatePluginConfigWrite,
  validateProxyWrite,
  validateUpstreamWrite,
} from "./mock-admin-gateway.mjs";

const INVALID_BODY_UNKNOWN_FIELD_NAME_PATTERN =
  /^Invalid body: unknown field `name`, expected one of /;
const PLUGIN_NAME_PATTERN = /`plugin_name`/;
const SCOPE_PATTERN = /`scope`/;
const UNKNOWN_FIELD_NAME_PATTERN = /unknown field `name`/;
const QUOTED_HEX_32_ETAG_PATTERN = /^"[0-9a-f]{32}"$/;
const HTTP_PATH_PATTERN = /http_path/;
const UDP_PROBE_PAYLOAD_PATTERN = /udp_probe_payload/;
const SUBSET_TLS_PROJECTED_PATTERN = /^subsets\[1\]\.traffic_policy\.tls is projected from a mesh DestinationRule/;
const PORT_OVERRIDES_PROJECTED_PATTERN = /^port_overrides is projected/;
const MOCK_LISTEN_URL_PATTERN = /listening on (http:\/\/[^\s]+)/;
const LOOPBACK_LISTEN_LOG_PATTERN =
  /^Mock Ferrum Edge admin API listening on http:\/\/127\.0\.0\.1:\d+\n/;

const url = new URL("http://127.0.0.1/");
const proxyDefaults = { plugins: [], auth_mode: "single" };

function noneAuthModeBody() {
  return {
    name: "Orders",
    listen_path: "/orders",
    backend_scheme: "https",
    backend_host: "orders.internal",
    backend_port: 8443,
    auth_mode: "none",
  };
}

test("POST /proxies rejects auth_mode none with the Edge unknown-variant body", () => {
  const list = [];
  const [status, payload] = crud(
    list,
    url,
    "POST",
    undefined,
    noneAuthModeBody(),
    proxyDefaults,
    "ferrum",
    validateProxyWrite,
  );
  assert.equal(status, 400);
  assert.deepEqual(payload, {
    error: "Invalid body: unknown variant `none`, expected `single` or `multi`",
  });
  assert.equal(list.length, 0);
});

test("PUT /proxies rejects auth_mode none with the Edge unknown-variant body", () => {
  const list = [{ id: "proxy-1", namespace: "ferrum", auth_mode: "single" }];
  const [status, payload] = crud(
    list,
    url,
    "PUT",
    "proxy-1",
    { ...list[0], auth_mode: "none" },
    proxyDefaults,
    "ferrum",
    validateProxyWrite,
  );
  assert.equal(status, 400);
  assert.equal(
    payload.error,
    "Invalid body: unknown variant `none`, expected `single` or `multi`",
  );
  assert.equal(list[0].auth_mode, "single");
});

test("POST /proxies persists a valid single/multi auth_mode", () => {
  const list = [];
  const [status, item] = crud(
    list,
    url,
    "POST",
    undefined,
    { name: "Orders", listen_path: "/orders", auth_mode: "multi" },
    proxyDefaults,
    "ferrum",
    validateProxyWrite,
  );
  assert.equal(status, 201);
  assert.equal(item.auth_mode, "multi");
  assert.equal(list.length, 1);
});

test("POST /plugins/config rejects unknown top-level name", () => {
  const list = [];
  const [status, payload] = crud(
    list,
    url,
    "POST",
    undefined,
    { name: "cors", enabled: true, config: {} },
    {},
    "ferrum",
    validatePluginConfigWrite,
  );
  assert.equal(status, 400);
  assert.match(payload.error, INVALID_BODY_UNKNOWN_FIELD_NAME_PATTERN);
  assert.match(payload.error, PLUGIN_NAME_PATTERN);
  assert.match(payload.error, SCOPE_PATTERN);
  assert.equal(list.length, 0);
});

test("POST /plugins/config requires plugin_name and scope", () => {
  const missingName = crud(
    [],
    url,
    "POST",
    undefined,
    { scope: "global", enabled: true, config: {} },
    {},
    "ferrum",
    validatePluginConfigWrite,
  );
  assert.equal(missingName[0], 400);
  assert.deepEqual(missingName[1], { error: "Invalid body: missing field `plugin_name`" });

  const missingScope = crud(
    [],
    url,
    "POST",
    undefined,
    { plugin_name: "cors", enabled: true, config: {} },
    {},
    "ferrum",
    validatePluginConfigWrite,
  );
  assert.equal(missingScope[0], 400);
  assert.deepEqual(missingScope[1], { error: "Invalid body: missing field `scope`" });
});

test("POST /plugins/config stores plugin_name and scope on a valid create", () => {
  const list = [];
  const [status, item] = crud(
    list,
    url,
    "POST",
    undefined,
    { plugin_name: "compression", enabled: true, config: {}, scope: "global" },
    {},
    "ferrum",
    validatePluginConfigWrite,
  );
  assert.equal(status, 201);
  assert.equal(item.plugin_name, "compression");
  assert.equal(item.scope, "global");
  assert.equal(item.enabled, true);
  assert.equal(list[0].plugin_name, "compression");
  assert.equal(list[0].scope, "global");
});

test("PUT /plugins/config rejects unknown name and keeps the stored plugin_name", () => {
  const list = [{
    id: "plg-1",
    namespace: "ferrum",
    plugin_name: "cors",
    scope: "global",
    enabled: true,
    config: {},
  }];
  const [status, payload] = crud(
    list,
    url,
    "PUT",
    "plg-1",
    { name: "cors", enabled: true, config: {} },
    {},
    "ferrum",
    validatePluginConfigWrite,
  );
  assert.equal(status, 400);
  assert.match(payload.error, UNKNOWN_FIELD_NAME_PATTERN);
  assert.equal(list[0].plugin_name, "cors");
});

test("generic crud still accepts other resources without those write hooks", () => {
  const list = [];
  const [status, item] = crud(
    list,
    url,
    "POST",
    undefined,
    { username: "mobile-app", credentials: { keyauth: [{ key: "k" }] } },
  );
  assert.equal(status, 201);
  assert.equal(item.username, "mobile-app");
  assert.equal(list.length, 1);
  assert.equal(item.labels, undefined);
});

test("provisionerFromHeaders trims a single header and ignores blanks", () => {
  assert.equal(
    provisionerFromHeaders({ "x-ferrum-provisioned-by": "  ferrum-foundry  " }),
    "ferrum-foundry",
  );
  assert.equal(provisionerFromHeaders({}), null);
  assert.equal(provisionerFromHeaders({ "x-ferrum-provisioned-by": "   " }), null);
  assert.equal(
    provisionerFromHeaders({ "x-ferrum-provisioned-by": ["ferrum-nexus", "other"] }),
    "ferrum-nexus",
  );
});

test("stampProvisionedBy fills absent provisioned-by and keeps an explicit value", () => {
  assert.deepEqual(
    stampProvisionedBy({ team: "platform" }, "ferrum-foundry"),
    { team: "platform", "provisioned-by": "ferrum-foundry" },
  );
  assert.deepEqual(
    stampProvisionedBy({ "provisioned-by": "ferrum-nexus", team: "platform" }, "ferrum-foundry"),
    { "provisioned-by": "ferrum-nexus", team: "platform" },
  );
  assert.deepEqual(stampProvisionedBy({}, null), {});
});

test("POST create records provisioned-by from the header when the body omits it", () => {
  const list = [];
  const provisioner = provisionerFromHeaders({
    "x-ferrum-provisioned-by": "ferrum-foundry",
  });
  const [status, item] = crud(
    list,
    url,
    "POST",
    undefined,
    { name: "Orders", listen_path: "/orders" },
    proxyDefaults,
    "ferrum",
    validateProxyWrite,
    provisioner,
  );
  assert.equal(status, 201);
  assert.deepEqual(item.labels, { "provisioned-by": "ferrum-foundry" });
  assert.deepEqual(list[0].labels, { "provisioned-by": "ferrum-foundry" });

  const [getStatus, got] = crud(list, url, "GET", item.id);
  assert.equal(getStatus, 200);
  assert.deepEqual(got.labels, { "provisioned-by": "ferrum-foundry" });

  const [listStatus, page] = crud(list, url, "GET");
  assert.equal(listStatus, 200);
  assert.deepEqual(page.data[0].labels, { "provisioned-by": "ferrum-foundry" });
});

test("POST create keeps an explicit provisioned-by over the header and retains other labels", () => {
  const list = [];
  const [status, item] = crud(
    list,
    url,
    "POST",
    undefined,
    {
      username: "mobile-app",
      labels: { "provisioned-by": "ferrum-nexus", team: "platform" },
    },
    {},
    "ferrum",
    undefined,
    "ferrum-foundry",
  );
  assert.equal(status, 201);
  assert.deepEqual(item.labels, {
    "provisioned-by": "ferrum-nexus",
    team: "platform",
  });
});

test("POST create with header fills provisioned-by while retaining other body labels", () => {
  const list = [];
  const [status, item] = crud(
    list,
    url,
    "POST",
    undefined,
    { name: "Orders Pool", labels: { team: "platform" } },
    {},
    "ferrum",
    undefined,
    "ferrum-foundry",
  );
  assert.equal(status, 201);
  assert.deepEqual(item.labels, {
    team: "platform",
    "provisioned-by": "ferrum-foundry",
  });
});

test("POST create without header or labels omits the labels key", () => {
  const list = [];
  const [status, item] = crud(
    list,
    url,
    "POST",
    undefined,
    { plugin_name: "compression", enabled: true, config: {}, scope: "global" },
    {},
    "ferrum",
    validatePluginConfigWrite,
  );
  assert.equal(status, 201);
  assert.equal(Object.hasOwn(item, "labels"), false);
  assert.equal(Object.hasOwn(list[0], "labels"), false);
});

test("POST create with empty labels and no header omits the labels key", () => {
  const list = [];
  const [status, item] = crud(
    list,
    url,
    "POST",
    undefined,
    { username: "alice", labels: {} },
  );
  assert.equal(status, 201);
  assert.equal(Object.hasOwn(item, "labels"), false);
});

test("PUT does not stamp the header; absent labels preserves the stored map", () => {
  const list = [{
    id: "proxy-1",
    namespace: "ferrum",
    name: "Orders",
    labels: { "provisioned-by": "ferrum-foundry", team: "platform" },
  }];
  const [status, item] = crud(
    list,
    url,
    "PUT",
    "proxy-1",
    { name: "Orders API", auth_mode: "single" },
    proxyDefaults,
    "ferrum",
    validateProxyWrite,
    "ferrum-nexus",
  );
  assert.equal(status, 200);
  assert.equal(item.name, "Orders API");
  assert.deepEqual(item.labels, {
    "provisioned-by": "ferrum-foundry",
    team: "platform",
  });
});

test("PUT with an empty labels map clears labels from the response", () => {
  const list = [{
    id: "upstream-1",
    namespace: "ferrum",
    name: "Orders Pool",
    labels: { "provisioned-by": "ferrum-foundry" },
  }];
  const [status, item] = crud(
    list,
    url,
    "PUT",
    "upstream-1",
    { name: "Orders Pool", labels: {} },
    {},
    "ferrum",
    undefined,
    "ferrum-foundry",
  );
  assert.equal(status, 200);
  assert.equal(Object.hasOwn(item, "labels"), false);
});

test("PUT supplied labels replace the map without filling from the header", () => {
  const list = [{
    id: "plg-1",
    namespace: "ferrum",
    plugin_name: "cors",
    scope: "global",
    enabled: true,
    config: {},
    labels: { "provisioned-by": "ferrum-foundry" },
  }];
  const [status, item] = crud(
    list,
    url,
    "PUT",
    "plg-1",
    {
      plugin_name: "cors",
      scope: "global",
      enabled: true,
      config: {},
      labels: { team: "platform" },
    },
    {},
    "ferrum",
    validatePluginConfigWrite,
    "ferrum-foundry",
  );
  assert.equal(status, 200);
  assert.deepEqual(item.labels, { team: "platform" });
});

test("database mode reports writable admin health and refuses nothing", () => {
  const health = buildHealth("database");
  assert.equal(health.mode, "database");
  assert.equal(health.admin_writes_enabled, true);
  assert.ok(health.database);
  assert.equal(readOnlyModeRefusal("database", "POST", "/proxies"), null);
});

for (const [mode, source] of [["cp", "online"], ["node_agent", "n/a"]]) {
  test(`${mode} /admin/metrics is Edge's no-proxy-state skeleton`, () => {
    const metrics = buildAdminMetrics(mode);
    assert.equal(metrics.gateway.mode, mode);
    assert.equal(typeof metrics.gateway.ferrum_version, "string");
    assert.equal(metrics.gateway.config_source_status, source);
    assert.equal(metrics.gateway.config_last_updated_at, null);
    for (const field of [
      "uptime_seconds", "total_requests", "requests_per_second", "metrics_window_seconds",
      "proxy_count", "consumer_count", "upstream_count", "plugin_config_count",
    ]) {
      assert.equal(metrics.gateway[field], 0, field);
    }
    assert.deepEqual(metrics.gateway.status_codes_total, {});
    assert.deepEqual(metrics.connection_pools, {});
    assert.deepEqual(metrics.caches, {});
    assert.deepEqual(metrics.circuit_breakers, []);
    assert.deepEqual(metrics.health_check, { unhealthy_target_count: 0, unhealthy_targets: [] });
    assert.deepEqual(metrics.load_balancers, { active_connections: [] });
    assert.deepEqual(metrics.consumer_index, {
      total_consumers: 0, key_auth_credentials: 0, basic_auth_credentials: 0, mtls_credentials: 0,
      jwt_credentials: 0, hmac_credentials: 0, identity_credentials: 0,
    });
    assert.deepEqual(metrics.rate_limiting, { tracked_key_count: 0 });
    assert.deepEqual(metrics.adaptive_concurrency, {
      policy_count: 0, tracked_target_count: 0, limit_total: 0, in_flight_total: 0,
    });
    assert.deepEqual(metrics.tcp_connection_throttle, {
      enforcement_scope: "process_local",
      replica_limit_behavior: "configured_limit_per_replica",
      active_connections: 0,
    });
    // Exactly Edge's top-level keys; `database_polling` is optional.
    assert.deepEqual(Object.keys(metrics).sort(), [
      "adaptive_concurrency", "caches", "circuit_breakers", "connection_pools", "consumer_index",
      "gateway", "health_check", "load_balancers", "rate_limiting", "tcp_connection_throttle",
    ]);
    assert.deepEqual(Object.keys(metrics.gateway).sort(), [
      "config_last_updated_at", "config_source_status", "consumer_count", "ferrum_version",
      "metrics_window_seconds", "mode", "plugin_config_count", "proxy_count", "requests_per_second",
      "status_codes_per_second", "status_codes_total", "total_requests", "upstream_count", "uptime_seconds",
    ]);
  });
}

for (const [mode, source] of [["database", "online"], ["file", "n/a"], ["dp", "n/a"], ["mesh", "n/a"]]) {
  test(`${mode} /admin/metrics serves the proxy-backed payload`, () => {
    const metrics = buildAdminMetrics(mode);
    assert.equal(metrics.gateway.mode, mode);
    assert.equal(metrics.gateway.config_source_status, source);
    assert.ok(metrics.gateway.uptime_seconds > 0);
    assert.ok(metrics.gateway.proxy_count > 0);
    assert.equal(typeof metrics.gateway.config_last_updated_at, "string");
    assert.ok(metrics.connection_pools.http);
    assert.ok(metrics.caches.router);
    assert.deepEqual(Object.keys(metrics.adaptive_concurrency).sort(), [
      "in_flight_total", "limit_total", "policy_count", "tracked_target_count",
    ]);
    assert.equal(typeof metrics.tcp_connection_throttle.active_connections, "number");
  });
}

test("the mock's proxy-mode uptime advances with elapsed time", () => {
  assert.equal(mockUptimeSeconds(0), 86423);
  assert.equal(mockUptimeSeconds(59_999), 86423 + 59);
  assert.equal(mockUptimeSeconds(60_000), 86423 + 60);
  assert.ok(buildAdminMetrics("dp").gateway.uptime_seconds >= 86423);
  for (const mode of ["cp", "node_agent"]) {
    assert.equal(buildAdminMetrics(mode, adminMetricsPayload(600_000)).gateway.uptime_seconds, 0);
  }
});

for (const mode of ["database", "file", "dp", "mesh"]) {
  test(`two ${mode} mock samples with constant totals give a zero rate`, () => {
    for (const gapMs of [10_000, 300_000]) {
      const sample = (elapsedMs) => {
        const { gateway } = buildAdminMetrics(mode, adminMetricsPayload(elapsedMs));
        return {
          target: "mock", mode: gateway.mode, timestamp: 1_000_000 + elapsedMs,
          uptimeSeconds: gateway.uptime_seconds, totalRequests: gateway.total_requests,
          statusCodeTotals: gateway.status_codes_total,
        };
      };
      const rates = calculateRequestRates(sample(gapMs), sample(0));
      assert.equal(rates.requestsPerSecond, 0, `${gapMs} ms`);
      assert.ok(Object.values(rates.statusCodesPerSecond).every((rate) => rate === 0));
    }
  });
}

test("file mode reports a read-only admin API with no configured database", () => {
  const health = buildHealth("file");
  assert.equal(health.mode, "file");
  assert.equal(health.admin_writes_enabled, false);
  assert.equal(health.database, undefined);
});

for (const mode of ["file", "dp", "mesh"]) {
  test(`${mode} mode refuses persisted configuration mutations`, () => {
    for (const [method, path] of [
      ["POST", "/proxies"],
      ["PUT", "/proxies/proxy-1"],
      ["DELETE", "/upstreams/upstream-1"],
      ["POST", "/consumers"],
      ["PUT", "/plugins/config/plg-1"],
      ["POST", "/api-specs"],
      ["POST", "/namespaces"],
      ["POST", "/gateway-trust-bundles"],
      ["POST", "/batch"],
      ["POST", "/restore"],
    ]) {
      assert.deepEqual(
        readOnlyModeRefusal(mode, method, path),
        [403, { error: "Admin API is in read-only mode" }],
        `${method} ${path}`,
      );
    }
  });

  test(`${mode} mode refuses managed TLS and ACME material writes`, () => {
    // `admit_non_config_db_write` applies the read-only gate to the independent
    // TLS/ACME stores even though `admin_writes_enabled` does not cover them.
    for (const [method, path] of [
      ["POST", "/admin/tls/certificates"],
      ["PUT", "/admin/tls/certificates/cert-1"],
      ["DELETE", "/admin/tls/ca-bundles/bundle-1"],
      ["POST", "/admin/tls/crls"],
      ["POST", "/admin/tls/ocsp-responses"],
      ["POST", "/admin/tls/jwks"],
      ["POST", "/admin/tls/acme/orders"],
      ["POST", "/admin/tls/acme/orders/order-1/finalize"],
      ["POST", "/admin/tls/acme/renew/cert-1"],
      ["DELETE", "/admin/tls/acme/certificates/cert-1"],
    ]) {
      assert.deepEqual(
        readOnlyModeRefusal(mode, method, path),
        [403, { error: "Admin API is in read-only mode" }],
        `${method} ${path}`,
      );
    }
  });

  test(`${mode} mode still serves reads and non-persisting operations`, () => {
    assert.equal(readOnlyModeRefusal(mode, "GET", "/proxies"), null);
    assert.equal(readOnlyModeRefusal(mode, "GET", "/admin/tls/certificates"), null);
    // `admit_audited_operation` does not apply the read-only gate.
    assert.equal(readOnlyModeRefusal(mode, "POST", "/admin/tls/validate"), null);
    assert.equal(readOnlyModeRefusal(mode, "POST", "/admin/tls/rotate/proxy_https"), null);
    assert.equal(readOnlyModeRefusal(mode, "POST", "/mesh/egress-scope/test"), null);
    assert.equal(readOnlyModeRefusal(mode, "POST", "/backend-capabilities/refresh"), null);
  });
}

test("node_agent is a read-only mode upstream", () => {
  // `src/modes/node_agent.rs` reports `mode: "node_agent"` with
  // `read_only: true`, so it belongs to the same refusal set.
  assert.equal(READ_ONLY_GATEWAY_MODES.has("node_agent"), true);
  assert.deepEqual(readOnlyModeRefusal("node_agent", "POST", "/proxies"), [
    403,
    { error: "Admin API is in read-only mode" },
  ]);
});


// Edge v1.1.1 node agent with `FERRUM_NODE_AGENT_ADMIN_ENABLED=true`: `db`,
// `cached_config` and `proxy_state` are all `None` (#833).
test("node_agent health carries no database or cached configuration", () => {
  const health = buildHealth("node_agent");
  assert.equal(health.mode, "node_agent");
  assert.equal(health.admin_writes_enabled, false);
  assert.equal("database" in health, false);
  // The detailed tier always emits `cached_config`; with none cached it is
  // `{ available: false }`, never omitted.
  assert.deepEqual(health.cached_config, { available: false });
  assert.equal(health.namespace.serving_scope, "no-data-plane");
  assert.equal(buildHealth("database").cached_config.available, true, "other modes keep theirs");
});

// The Status and Audit pages read a snapshot without `cached_config.available`
// as the minimal tier, so a node agent's must still pass as detailed.
test("node_agent health is the detailed tier the UI recognizes", () => {
  const health = buildHealth("node_agent");
  assert.equal(isDetailedHealth(health), true);
  assert.equal("audit_pipeline" in health, false);
  assert.equal(auditCollectionState({ data: health, isLoading: false, isError: false }), "disabled");
});

test("node_agent answers configuration reads, export and restore with Edge's no-database 503s", () => {
  const noCachedConfig = [503, { error: "No database and no cached config available" }];
  for (const path of [
    "/proxies", "/proxies/proxy-orders-api", "/consumers", "/consumers/c-1",
    "/upstreams", "/upstreams/u-1", "/plugins/config", "/plugins/config/plg-1",
    "/gateway-trust-bundles", "/gateway-trust-bundles/tb-1",
  ]) {
    assert.deepEqual(nodeAgentResponse("GET", path), noCachedConfig, path);
  }
  assert.deepEqual(nodeAgentResponse("GET", "/api-specs"), [503, { error: "No database configured" }]);
  assert.deepEqual(nodeAgentResponse("GET", "/gateway-trust/status"), [503, { error: "No database" }]);
  assert.deepEqual(nodeAgentResponse("GET", "/backup"),
    [503, { error: "No database configured and no cached config available" }]);
  // `require_db` runs before the read-only gate.
  assert.deepEqual(nodeAgentResponse("POST", "/restore"), [503, { error: "No database" }]);
  // Writes keep the generic read-only refusal.
  assert.equal(nodeAgentResponse("POST", "/proxies"), null);
  assert.equal(nodeAgentResponse("GET", "/health"), null);
  assert.equal(nodeAgentResponse("GET", "/namespaces"), null);
});

test("node_agent TLS rotation finds no reload watcher", () => {
  assert.deepEqual(nodeAgentResponse("POST", "/admin/tls/rotate/admin"), [404, {
    error: "No active TLS source reload watcher is registered for surface 'admin'",
    requested_surface: "admin", normalized_surface: "admin_https", available_surfaces: [],
  }]);
  assert.equal(nodeAgentResponse("POST", "/admin/tls/rotate/frontend")[1].normalized_surface, "proxy_https");
  assert.deepEqual(nodeAgentResponse("POST", "/admin/tls/rotate/all"), [404, {
    error: "No active TLS source reload watchers are registered and gateway SVID sources are not configured",
    available_surfaces: [],
  }]);
  assert.equal(nodeAgentResponse("POST", "/admin/tls/rotate/svid")[0], 404);
  assert.equal(nodeAgentResponse("POST", "/admin/tls/rotate/bogus")[0], 400);
});

test("MOCK_GATEWAY_MODE=node_agent serves a node agent's answers over HTTP", async () => {
  const env = { ...process.env, MOCK_ADMIN_PORT: "0", MOCK_GATEWAY_MODE: "node_agent" };
  delete env.MOCK_ADMIN_BIND;
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./mock-admin-gateway.mjs", import.meta.url))],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  try {
    let output = "";
    child.stdout.setEncoding("utf8");
    for await (const chunk of child.stdout) {
      output += chunk;
      if (output.includes("\n")) break;
    }
    const base = output.match(MOCK_LISTEN_URL_PATTERN)[1];
    const call = async (method, path) => {
      const response = await fetch(`${base}${path}`, {
        method, headers: { "content-type": "application/json" },
        ...(method === "POST" && { body: "{}" }),
      });
      return [response.status, await response.json()];
    };
    const health = (await call("GET", "/health"))[1];
    assert.equal(health.mode, "node_agent");
    assert.equal("database" in health, false);
    assert.deepEqual(health.cached_config, { available: false });
    assert.equal(isDetailedHealth(health), true);
    assert.deepEqual(await call("GET", "/backup"),
      [503, { error: "No database configured and no cached config available" }]);
    assert.deepEqual(await call("GET", "/proxies"),
      [503, { error: "No database and no cached config available" }]);
    assert.deepEqual(await call("GET", "/gateway-trust-bundles"),
      [503, { error: "No database and no cached config available" }]);
    assert.deepEqual(await call("GET", "/gateway-trust/status"), [503, { error: "No database" }]);
    assert.equal((await call("POST", "/admin/tls/rotate/admin"))[0], 404);
    assert.deepEqual(await call("POST", "/restore"), [503, { error: "No database" }]);
    assert.deepEqual(await call("POST", "/proxies"), [403, { error: "Admin API is in read-only mode" }]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
});

test("API spec binding metadata and raw lookup share namespace isolation", () => {
  const specs = [
    { id: 'spec-a', proxy_id: 'shared', namespace: 'a', content_encoding: 'gzip' },
    { id: 'spec-b', proxy_id: 'shared', namespace: 'b', content_encoding: 'gzip' },
  ];
  const query = new URL('http://localhost/api-specs?proxy_id=shared&limit=2&offset=0');
  assert.deepEqual(apiSpecListResponse(specs, query, 'a'), {
    items: [{ id: 'spec-a', proxy_id: 'shared' }], total: 1, limit: 2, offset: 0, next_offset: null,
  });
  assert.deepEqual(apiSpecByProxyResponse(specs, { 'spec-a': 'openapi: 3.1.0' }, 'a', 'shared'),
    [200, 'openapi: 3.1.0', 'application/yaml']);
  assert.deepEqual(apiSpecByProxyResponse(specs, {}, 'c', 'shared'),
    [404, { error: 'API spec not found' }, 'application/json']);
});

test("runtime overlay distinguishes mesh accepted state from no active overlay", () => {
  assert.equal(runtimeOverlayResponse('mesh')[0], 200);
  assert.equal(runtimeOverlayResponse('mesh')[1].runtime_overlay.fields['ferrum.log.level'].kind, 'string');
  assert.deepEqual(runtimeOverlayResponse('database'), [404, { error: 'No active mesh runtime overlay' }]);
});

test("detailed mock health carries conditional diagnostics and namespace serving scope", () => {
  const db = buildHealth('database');
  assert.equal(db.namespace.serving_scope, 'single-namespace-data-plane');
  assert.equal(db.database_polling.status, 'ok');
  assert.equal('audit_pipeline' in db, false);
  assert.equal(db.logging.stdout, null);
  assert.equal('database_polling' in buildHealth('mesh'), false);
  assert.equal(buildHealth('cp').namespace.active, null);
});

test("item GET carries a strong ETag that changes when the resource does", () => {
  const list = [{ id: "orders", namespace: "ferrum", backend_host: "a.internal", plugins: [] }];
  const [, , first] = crud(list, url, "GET", "orders", {}, proxyDefaults, "ferrum", undefined, undefined, { kind: "proxies" });
  assert.match(first.etag, QUOTED_HEX_32_ETAG_PATTERN);
  crud(list, url, "PUT", "orders", { backend_host: "b.internal" }, proxyDefaults, "ferrum", undefined, undefined, { kind: "proxies", ifMatch: first.etag });
  const [, , second] = crud(list, url, "GET", "orders", {}, proxyDefaults, "ferrum", undefined, undefined, { kind: "proxies" });
  assert.notEqual(second.etag, first.etag);
});

test("a stale If-Match is refused with 412 and writes nothing", () => {
  const list = [{ id: "orders", namespace: "ferrum", backend_host: "a.internal", plugins: [] }];
  const stale = resourceEtag("proxies", list[0]);
  list[0] = { ...list[0], backend_host: "b.internal" };

  const [putStatus] = crud(list, url, "PUT", "orders", { backend_host: "c.internal" }, proxyDefaults, "ferrum", undefined, undefined, { kind: "proxies", ifMatch: stale });
  const [deleteStatus] = crud(list, url, "DELETE", "orders", {}, proxyDefaults, "ferrum", undefined, undefined, { kind: "proxies", ifMatch: stale });

  assert.equal(putStatus, 412);
  assert.equal(deleteStatus, 412);
  assert.equal(list[0].backend_host, "b.internal");
});

test("404 takes precedence over the precondition", () => {
  const [status] = crud([], url, "PUT", "missing", {}, proxyDefaults, "ferrum", undefined, undefined, { kind: "proxies", ifMatch: '"anything"' });
  assert.equal(status, 404);
});

test("proxy plugin associations are tagged order-independently", () => {
  const a = { id: "p", namespace: "ferrum", plugins: [{ plugin_config_id: "x" }, { plugin_config_id: "y" }] };
  const b = { ...a, plugins: [...a.plugins].reverse() };
  assert.equal(resourceEtag("proxies", a), resourceEtag("proxies", b));
  assert.notEqual(resourceEtag("proxies", a), resourceEtag("upstreams", a));
  assert.notEqual(resourceEtag("proxies", a), resourceEtag("proxies", { ...a, namespace: "other" }));
});

test("If-Match parsing follows Edge: *, lists, strong comparison, malformed is 400", () => {
  const current = '"abc"';
  assert.equal(evaluateIfMatch(undefined, current), null);
  assert.equal(evaluateIfMatch("*", current), null);
  assert.equal(evaluateIfMatch('"x", "abc"', current), null);
  assert.equal(evaluateIfMatch('"a,b", "abc"', current), null);
  assert.equal(evaluateIfMatch('W/"abc"', current)?.[0], 412);
  assert.equal(evaluateIfMatch('"x"', current)?.[0], 412);
  assert.equal(evaluateIfMatch("", current)?.[0], 400);
  assert.equal(evaluateIfMatch("abc", current)?.[0], 400);
});

test("If-Match on a route that does not evaluate it is refused, not ignored", () => {
  assert.equal(ifMatchRouteRefusal("POST", "/proxies", '"x"')?.[0], 400);
  assert.equal(ifMatchRouteRefusal("POST", "/batch", '"x"')?.[0], 400);
  assert.equal(ifMatchRouteRefusal("PATCH", "/consumers/c/credentials/keyauth", '"x"')?.[0], 400);
  assert.equal(ifMatchRouteRefusal("POST", "/consumers/c/credentials/keyauth/0", '"x"')?.[0], 400);
  assert.equal(ifMatchRouteRefusal("PUT", "/gateway-trust-bundles/t", '"x"')?.[0], 400);
  assert.equal(ifMatchRouteRefusal("PUT", "/proxies/p", '"x"'), null);
  assert.equal(ifMatchRouteRefusal("DELETE", "/plugins/config/c", '"x"'), null);
  // ferrum-edge#7393: the credential endpoints take the consumer's tag.
  for (const method of ["PUT", "POST", "DELETE"]) {
    assert.equal(ifMatchRouteRefusal(method, "/consumers/c/credentials/keyauth", '"x"'), null);
  }
  assert.equal(ifMatchRouteRefusal("DELETE", "/consumers/c/credentials/keyauth/0", '"x"'), null);
  assert.equal(ifMatchRouteRefusal("GET", "/proxies/p", '"x"'), null);
  assert.equal(ifMatchRouteRefusal("POST", "/proxies", undefined), null);
});

test("an indexed credential delete from a stale read removes nothing (ferrum-edge#7393)", () => {
  const consumer = {
    id: "c", namespace: "ferrum", username: "c", updated_at: "v1",
    credentials: { keyauth: [{ key: "compromised" }, { key: "healthy" }] },
  };
  const selected = resourceEtag("consumers", consumer);
  // Another writer removes the compromised key and appends a new one.
  const [removed] = credentialWrite(consumer, "DELETE", "keyauth", "0", undefined);
  assert.equal(removed, 200);
  consumer.credentials.keyauth.push({ key: "appended" });
  consumer.updated_at = "v2";
  // The operator's delete of index 0, selected from the first read, is refused.
  const [status] = credentialWrite(consumer, "DELETE", "keyauth", "0", selected);
  assert.equal(status, 412);
  assert.deepEqual(consumer.credentials.keyauth.map((entry) => entry.key), ["healthy", "appended"]);
  // From a fresh read the same request removes exactly the selected entry.
  const [current] = credentialWrite(consumer, "DELETE", "keyauth", "1", resourceEtag("consumers", consumer));
  assert.equal(current, 200);
  assert.deepEqual(consumer.credentials.keyauth.map((entry) => entry.key), ["healthy"]);
  assert.equal(credentialWrite(consumer, "DELETE", "keyauth", "0", "unquoted")[0], 400);
});

test("GET /plugins/config?proxy_id= pages the filtered set in the request namespace", () => {
  const list = [
    { id: "a", namespace: "ferrum", scope: "proxy", proxy_id: "orders" },
    { id: "b", namespace: "ferrum", scope: "global", proxy_id: null },
    { id: "c", namespace: "ferrum", scope: "proxy", proxy_id: "orders" },
    { id: "d", namespace: "other", scope: "proxy", proxy_id: "orders" },
    { id: "e", namespace: "ferrum", scope: "proxy", proxy_id: "billing" },
  ];
  const kind = { kind: "plugins/config" };
  const filtered = new URL("http://127.0.0.1/plugins/config?proxy_id=orders&offset=1&limit=1");
  const [status, page] = crud(list, filtered, "GET", undefined, {}, {}, "ferrum", undefined, undefined, kind);
  assert.equal(status, 200);
  assert.deepEqual(page.data.map((row) => row.id), ["c"]);
  assert.equal(page.pagination.total, 2);

  const unknown = new URL("http://127.0.0.1/plugins/config?proxy_id=nobody");
  const [unknownStatus, empty] = crud(list, unknown, "GET", undefined, {}, {}, "ferrum", undefined, undefined, kind);
  assert.equal(unknownStatus, 200);
  assert.deepEqual(empty, { data: [], pagination: { offset: 0, limit: 100, total: 0 } });

  for (const invalid of ["-orders", "has space", "x".repeat(255)]) {
    const bad = new URL(`http://127.0.0.1/plugins/config?proxy_id=${encodeURIComponent(invalid)}`);
    const [badStatus] = crud(list, bad, "GET", undefined, {}, {}, "ferrum", undefined, undefined, kind);
    assert.equal(badStatus, 400, JSON.stringify(invalid));
  }

  // Only plugin configs take the filter; other lists ignore the parameter.
  const [, proxies] = crud(list, filtered, "GET", undefined, {}, {}, "ferrum", undefined, undefined, { kind: "proxies" });
  assert.equal(proxies.pagination.total, 4);
});

test("upstream health checks follow the Edge v0.9.7 path and payload rules", () => {
  const upstream = (active) => ({ name: "orders", targets: [], health_checks: { active } });
  assert.equal(validateUpstreamWrite(upstream({ http_path: "/health" })), null);
  assert.equal(validateUpstreamWrite(upstream({ probe_type: "udp", udp_probe_payload: "00ff" })), null);
  assert.equal(validateUpstreamWrite(upstream({ probe_type: "udp", udp_probe_payload: null })), null);
  assert.equal(validateUpstreamWrite(upstream({ probe_type: "udp", udp_probe_payload: "" })), null);
  assert.equal(validateUpstreamWrite({ name: "orders", targets: [] }), null);
  assert.match(validateUpstreamWrite(upstream({ http_path: "health" })).error, HTTP_PATH_PATTERN);
  assert.match(validateUpstreamWrite(upstream({ http_path: "@169.254.169.254/" })).error, HTTP_PATH_PATTERN);
  assert.match(validateUpstreamWrite(upstream({ udp_probe_payload: "abc" })).error, UDP_PROBE_PAYLOAD_PATTERN);
  assert.match(validateUpstreamWrite(upstream({ udp_probe_payload: "zz" })).error, UDP_PROBE_PAYLOAD_PATTERN);

  const list = [];
  const [status] = crud(list, url, "POST", undefined, upstream({ http_path: "health" }), {}, "ferrum", validateUpstreamWrite);
  assert.equal(status, 400);
  assert.equal(list.length, 0);
});

test("upstream writes refuse mesh-projected fields like Edge and accept the read without them", () => {
  const read = {
    id: "orders", namespace: "ferrum", name: "Orders", algorithm: "round_robin", targets: [],
    subsets: [
      { name: "v1", labels: { version: "v1" }, traffic_policy: null },
      {
        name: "v2", labels: { version: "v2" },
        traffic_policy: {
          load_balancer_algorithm: "least_connections",
          tls: { mode: "simple", insecure_skip_verify: false },
          connect_timeout_ms: 1500,
          passive_health_check: { unhealthy_threshold: 5 },
        },
      },
    ],
  };
  // Echoing the read is refused, naming the first projected field.
  assert.match(validateUpstreamWrite(read).error, SUBSET_TLS_PROJECTED_PATTERN);
  for (const field of MESH_PROJECTED_SUBSET_POLICY_FIELDS) {
    const body = { ...read, subsets: [{ name: "v1", labels: {}, traffic_policy: { [field]: 1 } }] };
    assert.equal(
      validateUpstreamWrite(body).error,
      `subsets[0].traffic_policy.${field} is projected from a mesh DestinationRule and cannot be set directly via the admin API`,
    );
  }
  assert.match(validateUpstreamWrite({ ...read, subsets: undefined, port_overrides: { 8443: {} } }).error,
    PORT_OVERRIDES_PROJECTED_PATTERN);

  // The same read with only the operator-writable fields is accepted; a
  // `null` or empty projection is not a value.
  const writable = {
    ...read,
    subsets: [read.subsets[0], {
      name: "v2", labels: { version: "v2" },
      traffic_policy: { load_balancer_algorithm: "least_connections", tls: null },
    }],
    port_overrides: {},
    source_labels: {},
    locality_lb_strict: false,
  };
  assert.equal(validateUpstreamWrite(writable), null);
  const list = [structuredClone(read)];
  const [refused] = crud(list, url, "PUT", "orders", read, {}, "ferrum", validateUpstreamWrite);
  assert.equal(refused, 400);
  const [status, saved] = crud(list, url, "PUT", "orders", writable, {}, "ferrum", validateUpstreamWrite);
  assert.equal(status, 200);
  assert.equal(saved.subsets[1].traffic_policy.load_balancer_algorithm, "least_connections");
});

test("a plugin DELETE detaches its proxies, and a stale If-Match changes neither collection", () => {
  const plugin = { id: "group", namespace: "ferrum", plugin_name: "cors", scope: "proxy_group" };
  const member = (id, namespace = "ferrum") => ({
    id, namespace, updated_at: "t0",
    plugins: [{ plugin_config_id: "group" }, { plugin_config_id: "other" }],
  });
  const proxies = [member("p1"), member("p2"), member("p3", "elsewhere")];
  const configs = [plugin];
  const url = new URL("http://mock/plugins/config/group?expected_proxy_ids=p1,p2");
  const before = structuredClone(proxies);

  // The association precondition is required and parsed first (forge-ops #569).
  const [missing] = crud(configs, new URL("http://mock/plugins/config/group"), "DELETE", "group", undefined, {}, "ferrum", undefined, undefined, {
    kind: "plugins/config",
    proxies,
  });
  assert.equal(missing, 400);

  const [refused] = crud(configs, url, "DELETE", "group", undefined, {}, "ferrum", undefined, undefined, {
    kind: "plugins/config",
    ifMatch: '"stale"',
    proxies,
  });
  assert.equal(refused, 412);
  assert.equal(configs.length, 1);
  assert.deepEqual(proxies, before);

  // An expected set missing a referencing proxy refuses the same way.
  const tag = resourceEtag("plugins/config", plugin);
  const [unexpected] = crud(configs, new URL("http://mock/plugins/config/group?expected_proxy_ids=p1"), "DELETE", "group", undefined, {}, "ferrum", undefined, undefined, {
    kind: "plugins/config",
    ifMatch: tag,
    proxies,
  });
  assert.equal(unexpected, 412);
  assert.equal(configs.length, 1);
  assert.deepEqual(proxies, before);

  const [status] = crud(configs, url, "DELETE", "group", undefined, {}, "ferrum", undefined, undefined, {
    kind: "plugins/config",
    ifMatch: tag,
    proxies,
  });
  assert.equal(status, 204);
  detachDeletedPluginConfig(proxies, "ferrum", "group");
  assert.equal(configs.length, 0);
  for (const id of ["p1", "p2"]) {
    const proxy = proxies.find((entry) => entry.id === id);
    assert.deepEqual(proxy.plugins, [{ plugin_config_id: "other" }]);
    assert.notEqual(proxy.updated_at, "t0");
  }
  // Another namespace's same-id association is untouched.
  assert.deepEqual(proxies.find((entry) => entry.id === "p3"), before[2]);
});

// Issue #663: the mock's namespace description rule matches Edge's, written
// independently of shared/namespace.js.
test("namespace descriptions are trimmed and counted as Edge does", () => {
  // 1030 characters with 10 leading spaces is 1020 after trimming.
  assert.equal(
    validateNamespaceBody({ name: "team", description: `${" ".repeat(10)}${"d".repeat(1020)}` }, true),
    null,
  );
  assert.equal(
    validateNamespaceBody({ name: "team", description: "d".repeat(1025) }, true),
    "description must be at most 1024 characters",
  );
  // Counted in scalar values, so an astral character is one, not two.
  assert.equal(validateNamespaceBody({ name: "team", description: "😀".repeat(1024) }, true), null);
  assert.equal(
    validateNamespaceBody({ name: "team", description: "ok \ud800 not" }, true),
    "description must be valid Unicode",
  );
  // NEXT LINE is Unicode White_Space and is trimmed; the BOM is not.
  assert.equal(normalizeNamespaceDescription("\u0085 billing \u0085"), "billing");
  assert.equal(normalizeNamespaceDescription("\ufeffbilling"), "\ufeffbilling");
  assert.equal(normalizeNamespaceDescription(null), "");
});

// Issue #685: the mock admin API is writable and unauthenticated, so it binds
// loopback unless MOCK_ADMIN_BIND says otherwise, and logs the address it
// actually listens on.
test("the mock admin API listens on loopback by default", async () => {
  const env = { ...process.env, MOCK_ADMIN_PORT: "0" };
  delete env.MOCK_ADMIN_BIND;
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./mock-admin-gateway.mjs", import.meta.url))],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  try {
    let output = "";
    child.stdout.setEncoding("utf8");
    for await (const chunk of child.stdout) {
      output += chunk;
      if (output.includes("\n")) break;
    }
    assert.match(output, LOOPBACK_LISTEN_LOG_PATTERN);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
});

test("credential routes address the consumer in the request namespace only (#713 sol F1)", () => {
  const list = [
    { id: "alice", namespace: "ferrum", credentials: { keyauth: [{ key: "a" }] } },
    { id: "alice", namespace: "tenant-b", credentials: { keyauth: [{ key: "b" }] } },
  ];
  assert.equal(findConsumerInNamespace(list, "alice", "tenant-b"), list[1]);
  assert.equal(findConsumerInNamespace(list, "alice", "tenant-c"), undefined);
});

test("an indexed revoke under another namespace neither reads nor mutates the consumer over HTTP", async () => {
  const env = { ...process.env, MOCK_ADMIN_PORT: "0" };
  delete env.MOCK_ADMIN_BIND;
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./mock-admin-gateway.mjs", import.meta.url))],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  try {
    let output = "";
    child.stdout.setEncoding("utf8");
    for await (const chunk of child.stdout) {
      output += chunk;
      if (output.includes("\n")) break;
    }
    const base = output.match(MOCK_LISTEN_URL_PATTERN)[1];
    const call = (method, path, namespace, headers = {}) =>
      fetch(`${base}${path}`, { method, headers: { "x-ferrum-namespace": namespace, ...headers } });

    // tenant-a has no consumer-mobile-app: its detail read and its revoke are 404.
    assert.equal((await call("GET", "/consumers/consumer-mobile-app", "tenant-a")).status, 404);
    const own = await call("GET", "/consumers/consumer-mobile-app", "ferrum");
    assert.equal(own.status, 200);
    const tag = own.headers.get("etag");
    const foreign = await call("DELETE", "/consumers/consumer-mobile-app/credentials/keyauth/0",
      "tenant-a", { "if-match": tag });
    assert.equal(foreign.status, 404);
    const after = await (await call("GET", "/consumers/consumer-mobile-app", "ferrum")).json();
    assert.equal(after.credentials.keyauth.length, 2, "the ferrum consumer is untouched");
    assert.equal((await call("GET", "/consumers/consumer-mobile-app", "ferrum")).headers.get("etag"), tag);

    // Managed TLS item reads return a strong ETag and PUT honors If-Match.
    const listResp = await fetch(`${base}/admin/tls/certificates`);
    assert.equal(listResp.status, 200);
    const listJson = await listResp.json();
    const certId = listJson.data[0].id;
    const itemResp = await fetch(`${base}/admin/tls/certificates/${certId}`);
    assert.equal(itemResp.status, 200);
    const certEtag = itemResp.headers.get("etag");
    assert.ok(certEtag && certEtag.startsWith('"'), "managed TLS GET returns a strong ETag");
    const itemJson = await itemResp.json();
    assert.equal(itemJson.id, certId);
    const stalePut = await fetch(`${base}/admin/tls/certificates/${certId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "if-match": '"stale-etag"' },
      body: JSON.stringify({ name: "Rotated" }),
    });
    assert.equal(stalePut.status, 412);
    const okPut = await fetch(`${base}/admin/tls/certificates/${certId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "if-match": certEtag },
      body: JSON.stringify({ name: "Rotated" }),
    });
    assert.equal(okPut.status, 200);
    assert.equal((await okPut.json()).name, "Rotated");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
});
