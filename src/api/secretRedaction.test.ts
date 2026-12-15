/* ------------------------------------------------------------------ */
/*  Echoed secrets on every secret-bearing write (#478)               */
/* ------------------------------------------------------------------ */

/**
 * A gateway refusal can repeat the value it refused. Consumer create, plugin
 * configuration writes, upstream writes, and TLS key material all send
 * secrets, so each failure must reach the page with every submitted
 * secret replaced by `[REDACTED]` — before any trimming or truncation — must
 * raise the global popup (the "Outcome unknown" dialog included) only with its
 * body redacted the same way, and must not keep the request, its options, or a
 * `cause`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApiError,
  ConsumerCreate,
  PluginConfigCreate,
  ProxyCreate,
  UpstreamCreate,
} from "./types";
import {
  getApiErrorDetail,
  getApiErrorMessage,
  getCommittedWrite,
  isUnobservedWrite,
  setApiErrorHandler,
  UnboundNamespaceError,
} from "./client";
import { isPreconditionFailed } from "./conditionalWrite";
import { resetGatewayMetadata, setApplyStatusFetcher } from "./gatewayMetadata";
import { classifyUnobservedOutcome, MutationOutcomeUnknownError } from "./mutationOutcome";
import * as apiSpecs from "./apiSpecs";
import * as consumers from "./consumers";
import * as ops from "./ops";
import * as plugins from "./plugins";
import * as proxies from "./proxies";
import * as tls from "./tls";
import * as upstreams from "./upstreams";
import {
  pluginConfigSecrets,
  pluginTriggerSecrets,
  redactionForms,
  RedactedWriteError,
  redactSubmitted,
  redactWriteFailure,
  secretValues,
  type Secrets,
  specDocumentSecrets,
  yamlScalars,
} from "./secretRedaction";

class BasedRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(
      typeof input === "string" && input.startsWith("/")
        ? new URL(input, "http://localhost")
        : input,
      init,
    );
  }
}

const scope = { namespace: "tenant-a" };

// Deterministic but non-repeating, so any fragment of it is distinctive.
const LONG = Array.from({ length: 1000 }, (_, i) => ((i * 2654435761) % 36).toString(36)).join("");
const QUOTED = 'synthetic "quoted" \\ backslash secret 0123456789';
const PADDED = "   synthetic padded secret 0123456789abcdef   ";
const PEM = [
  "-----BEGIN PRIVATE KEY-----",
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7syntheticAAAA",
  "c3ludGhldGljLXByaXZhdGUta2V5LW1hdGVyaWFsLWZvci10ZXN0cy1vbmx5BBBB",
  "-----END PRIVATE KEY-----",
  "",
].join("\n");
const CERT = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
// A draft whose opening armor is one dash short still carries the key bytes.
const DAMAGED_PEM = PEM.replace("-----BEGIN PRIVATE KEY-----", "-----BEGIN PRIVATE KEY----");
/** A known plugin whose sensitivity table names no rules, carrying `key` nested. */
const meshDispatch = (key: string): PluginConfigCreate => ({
  plugin_name: "mesh_route_dispatch",
  scope: "global",
  config: {
    rules: [{ destination: { host: "orders.mesh", backend_tls: { client_key_path: key } } }],
  },
} as PluginConfigCreate);

/** Every form and every 32-character window of `value` that must not survive. */
function fragments(value: string): string[] {
  const found = [value.trim(), JSON.stringify(value.trim()).slice(1, -1)];
  for (let start = 0; start + 32 <= value.length; start += 16) {
    found.push(value.slice(start, start + 32));
  }
  return found;
}

/** Every place the failure could still carry the secret. */
async function exposure(error: unknown): Promise<string> {
  const record = error as Record<string, unknown>;
  return [
    (error as Error).message,
    await getApiErrorMessage(error, "fallback"),
    await getApiErrorDetail(error),
    JSON.stringify(record.data ?? null),
  ].join("\n");
}

function expectRedacted(text: string, secret: string): void {
  expect(text).toContain("[REDACTED]");
  for (const fragment of fragments(secret)) expect(text).not.toContain(fragment);
}

/**
 * The one popup the failure raised: the gateway's status and the request's
 * URL, with no fragment of `secret` in its body or its outcome's detail.
 */
function expectRedactedReport(secret: string, statusCode: number, path: string): ApiError {
  expect(reported).toHaveLength(1);
  const [report] = reported;
  expect(report.statusCode).toBe(statusCode);
  expect(new URL(report.url).pathname).toBe(path);
  expectRedacted(`${report.body}\n${report.outcome?.detail ?? "[REDACTED]"}`, secret);
  // An echo inside a field that is itself JSON is escaped twice once the body
  // is serialized for the popup.
  const twice = JSON.stringify(JSON.stringify(secret.trim()).slice(1, -1)).slice(1, -1);
  expect(report.body).not.toContain(twice);
  return report;
}

/** Nothing on the error still references the request or the ky error. */
function expectDetached(error: unknown): void {
  expect(error).toBeInstanceOf(RedactedWriteError);
  expect(error).not.toHaveProperty("request");
  expect(error).not.toHaveProperty("options");
  expect((error as Error).cause).toBeUndefined();
}

const sent: { method: string; path: string; body: string }[] = [];
const reported: ApiError[] = [];
let respond: (request: Request, body: string) => Response;

beforeEach(() => {
  sent.length = 0;
  reported.length = 0;
  resetGatewayMetadata();
  setApiErrorHandler((error) => reported.push(error));
  vi.stubGlobal("Request", BasedRequest);
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    const body = await request.text();
    sent.push({ method: request.method, path: new URL(request.url).pathname, body });
    return respond(request, body);
  }));
});

afterEach(() => {
  setApiErrorHandler(undefined);
  resetGatewayMetadata();
  vi.unstubAllGlobals();
});

/** A gateway that repeats `secret` raw, JSON-escaped, and as a whole field. */
function echo(secret: string, status = 400) {
  respond = () => Response.json({
    error: `rejected ${secret}`,
    code: secret,
    details: JSON.stringify({ value: secret }),
    [secret]: "echoed as a key",
  }, { status });
}

function consumerWith(key: string): ConsumerCreate {
  return { username: "alice", credentials: { keyauth: [{ key }] } };
}

function pluginWith(secret: string): PluginConfigCreate {
  return {
    plugin_name: "http_logging",
    scope: "global",
    config: { endpoint_url: "http://collector.internal", auth: { client_secret: secret } },
  };
}

/** A classification with nothing left unclassified, as a sorted list. */
function classifiedValues(secrets: Secrets): string[] {
  expect(secrets.tokens).toEqual([]);
  return [...secrets.values].sort();
}

describe("secretValues", () => {
  it("takes every string under a credential-shaped field, at any depth, and nothing else", () => {
    expect(classifiedValues(secretValues({
      username: "alice",
      acl_groups: ["admins"],
      credentials: { keyauth: [{ key: "k-1" }], hmac_auth: [{ secret: "h-1" }] },
      config: {
        header_name: "x-api-key",
        client_secret: "cs-1",
        providers: [{ issuer: "https://idp.internal", clientSecret: "cs-2" }],
        headers: { "x-honeycomb-team": "hc-1" },
        accessKey: "ak-1",
        webhook_url: "https://hooks.internal/T0/B0",
      },
    }))).toEqual(["ak-1", "cs-1", "cs-2", "h-1", "hc-1", "https://hooks.internal/T0/B0",
      "k-1"].sort());
  });

  it("takes the credential-bearing parts of a URL anywhere, but not a bare origin", () => {
    expect(classifiedValues(secretValues({ endpoint: "https://collector.internal:4318" })))
      .toEqual([]);
    expect(classifiedValues(secretValues({ endpoint: "https://collector.internal/" }))).toEqual([]);
    expect(classifiedValues(secretValues({ redis_url: "redis://user:pa55@cache.internal:6379/0" })))
      .toEqual(["redis://user:pa55@cache.internal:6379/0", "user:pa55", "/0"].sort());
    expect(classifiedValues(secretValues({ endpoint: "https://logs.internal/v1/push/t0ken?code=c0de" })))
      .toEqual(["https://logs.internal/v1/push/t0ken?code=c0de", "/v1/push/t0ken?code=c0de"].sort());
  });

  it("does not treat a path to key material as the material", () => {
    expect(classifiedValues(secretValues({ backend_tls_client_key_path: "/etc/ferrum/client.key" })))
      .toEqual([]);
    expect(classifiedValues(secretValues({ backend_tls_server_ca_cert_path: "system://" })))
      .toEqual([]);
  });

  it("takes inline PEM in a material-location field as the material (#612)", () => {
    expect(classifiedValues(secretValues({ backend_tls_client_key_path: PEM }))).toEqual([PEM]);
    expect(classifiedValues(secretValues({ backend_tls_client_key_path: DAMAGED_PEM })))
      .toEqual([DAMAGED_PEM]);
    expect(classifiedValues(secretValues({
      backend_tls_client_cert_path: CERT,
      backend_tls_server_ca_cert_path: "/etc/ferrum/ca.pem",
    }))).toEqual([CERT]);
  });

  it("redacts each substantial line of a multi-line value, but not the PEM armor", () => {
    const forms = redactionForms([PEM]).substrings;
    expect(forms).toContain(PEM.split("\n")[1]);
    expect(forms).toContain(PEM.split("\n")[2]);
    expect(forms).not.toContain("");
    expect(forms).not.toContain("-----BEGIN PRIVATE KEY-----");
    expect(forms).not.toContain("-----END PRIVATE KEY-----");
    expect(redactionForms([CERT]).substrings).not.toContain("-----BEGIN CERTIFICATE-----");
  });
});

describe("plugin configurations follow Ferrum Edge's projection", () => {
  it.each([
    ["ai_semantic_cache", { semantic_embedding_auth_header: "Api-Key emb-1" }, ["Api-Key emb-1"]],
    ["proxy_alerts", {
      channels: [{ type: "webhook", url: "https://alerts.internal", body_template: "{\"rk\":\"rk-1\"}" }],
    }, ['{"rk":"rk-1"}']],
    ["proxy_alerts", {
      channels: { pager: { url: "https://alerts.internal", body_template: "rk-2" } },
    }, ["rk-2"]],
    // Edge main's native PagerDuty and Opsgenie channels (ferrum-edge#7613),
    // ahead of the pinned table: Foundry's field-name floor already takes both
    // keys, and the URL sweep the credential-bearing parts of an `api_url`.
    ["proxy_alerts", {
      channels: [
        {
          type: "pagerduty",
          routing_key: "pd-routing-1",
          api_url: "https://events.pd.internal/v2/enqueue?tenant=pdq-1",
        },
        { type: "opsgenie", api_key: "og-key-1", api_url: "https://api.og.internal" },
      ],
    }, [
      "https://events.pd.internal/v2/enqueue?tenant=pdq-1",
      "/v2/enqueue?tenant=pdq-1",
      "og-key-1",
      "pd-routing-1",
    ]],
    ["api_chargeback_sink", {
      clickhouse: { url: "https://ch.internal:8443", insert_query_params: { quota_hint: "q-1" } },
    }, ["q-1"]],
    ["otel_tracing", { headers: { "x-honeycomb-team": "hc-1" }, service_name: "edge" }, ["hc-1"]],
    ["serverless_function", { azure_function_key: "fk-1", provider: "azure" }, ["fk-1"]],
    ["loki_logging", { authorization_header: "Basic b64-1", batch_size: "100" }, ["Basic b64-1"]],
    // Rules Edge v0.9.20 adds to its projection (plugin_config_projection.rs).
    ["request_transformer", {
      rules: [{ operation: "add", target: "header", key: "X-Upstream-Auth", value: "Bearer up-1" }],
    }, ["Bearer up-1", "X-Upstream-Auth"]],
    ["mesh_route_dispatch", {
      rules: [{ request_transform: [{ operation: "set", value: "rt-1" }] }],
    }, ["rt-1"]],
    ["response_mock", {
      rules: [{ match: { query_params: { variant: "q-1" } }, status_code: 200 }],
    }, ["q-1"]],
    ["fault_injection", { match: { headers: { "x-chaos": "chaos-1" } } }, ["chaos-1"]],
    ["waf", { global_exemptions: { header_present: { "x-scan-bypass": "bypass-1" } } }, ["bypass-1"]],
    ["ws_logging", {
      endpoint_url: "wss://collector.internal",
      custom_headers: { "x-collector": "wl-1" },
    }, ["wl-1"]],
    ["ldap_auth", { failover_ldap_urls: ["ldap2.internal/t0ken"] }, ["ldap2.internal/t0ken"]],
    // Rules Edge v0.9.21 adds to its projection (plugin_config_projection.rs, #728).
    ["request_termination", { trigger: { header: "x-maint", header_value: "maint-tok-1" } }, ["maint-tok-1"]],
    ["transaction_debugger", { capture_request_header_value: "dbg-tok-1", log_request_body: false }, ["dbg-tok-1"]],
    ["ai_semantic_firewall", { privacy: { snippet_hash_salt: "salt-1" } }, ["salt-1"]],
    ["waf", {
      custom_rules: [{ conditions: { headers: { "x-allow": "w-1" } } }],
      rule_overrides: { r1: { conditions: { headers: { "x-override": "w-2" } } } },
    }, ["w-1", "w-2"]],
    ["openapi_validator", { bypass: { header_present: { "x-skip": "ov-1" } } }, ["ov-1"]],
    ["ai_tool_governor", {
      approval: { endpoint_url: "https://approve.internal", headers: { "x-approve": "atg-1" } },
    }, ["atg-1"]],
    ["mcp_gateway", {
      servers: { docs: { upstream_url: "https://mcp.internal", headers: { "x-mcp-key": "mcp-1" } } },
    }, ["mcp-1"]],
    ["opa", { opa_host: "https://opa.internal:8181/v1/secret-tenant" }, [
      "https://opa.internal:8181/v1/secret-tenant",
      "/v1/secret-tenant",
    ]],
    ["opa", { opa_host: "opa.internal/t0ken" }, ["opa.internal/t0ken"]],
    ["request_mirror", { mirror_host: "127.0.0.1", mirror_path: "/ingest/tok-1" }, ["/ingest/tok-1"]],
    ["request_mirror", { mirror_host: "127.0.0.1", mirror_path: "/" }, []],
    ["request_mirror", { mirror_host: "127.0.0.1", mirror_path: "" }, []],
    ["mesh_route_dispatch", {
      rules: [{
        match: {
          headers: { "x-tok": { exact: "mh-1" } },
          without_headers: { "x-neg": "mn-1" },
          query_params: { code: { prefix: "mq-1" } },
        },
        rewrite: { uri: "/internal/tok-2" },
      }],
    }, ["/internal/tok-2", "mh-1", "mn-1", "mq-1"]],
    ["mesh_route_dispatch", { rules: [{ rewrite: { uri: "/" } }] }, []],
    ["udp_logging", {
      dtls_key_path: "/etc/ferrum/dtls.key",
      dtls_cert_path: "/etc/ferrum/dtls.crt",
      dtls_ca_cert_path: "system://",
    }, []],
    ["udp_logging", { dtls_key_path: PEM }, [PEM]],
    ["udp_logging", { dtls_key_path: "/etc/ferrum/dtls\u0007.key" }, ["/etc/ferrum/dtls\u0007.key"]],
    ["jwks_auth", { redis_url: "cache.internal/dpop" }, ["cache.internal/dpop"]],
    ["hmac_auth", { redis_url: "cache.internal/replay" }, ["cache.internal/replay"]],
    ["soap_ws_security", {
      saml: { trusted_signing_certs: ["/etc/ferrum/idp.pem", CERT] },
      redis_url: "cache.internal/nonce",
    }, ["cache.internal/nonce"]],
    ["mesh_authz", {
      mesh_policies: [{ rules: [{ when: [{ values: ["v-1"], not_values: ["nv-1"] }] }] }],
      mesh_slice: {
        ext_authz_providers: [{ path_prefix: "/check/tok-1" }],
        multi_cluster: { federation_endpoint: "fed.internal/tok-2" },
      },
    }, ["/check/tok-1", "fed.internal/tok-2", "nv-1", "v-1"]],
  ])("%s: takes the paths Edge redacts and nothing else", (plugin, config, expected) => {
    expect(classifiedValues(pluginConfigSecrets(plugin, config))).toEqual([...expected].sort());
  });

  it("takes every kafka producer property off Edge's safe list, a PEM key included", () => {
    const secrets = secretValues({
      plugin_name: "kafka_logging",
      config: {
        broker_list: "kafka.internal:9092",
        topic: "edge-logs",
        producer_config: {
          "ssl.key.pem": PEM,
          "sasl.oauthbearer.config": "principal=edge secret=s-1",
          acks: "all",
          "compression.type": "zstd",
        },
      },
    });
    expect(classifiedValues(secrets)).toEqual([PEM, "principal=edge secret=s-1"].sort());
    const forms = redactionForms(secrets).substrings;
    expect(forms).toContain(PEM.split("\n")[1]);
    expect(forms).not.toContain("all");
    expect(forms).not.toContain("-----BEGIN PRIVATE KEY-----");
  });

  it("fails closed where Edge does: a scalar where a map is expected, a non-URL endpoint", () => {
    expect(classifiedValues(pluginConfigSecrets("kafka_logging", { producer_config: "ssl.key.pem=pk-1" })))
      .toEqual(["ssl.key.pem=pk-1"]);
    expect(classifiedValues(pluginConfigSecrets("opa", { headers: "Bearer opa-1" })))
      .toEqual(["Bearer opa-1"]);
    expect(classifiedValues(pluginConfigSecrets("http_logging", { endpoint_url: "collector.internal/t0ken" })))
      .toEqual(["collector.internal/t0ken"]);
    expect(classifiedValues(pluginConfigSecrets("http_logging", { endpoint_url: "https://collector.internal" })))
      .toEqual([]);
  });

  it("takes inline PEM in a nested path field of a known plugin (#612)", () => {
    expect(classifiedValues(secretValues(meshDispatch(PEM)))).toEqual([PEM]);
    expect(classifiedValues(secretValues(meshDispatch("/etc/ferrum/client.key")))).toEqual([]);
  });

  it("matches Edge's normalized key spellings and its name floor", () => {
    expect(classifiedValues(pluginConfigSecrets("http_logging", { customHeaders: { "X-Tenant": "t-1" } })))
      .toEqual(["t-1"]);
    expect(classifiedValues(pluginConfigSecrets("http_logging", {
      nested: { "private.key": "pk-2", APIKey: "ak-2" },
    }))).toEqual(["ak-2", "pk-2"]);
  });

  it("treats every string of a plugin with no known schema as secret, short ones as whole tokens", () => {
    const secrets = pluginConfigSecrets("acme_custom_auth", {
      mode: "strict",
      upstream: { realm: "r-1", callback: "https://idp.internal/cb?state=s-1" },
      tags: ["t-2", "a longer unclassified value"],
      client_secret: "c",
    });
    // Edge's name floor and URL sweep still classify what they recognize.
    expect(new Set(secrets.values)).toEqual(new Set([
      "a longer unclassified value",
      "c",
      "https://idp.internal/cb?state=s-1",
      "/cb?state=s-1",
    ]));
    expect([...secrets.tokens].sort()).toEqual(["c", "r-1", "strict", "t-2"]);
    // A short value that is also classified is matched wherever it occurs.
    expect(redactionForms(secrets).tokens).not.toContain("c");
    expect(classifiedValues(pluginConfigSecrets("rate_limiting", ["not", "an object"])))
      .toEqual(["an object", "not"]);
  });
});

describe("consumer create (#478)", () => {
  it.each([
    ["a 1000-character key", LONG],
    ["a key that needs JSON escapes", QUOTED],
    ["a whitespace-padded key", PADDED],
  ])("keeps no fragment of %s the gateway echoed, in the error or the popup", async (_, secret) => {
    // `details` holds the secret JSON-escaped once; the popup's serialized
    // body would escape it again, so the popup must be built from the
    // redacted body rather than by redacting the serialized one.
    echo(secret);
    const failure = await consumers.create(scope, consumerWith(secret)).catch((e: unknown) => e);

    expectDetached(failure);
    expectRedacted(await exposure(failure), secret);
    // The status still reaches the page, and the username is not a secret.
    expect((failure as RedactedWriteError).response?.status).toBe(400);
    expect(expectRedactedReport(secret, 400, "/api/proxy/consumers").outcome).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body).credentials.keyauth[0].key).toBe(secret);
  });

  it("keeps the committed-but-not-live marker, without the popup", async () => {
    setApplyStatusFetcher(() => new Promise(() => {}));
    respond = () => Response.json(
      { error: `reload timed out after ${LONG}`, applied: false, reason: "reload_timeout" },
      { status: 503, headers: { "x-ferrum-config-cursor": "1:2" } },
    );
    const failure = await consumers.create(scope, consumerWith(LONG)).catch((e: unknown) => e);

    expectDetached(failure);
    expect(getCommittedWrite(failure)).toEqual({ cursor: "1:2", reason: "reload_timeout" });
    expect(await getApiErrorMessage(failure, "Failed")).toContain("committed, not yet proven live");
    expectRedacted(JSON.stringify((failure as RedactedWriteError).data), LONG);
    expect(reported).toEqual([]);
  });

  it("keeps the unobserved-write marker, and opens the redacted Outcome unknown dialog", async () => {
    respond = () => Response.json(
      { error: `Bad Gateway ${LONG}`, code: "FERRUM_BFF_UPSTREAM_FAILURE" },
      { status: 502 },
    );
    const failure = await consumers.create(scope, consumerWith(LONG)).catch((e: unknown) => e);

    expectDetached(failure);
    expect(isUnobservedWrite(failure)).toBe(true);
    expect(await getApiErrorMessage(failure, "Failed")).toContain("Outcome unknown");
    expectRedacted(await exposure(failure), LONG);
    // The dialog keeps what diagnosis needs — the outcome, the status, the URL,
    // and the BFF's code — and nothing that was submitted.
    const report = expectRedactedReport(LONG, 502, "/api/proxy/consumers");
    expect(report.outcome).toEqual({ reason: "upstream_failure", detail: "Bad Gateway [REDACTED]" });
    expect(report.body).toContain("FERRUM_BFF_UPSTREAM_FAILURE");
    expect(sent).toHaveLength(1);
  });

  it("reports a transport failure as an unknown outcome, without replaying it", async () => {
    respond = () => { throw new TypeError("Failed to fetch"); };
    const failure = await consumers.create(scope, consumerWith(LONG)).catch((e: unknown) => e);

    expectDetached(failure);
    expect(isUnobservedWrite(failure)).toBe(true);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatchObject({ statusCode: 0, outcome: { reason: "transport" } });
    expect(new URL(reported[0].url).pathname).toBe("/api/proxy/consumers");
    for (const fragment of fragments(LONG)) expect(JSON.stringify(reported[0])).not.toContain(fragment);
    expect(sent).toHaveLength(1);
  });
});

describe("the original error's name", () => {
  it("is kept on a refusal, with nothing else of the ky error", async () => {
    echo(LONG);
    const failure = await consumers.create(scope, consumerWith(LONG)).catch((e: unknown) => e);

    expectDetached(failure);
    expect((failure as Error).name).toBe("HTTPError");
    expect((failure as RedactedWriteError).response?.status).toBe(400);
    expectRedacted(await exposure(failure), LONG);
  });

  it("classifies a client timeout and an unbound namespace as the original would be", async () => {
    const timeout = Object.assign(
      new Error(`Request timed out: POST /api/proxy/consumers ${LONG}`),
      { name: "TimeoutError" },
    );
    const timedOut = await redactWriteFailure(timeout, [LONG]);
    expectDetached(timedOut);
    expect(timedOut.name).toBe("TimeoutError");
    expectRedacted(timedOut.message, LONG);
    expect(classifyUnobservedOutcome(timedOut)).toEqual({ reason: "client_timeout", detail: null });

    // Raised before a byte is sent: not an unknown outcome.
    const unbound = await redactWriteFailure(
      new UnboundNamespaceError("/api/proxy/consumers"),
      [LONG],
    );
    expectDetached(unbound);
    expect(unbound.name).toBe("UnboundNamespaceError");
    expect(classifyUnobservedOutcome(unbound)).toBeNull();
  });
});

describe("plugin configuration writes (#478)", () => {
  it.each([
    ["a 1000-character client secret", LONG],
    ["a client secret that needs JSON escapes", QUOTED],
    ["a whitespace-padded client secret", PADDED],
  ])("create keeps no fragment of %s, in the error or the popup", async (_, secret) => {
    echo(secret);
    const failure = await plugins.createConfig(scope, pluginWith(secret)).catch((e: unknown) => e);

    expectDetached(failure);
    expectRedacted(await exposure(failure), secret);
    expectRedactedReport(secret, 400, "/api/proxy/plugins/config");
  });

  it("create keeps no line of a kafka producer's PEM key", async () => {
    const line = PEM.split("\n")[1];
    respond = () => Response.json(
      { error: `producer_config: ssl.key.pem: bad base64 in ${line}` },
      { status: 400 },
    );
    const failure = await plugins.createConfig(scope, {
      plugin_name: "kafka_logging",
      scope: "global",
      config: { broker_list: "kafka.internal:9092", producer_config: { "ssl.key.pem": PEM } },
    }).catch((e: unknown) => e);

    expectDetached(failure);
    const text = await exposure(failure);
    expect(text).toContain("ssl.key.pem: bad base64 in [REDACTED]");
    expect(text).not.toContain(line);
    expect(reported).toHaveLength(1);
    expect(reported[0].body).not.toContain(line);
  });

  it("update keeps no fragment of a secret in a URL, and a 412 stays a precondition failure", async () => {
    const url = `https://ops:${LONG}@collector.internal/v1/push`;
    const plugin = { ...pluginWith("unused"), config: { endpoint_url: url } };
    echo(url);
    const failure = await plugins.updateConfig(scope, "log", plugin, '"r1"', []).catch((e: unknown) => e);
    expectDetached(failure);
    expectRedacted(await exposure(failure), url);
    expect(isPreconditionFailed(failure)).toBe(false);
    expectRedactedReport(url, 400, "/api/proxy/plugins/config/log");

    // A handled 412 is the guard's to resolve: no popup for it.
    reported.length = 0;
    respond = () => Response.json({ error: `precondition failed for ${url}` }, { status: 412 });
    const refused = await plugins.updateConfig(scope, "log", plugin, '"r1"', []).catch((e: unknown) => e);
    expectDetached(refused);
    expect(isPreconditionFailed(refused)).toBe(true);
    expect(sent.at(-1)?.method).toBe("PUT");
    expect(reported).toEqual([]);
  });
});

describe("plugin triggers follow Ferrum Edge main's projection", () => {
  const HEADER_TOKEN = "synthetic-skip-waf-header-token";
  const QUERY_PREFIX = "synthetic-query-bypass-prefix";
  const COOKIE_PATTERN = "synthetic-cookie-(alpha|beta)";
  const VISIBLE = {
    all: [
      { match: { path: { prefix: ["/orders/internal"] } } },
      { match: { method: ["POST", "DELETE"] } },
      { match: { host: { exact: ["api.example.com"] } } },
      { match: { consumer: { value: { exact: ["service-account-orders"] } } } },
      { match: { external_identity: { value: { prefix: ["spiffe-ish-subject"] } } } },
      { match: { external_identity_authority: ["a".repeat(64)] } },
      { match: { source_cidr: ["10.20.0.0/16"] } },
      { match: { auth_method: ["jwt_auth"] } },
    ],
  };
  const trigger = {
    when: {
      any: [
        { not: { match: { header: { name: "x-skip-waf", value: { exact: [HEADER_TOKEN] } } } } },
        {
          match: {
            query: {
              name: "debug_mode",
              presence: "present",
              multi_value: "all",
              value: { prefix: [QUERY_PREFIX], case_insensitive: true },
            },
          },
        },
        { match: { cookie: { name: "canary_group", value: { regex: COOKIE_PATTERN } } } },
        VISIBLE,
      ],
    },
  };

  it("takes every header, query and cookie operand and leaves the visible predicates", () => {
    const secrets = classifiedValues(pluginTriggerSecrets(trigger));
    expect(secrets).toEqual([COOKIE_PATTERN, HEADER_TOKEN, QUERY_PREFIX].sort());
    // Field names and the routing and identity predicates stay readable.
    for (const visible of [
      "x-skip-waf",
      "debug_mode",
      "canary_group",
      "/orders/internal",
      "POST",
      "api.example.com",
      "service-account-orders",
      "spiffe-ish-subject",
      "a".repeat(64),
      "10.20.0.0/16",
      "jwt_auth",
    ]) {
      expect(secrets).not.toContain(visible);
    }
  });

  it("is applied to a plugin write's trigger beside its config", () => {
    const write = {
      plugin_name: "waf",
      scope: "global",
      config: {},
      trigger,
    };
    const { values } = secretValues(write);
    expect(values).toEqual(expect.arrayContaining([HEADER_TOKEN, QUERY_PREFIX, COOKIE_PATTERN]));
    for (const visible of ["x-skip-waf", "/orders/internal", "service-account-orders"]) {
      expect(values).not.toContain(visible);
    }
    // And to a plugin entry nested in a larger payload, such as a restore.
    expect(secretValues({ plugin_configs: { items: [write] } }).values).toEqual(
      expect.arrayContaining([HEADER_TOKEN, QUERY_PREFIX, COOKIE_PATTERN]),
    );
  });

  it("fails closed on a shape a PluginTrigger cannot have", () => {
    const weird = "synthetic-malformed-content";
    for (const malformed of [
      weird,
      [weird],
      { if: { match: { header: { name: "x", value: { exact: [weird] } } } } },
      { when: { match: { path: { exact: ["/ok"] } } }, extra: weird },
      { when: weird },
      { when: { all: { match: { header: { name: "x" } } }, nested: weird } },
      { when: { match: weird } },
      { when: { match: { header_value: weird } } },
      { when: { match: { header: weird } } },
      { when: { match: { header: { name: "x", value: weird } } } },
      { when: { match: { header: { name: "x", value: { exact: [{ deep: weird }] } } } } },
      { when: { match: { header: { name: "x", operand: weird } } } },
      { when: { match: { query: { name: "x", value: { case_insensitive: weird } } } } },
      { when: { all: { not: { match: { cookie: { name: "x", value: { exact: [weird] } } } } } } },
    ]) {
      // Withheld whole, so a field name inside the malformed part goes too.
      expect(classifiedValues(pluginTriggerSecrets(malformed))).toContain(weird);
    }
    const none = { values: [], tokens: [], scalars: [], diagnostics: false };
    expect(pluginTriggerSecrets(null)).toEqual(none);
    expect(pluginTriggerSecrets(undefined)).toEqual(none);
  });

  it("withholds ill-typed content beneath a visible key, which only a draft can hold", () => {
    const weird = "synthetic-ill-typed-content";
    for (const draft of [
      { when: { match: { path: weird } } },
      { when: { match: { path: { exact: [{ nested: weird }] } } } },
      { when: { match: { path: { exact: ["/ok"], extra: weird } } } },
      { when: { match: { method: weird } } },
      { when: { match: { method: [{ nested: weird }] } } },
      { when: { match: { protocol: [weird] } } },
      { when: { match: { listen_port: [weird] } } },
      { when: { match: { external_identity_authority: [weird] } } },
      { when: { match: { consumer: { value: weird } } } },
      { when: { match: { spiffe_id: { presence: weird } } } },
      { when: { match: { header: { name: { nested: weird } } } } },
      { when: { match: { cookie: { name: "c", presence: weird } } } },
      { when: { match: { query: { name: "q", multi_value: [weird] } } } },
    ]) {
      // Keys inside the withheld content (`nested`) count as content too.
      expect(classifiedValues(pluginTriggerSecrets(draft)), JSON.stringify(draft)).toContain(weird);
    }
  });

  it("keeps an unknown comparison key set to null out of a refused plugin write", async () => {
    const key = "synthetic-operand-written-as-key";
    respond = () => Response.json({
      error: `invalid trigger: unknown field \`${key}\`, expected one of \`exact\`, \`prefix\``,
    }, { status: 400 });
    const trigger = { when: { match: { header: { name: "x-skip", value: { [key]: null } } } } };
    expect(pluginTriggerSecrets(trigger).values).toEqual([key]);
    const failure = await plugins.createConfig(scope, {
      plugin_name: "waf",
      scope: "global",
      config: {},
      trigger: trigger as unknown as PluginConfigCreate["trigger"],
    }).catch((e: unknown) => e);
    expectDetached(failure);
    const text = await exposure(failure);
    expect(text).not.toContain(key);
    expect(text).toContain("invalid trigger: unknown field `[REDACTED]`, expected one of `exact`");
    expect(reported).toHaveLength(1);
    expect(reported[0].body).not.toContain(key);
  });

  it("keeps a cookie predicate's metadata and identity values readable through secretValues", () => {
    const write = {
      plugin_name: "waf",
      scope: "global",
      config: {},
      trigger: {
        when: {
          all: [
            {
              match: {
                cookie: {
                  name: "canary_group",
                  presence: "present",
                  multi_value: "all",
                  value: { exact: [COOKIE_PATTERN], case_insensitive: true },
                },
              },
            },
            { match: { cookie: { name: "session_hint", presence: "absent" } } },
            { match: { spiffe_id: { value: { prefix: ["spiffe://cluster.local/ns/"] } } } },
            { match: { external_identity: { value: { exact: ["https://idp.example.com/users/42"] } } } },
          ],
        },
      },
    };
    const { values, tokens, scalars } = secretValues(write);
    expect(values).toEqual([COOKIE_PATTERN]);
    expect(tokens).toEqual([]);
    expect(scalars).toEqual([]);
  });

  it("takes numbers and booleans at withheld sites, but not a case_insensitive flag", () => {
    expect(pluginTriggerSecrets({
      when: {
        all: [
          { match: { header: { name: "x-a", value: { exact: [48213, "text-operand-1"] } } } },
          { match: { query: { name: "q", value: { regex: 7 } } } },
          { match: { cookie: { name: "c", value: { prefix: [true], case_insensitive: true } } } },
          { if: { case_insensitive: false, port: 9000 } },
        ],
      },
    })).toEqual({
      // The keys inside the withheld unknown node are content as well.
      values: ["text-operand-1", "if", "case_insensitive", "port"],
      tokens: [],
      // A nested `case_insensitive` inside a withheld subtree is an ordinary
      // value there; only the comparison flag itself is exempt, in the walk.
      scalars: [48213, 7, true, false, 9000],
      diagnostics: false,
    });
    expect(pluginTriggerSecrets({
      when: { match: { header: { name: "x", value: { exact: [{ case_insensitive: true }] } } } },
    }).scalars).toEqual([true]);
  });

  it("keeps no operand in a refused plugin write's error or popup, on any gateway", async () => {
    respond = () => Response.json({
      error: `trigger rejected: header x-skip-waf exact ${HEADER_TOKEN}; query ${QUERY_PREFIX}`,
    }, { status: 400 });
    const failure = await plugins.createConfig(scope, {
      plugin_name: "waf",
      scope: "global",
      config: {},
      trigger: trigger as PluginConfigCreate["trigger"],
    }).catch((e: unknown) => e);

    expectDetached(failure);
    const text = await exposure(failure);
    expect(text).toContain("header x-skip-waf exact [REDACTED]; query [REDACTED]");
    expect(text).not.toContain(HEADER_TOKEN);
    expect(text).not.toContain(QUERY_PREFIX);
    expect(reported).toHaveLength(1);
    expect(reported[0].body).not.toContain(HEADER_TOKEN);
    expect(reported[0].body).not.toContain(QUERY_PREFIX);
  });
});

describe("trigger scalars and existing markers in a refusal", () => {
  it("keeps a numeric trigger operand out of an API spec import's parse error", async () => {
    // Edge's extractor deserializes each entry with serde and returns its
    // message as `details`, quoting a number given where a string belongs.
    respond = () => Response.json({
      error: "Spec parse failed",
      code: "malformed_extension",
      details:
        "x-ferrum-plugins: invalid type: integer `48213907`, expected a string at line 1 column 80",
      offending: 48213907,
      port: 7,
      retryable: false,
    }, { status: 400 });
    const document = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Orders", version: "1" },
      "x-ferrum-plugins": [{
        plugin_name: "waf",
        config: {},
        trigger: {
          when: {
            all: [
              { not: { match: { header: { name: "x-skip", value: { exact: [48213907] } } } } },
              { match: { query: { name: "q", value: { exact: [7] } } } },
            ],
          },
        },
      }],
    });
    const failure = await apiSpecs.create(scope, document).catch((e: unknown) => e);

    expectDetached(failure);
    const text = await exposure(failure);
    expect(text).not.toContain("48213907");
    // Everything from the diagnostic's quoted value on is withheld.
    expect(text).toContain("x-ferrum-plugins: invalid type: integer [REDACTED]");
    const data = (failure as { data: Record<string, unknown> }).data;
    // Typed scalars are matched exactly in the structured body; the code and
    // an unrelated flag keep their values.
    expect(data.offending).toBe("[REDACTED]");
    expect(data.port).toBe("[REDACTED]");
    expect(data.retryable).toBe(false);
    expect(data.code).toBe("malformed_extension");
    expect(data.details).toBe("x-ferrum-plugins: invalid type: integer [REDACTED]");
  });

  const unsafeJson = (operand: string) => `{"openapi":"3.1.0","info":{"title":"Orders","version":"1"},` +
    `"x-ferrum-plugins":[{"plugin_name":"waf","config":{},"trigger":{"when":{"match":` +
    `{"header":{"name":"x-skip","value":{"exact":[${operand}]}}}}}}]}`;
  const hexYaml = [
    "openapi: 3.1.0",
    "info: {title: Orders, version: '1'}",
    "x-ferrum-plugins:",
    "  - plugin_name: waf",
    "    config: {}",
    "    trigger:",
    "      when:",
    "        match:",
    "          header:",
    "            name: x-skip",
    "            value:",
    "              exact: [0xBEEF5EED]",
    "",
  ].join("\n");

  it.each([
    // 2^53 + 1: `JSON.parse` rounds it, Edge keeps every digit.
    ["an unsafe-width JSON integer", unsafeJson("9007199254740993"), "9007199254740993"],
    // Edge reads a YAML `0x` integer and reports it in decimal.
    ["a YAML hex integer", hexYaml, String(0xBEEF5EED)],
  ])("removes %s Edge quotes in a diagnostic, on import and replacement", async (_, document, echoed) => {
    respond = () => Response.json({
      error: "Spec parse failed",
      code: "malformed_extension",
      details: `x-ferrum-plugins: invalid type: integer \`${echoed}\`, expected a string at line 1 column 157`,
    }, { status: 400 });
    for (const write of [
      () => apiSpecs.create(scope, document),
      () => apiSpecs.update(scope, "orders-spec", document),
    ]) {
      const failure = await write().catch((e: unknown) => e);
      expectDetached(failure);
      expect(await exposure(failure)).not.toContain(echoed);
      // The category stays; everything from the quoted value on goes.
      expect(await getApiErrorDetail(failure))
        .toBe("malformed_extension: x-ferrum-plugins: invalid type: integer [REDACTED]");
    }
  });

  it("withholds every serde diagnostic's value and the rest of the text from a spec refusal, and only there", () => {
    const forms = redactionForms(specDocumentSecrets("openapi: 3.1.0\n"));
    for (const [diagnostic, kept] of [
      ["invalid type: integer `5`, expected a string", "invalid type: integer "],
      ["invalid type: floating point `1.5e300`, expected a string", "invalid type: floating point "],
      ['invalid value: string "se\\"cret", expected one of `present`', "invalid value: string "],
      ["invalid type: boolean `true`, expected a string", "invalid type: boolean "],
      ["invalid type: character `c`, expected a string", "invalid type: character "],
      ["unknown variant `maybe`, expected `any` or `all`", "unknown variant "],
      ["unknown field `synthetic-key`, expected one of `exact`", "unknown field "],
    ] as const) {
      expect(redactSubmitted(`plugin 1: ${diagnostic}\nsecond line`, forms))
        .toBe(`plugin 1: ${kept}[REDACTED]`);
    }
    // A diagnostic that quotes no value is kept.
    expect(redactSubmitted("invalid length 3, expected fewer elements", forms))
      .toBe("invalid length 3, expected fewer elements");
    // An ordinary write keeps a diagnostic's value unless it was submitted.
    expect(redactSubmitted("invalid type: integer `5`, expected a string", redactionForms([])))
      .toBe("invalid type: integer `5`, expected a string");
  });

  it("never leaves part of a withheld value whose diagnostic quote it breaks, on import and replacement", async () => {
    const malformed = "pre`sent-synthetic-suffix";
    const document = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Orders", version: "1" },
      "x-ferrum-plugins": [{
        plugin_name: "waf",
        config: {},
        trigger: { when: { match: { header: { name: "x-skip", presence: malformed } } } },
      }],
    });
    respond = () => Response.json({
      error: "Spec parse failed",
      code: "malformed_extension",
      details: `x-ferrum-plugins: unknown variant \`${malformed}\`, expected \`present\` or ` +
        "`absent` at line 1 column 140",
    }, { status: 400 });
    for (const write of [
      () => apiSpecs.create(scope, document),
      () => apiSpecs.update(scope, "orders-spec", document),
    ]) {
      reported.length = 0;
      const failure = await write().catch((e: unknown) => e);
      expectDetached(failure);
      const details = (failure as { data: Record<string, unknown> }).data.details as string;
      for (const shown of [details, await exposure(failure), await getApiErrorDetail(failure)]) {
        expect(shown).not.toContain("sent-synthetic-suffix");
        expect(shown).not.toContain("pre`");
      }
      // The value's end is uncertain, so the rest of the clause is withheld.
      expect(details).toBe("x-ferrum-plugins: unknown variant [REDACTED]");
    }
  });

  it("withholds a malformed enum object's key, backtick and line break included, on import and replacement", async () => {
    const key = "pre`sent\nsynthetic-key-tail";
    const document = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Orders", version: "1" },
      "x-ferrum-plugins": [{
        plugin_name: "waf",
        config: {},
        trigger: { when: { match: { header: { name: "x-skip", presence: { [key]: null } } } } },
      }],
    });
    // serde reads the object's one key as the variant and quotes it as is.
    respond = () => Response.json({
      error: "Spec parse failed",
      code: "malformed_extension",
      details: `x-ferrum-plugins: unknown variant \`${key}\`, expected \`present\` or \`absent\``,
    }, { status: 400 });
    expect(specDocumentSecrets(document).values).toContain(key);
    for (const write of [
      () => apiSpecs.create(scope, document),
      () => apiSpecs.update(scope, "orders-spec", document),
    ]) {
      reported.length = 0;
      const failure = await write().catch((e: unknown) => e);
      expectDetached(failure);
      const details = (failure as { data: Record<string, unknown> }).data.details as string;
      for (const shown of [details, await exposure(failure), await getApiErrorDetail(failure)]) {
        expect(shown).not.toContain("synthetic-key-tail");
        expect(shown).not.toContain("pre`");
      }
      expect(JSON.stringify(reported)).not.toContain("synthetic-key-tail");
      expect(details).toBe("x-ferrum-plugins: unknown variant [REDACTED]");
    }
  });

  it("withholds a folded single-quoted YAML trigger value Edge quotes, on import and replacement", async () => {
    // The continuation starts with a double quote, which Foundry's line
    // scanner cannot fold as Edge does; Edge quotes the folded value.
    const document = [
      "openapi: 3.1.0",
      "info: {title: Orders, version: '1'}",
      "x-ferrum-plugins:",
      "  - plugin_name: waf",
      "    config: {}",
      "    trigger:",
      "      when:",
      "        match:",
      "          header:",
      "            name: x-skip",
      "            presence: 'pre`, expected x",
      '              "synthetic-folded-tail\'',
      "",
    ].join("\n");
    respond = () => Response.json({
      error: "Spec parse failed",
      code: "malformed_extension",
      details: 'x-ferrum-plugins: unknown variant `pre`, expected x "synthetic-folded-tail`, ' +
        "expected `present` or `absent`",
    }, { status: 400 });
    for (const write of [
      () => apiSpecs.create(scope, document),
      () => apiSpecs.update(scope, "orders-spec", document),
    ]) {
      const failure = await write().catch((e: unknown) => e);
      expectDetached(failure);
      const details = (failure as { data: Record<string, unknown> }).data.details as string;
      for (const shown of [details, await exposure(failure), await getApiErrorDetail(failure)]) {
        expect(shown).not.toContain("synthetic-folded-tail");
        expect(shown).not.toContain("pre`");
      }
      expect(details).toBe("x-ferrum-plugins: unknown variant [REDACTED]");
    }
  });

  it("withholds the rest of a diagnostic whose quoted value does not end where serde's would", () => {
    const forms = redactionForms(specDocumentSecrets("openapi: 3.1.0\n"));
    expect(redactSubmitted(
      "unknown variant `a`b`, expected `x`\nnext line withheld too",
      forms,
    )).toBe("unknown variant [REDACTED]");
    // With no exact match to rely on, a line break inside the value cannot
    // end the withheld span.
    expect(redactSubmitted(
      "x: unknown variant `pre`sent\nsynthetic-tail`, expected `present` or `absent`",
      forms,
    )).toBe("x: unknown variant [REDACTED]");
    expect(redactSubmitted('invalid type: string "unterminated', forms))
      .toBe("invalid type: string [REDACTED]");
  });

  it("classifies the trigger of a spec plugin entry that has no plugin_name", async () => {
    respond = () => Response.json({
      error: "Spec parse failed",
      code: "malformed_extension",
      details: "x-ferrum-plugins: invalid type: integer `48213907`, expected a string",
      offending: 48213907,
    }, { status: 400 });
    const document = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Orders", version: "1" },
      "x-ferrum-plugins": [{
        config: {},
        trigger: { when: { match: { header: { name: "x-skip", value: { exact: [48213907, "ACT"] } } } } },
      }],
    });
    const secrets = specDocumentSecrets(document);
    expect(secrets.scalars).toEqual([48213907]);
    // The short operand is classified, not only a whole token.
    expect(secrets.values).toContain("ACT");
    const failure = await apiSpecs.create(scope, document).catch((e: unknown) => e);
    expectDetached(failure);
    expect(await exposure(failure)).not.toContain("48213907");
    expect((failure as { data: Record<string, unknown> }).data.offending).toBe("[REDACTED]");
  });

  it("keeps every existing marker whole in linear time", () => {
    const count = 50_000;
    const text = Array.from({ length: count }, (_, index) => `[REDACTED] e${index};`).join(" ");
    const started = performance.now();
    const redacted = redactSubmitted(text, redactionForms(["ACT"]));
    const elapsed = performance.now() - started;
    expect(redacted).toBe(text);
    expect(redactSubmitted("ACT [REDACTED]ACTED ACT", redactionForms(["ACT"])))
      .toBe("[REDACTED] [REDACTED][REDACTED]ED [REDACTED]");
    // Quadratic marker scanning took tens of seconds here; linear is well
    // under a second even on a loaded machine.
    expect(elapsed).toBeLessThan(5000);
  });

  it("never splits a marker the gateway already wrote with a short classified operand", async () => {
    respond = () => Response.json({
      error: "invalid trigger field name `[REDACTED]`; operand ACT rejected",
    }, { status: 400 });
    const failure = await plugins.createConfig(scope, {
      plugin_name: "waf",
      scope: "global",
      config: {},
      trigger: {
        when: { match: { header: { name: "[REDACTED]", value: { exact: ["ACT"] } } } },
      },
    }).catch((e: unknown) => e);

    expectDetached(failure);
    expect(await getApiErrorDetail(failure)).toBe(
      "invalid trigger field name `[REDACTED]`; operand [REDACTED] rejected",
    );
    expect(reported[0].body).toContain("`[REDACTED]`; operand [REDACTED] rejected");
  });
});

describe("upstream writes (#478)", () => {
  const upstream = (token: string): UpstreamCreate => ({
    name: "orders",
    algorithm: "round_robin",
    targets: [],
    service_discovery: {
      provider: "consul",
      consul: { address: "http://consul.internal:8500", service_name: "orders", token },
    },
  } as UpstreamCreate);

  it("create and unguarded update keep no fragment of the Consul token", async () => {
    echo(PADDED);
    const created = await upstreams.create(scope, upstream(PADDED)).catch((e: unknown) => e);
    expectDetached(created);
    expectRedacted(await exposure(created), PADDED);
    expectRedactedReport(PADDED, 400, "/api/proxy/upstreams");

    reported.length = 0;
    echo(LONG);
    const updated = await upstreams.update(scope, "orders", upstream(LONG), null)
      .catch((e: unknown) => e);
    expectDetached(updated);
    expectRedacted(await exposure(updated), LONG);
    expectRedactedReport(LONG, 400, "/api/proxy/upstreams/orders");
  });
});

describe("inline backend TLS keys (#612)", () => {
  const proxy: ProxyCreate = {
    name: "checkout",
    backend_host: "backend.internal",
    backend_port: 443,
    backend_scheme: "https",
    listen_path: "/checkout",
    backend_tls_client_key_path: PEM,
  } as ProxyCreate;

  it("upstream create keeps no fragment of the key", async () => {
    echo(PEM);
    const failure = await upstreams.create(scope, {
      name: "audit",
      algorithm: "round_robin",
      targets: [],
      backend_tls_client_key_path: PEM,
    } as UpstreamCreate).catch((e: unknown) => e);

    expectDetached(failure);
    expectRedacted(await exposure(failure), PEM);
    expectRedactedReport(PEM, 400, "/api/proxy/upstreams");
  });

  it("proxy create, update, and replace keep no fragment of the key", async () => {
    echo(PEM);
    const created = await proxies.create(scope, proxy).catch((e: unknown) => e);
    expectDetached(created);
    expectRedacted(await exposure(created), PEM);
    expectRedactedReport(PEM, 400, "/api/proxy/proxies");

    reported.length = 0;
    const updated = await proxies.update(scope, "checkout", proxy, null).catch((e: unknown) => e);
    expectDetached(updated);
    expectRedacted(await exposure(updated), PEM);
    expectRedactedReport(PEM, 400, "/api/proxy/proxies/checkout");

    reported.length = 0;
    const replaced = await proxies.replace(scope, "checkout", proxy, '"r1"')
      .catch((e: unknown) => e);
    expectDetached(replaced);
    expectRedacted(await exposure(replaced), PEM);
    expect(isPreconditionFailed(replaced)).toBe(false);
    expectRedactedReport(PEM, 400, "/api/proxy/proxies/checkout");
    expect(sent.map((request) => request.method)).toEqual(["POST", "PUT", "PUT"]);
  });

  it("proxy create keeps no fragment of a key whose opening armor is damaged", async () => {
    echo(DAMAGED_PEM);
    const failure = await proxies.create(scope, { ...proxy, backend_tls_client_key_path: DAMAGED_PEM })
      .catch((e: unknown) => e);
    expectDetached(failure);
    expectRedacted(await exposure(failure), DAMAGED_PEM);
    expectRedactedReport(DAMAGED_PEM, 400, "/api/proxy/proxies");
  });

  it("plugin create keeps no fragment of a key nested in a known plugin's config", async () => {
    echo(PEM);
    const failure = await plugins.createConfig(scope, meshDispatch(PEM)).catch((e: unknown) => e);
    expectDetached(failure);
    expectRedacted(await exposure(failure), PEM);
    expectRedactedReport(PEM, 400, "/api/proxy/plugins/config");
  });
});

describe("TLS key material and ACME credentials (#478)", () => {
  it("managed certificate create keeps no line of the private key the gateway quoted", async () => {
    const line = PEM.split("\n")[2];
    respond = () => Response.json({ error: `key_pem: invalid base64 in line ${line}` }, { status: 400 });
    const failure = await tls.createManagedRecord("certificates", {
      cert_pem: CERT,
      key_pem: PEM,
    }).catch((e: unknown) => e);

    expectDetached(failure);
    const text = await exposure(failure);
    expect(text).toContain("key_pem: invalid base64 in line [REDACTED]");
    expect(text).not.toContain(line);
    // The form renders this refusal under the field itself.
    expect(reported).toEqual([]);
  });

  it("keeps a PEM armor line the gateway names readable", async () => {
    respond = () => Response.json(
      { error: "key_pem: expected -----BEGIN PRIVATE KEY-----" },
      { status: 400 },
    );
    const failure = await tls.createManagedRecord("certificates", {
      cert_pem: CERT,
      key_pem: PEM,
    }).catch((e: unknown) => e);

    expect(await getApiErrorDetail(failure)).toBe("key_pem: expected -----BEGIN PRIVATE KEY-----");
  });

  it.each([
    ["ACME certificate import", "/api/proxy/admin/tls/acme/certificates", () =>
      tls.createAcmeCertificate({ domains: ["a.example"], directory_url: "https://acme.example",
        cert_pem: CERT, key_pem: LONG })],
    ["ACME certificate replacement", "/api/proxy/admin/tls/acme/certificates/edge", () => {
      // The replacement is verified against a tagged read first (#801).
      const stored = {
        id: "edge", domains: ["a.example"], directory_url: "https://acme.example", status: "issued",
        source_uri: "acme://certificates/edge", created_at: "t0", updated_at: "t0",
      } as const;
      const refuse = respond;
      respond = (request, body) => request.method === "GET"
        ? Response.json(stored, { headers: { etag: '"acme-1"' } })
        : refuse(request, body);
      return tls.updateAcmeCertificate("edge", { domains: ["a.example"], directory_url: "https://acme.example",
        cert_pem: CERT, key_pem: LONG }, { ...stored, domains: [...stored.domains] });
    }],
  ])("%s keeps no fragment of the key in the error or the popup", async (_, path, write) => {
    echo(LONG);
    const failure = await write().catch((e: unknown) => e);

    expectDetached(failure);
    expectRedacted(await exposure(failure), LONG);
    expectRedactedReport(LONG, 400, path);
  });

  it("validation keeps no fragment of the key and leaves the refusal to its form", async () => {
    echo(LONG);
    const failure = await tls.validateMaterial({ key_pem: LONG }).catch((e: unknown) => e);

    expectDetached(failure);
    expectRedacted(await exposure(failure), LONG);
    expect(reported).toEqual([]);
  });

  it("an ACME order keeps the account credentials out of an unknown outcome's cause", async () => {
    respond = () => Response.json({ error: `upstream said ${QUOTED}` }, { status: 500 });
    const failure = await tls.createAcmeOrder({
      domains: ["a.example"],
      directory_url: "https://acme.example",
      existing_account_credentials_json: QUOTED,
    }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(MutationOutcomeUnknownError);
    const cause = (failure as Error).cause;
    expectDetached(cause);
    expectRedacted(await exposure(cause), QUOTED);
    expect(reported).toEqual([]);
  });
});

describe("short unclassified values (#487)", () => {
  it("are redacted only as whole tokens, never in a key, and never split a marker", async () => {
    respond = () => Response.json({
      error: "error: mode error rejected; toggle on is not a configuration option",
      code: "FERRUM_PLUGIN_INVALID",
      details: "level a, retries 1",
    }, { status: 400 });
    // A plugin with no known schema: every string of its config is secret.
    const failure = await plugins.createConfig(scope, {
      plugin_name: "acme_custom",
      scope: "global",
      config: { mode: "error", level: "a", retries: "1", toggle: "on", marker: "E" },
    }).catch((e: unknown) => e);

    expectDetached(failure);
    const data = (failure as RedactedWriteError).data as Record<string, string>;
    expect(data).toEqual({
      error: "[REDACTED]: mode [REDACTED] rejected; toggle [REDACTED] is not [REDACTED] configuration option",
      code: "FERRUM_PLUGIN_INVALID",
      details: "level [REDACTED], retries [REDACTED]",
    });
    expect(await getApiErrorDetail(failure))
      .toBe(`${data.error}\nFERRUM_PLUGIN_INVALID: level [REDACTED], retries [REDACTED]`);
    expect(reported).toHaveLength(1);
    expect(JSON.parse(reported[0].body)).toEqual(data);
  });

  it("are still redacted wherever they occur when a long unclassified value is echoed", async () => {
    echo(LONG);
    const failure = await plugins.createConfig(scope, {
      plugin_name: "acme_custom",
      scope: "global",
      config: { blob: LONG },
    }).catch((e: unknown) => e);

    expectDetached(failure);
    expectRedacted(await exposure(failure), LONG);
    expectRedactedReport(LONG, 400, "/api/proxy/plugins/config");
  });
});

describe("backup restore (#485)", () => {
  const BLOB = "H4sIAAAAAAAA/6tWSs7PS8tMVbJSMDI2MTZRqgUAKmHVExgAAAA=synthetic-spec-document";
  const backup = (key: string) => ({
    version: "1",
    consumers: [{ id: "alice", username: "alice", credentials: { keyauth: [{ key }] } }],
    plugin_configs: [
      { id: "p1", plugin_name: "acme_custom", scope: "global", config: { mode: "error" } },
    ],
    api_specs: {
      section_version: "2",
      items: [{ id: "spec-1", proxy_id: "orders", spec_content_base64: BLOB }],
    },
  });

  it("keeps no fragment of a credential or a spec document, and the recovery details readable", async () => {
    respond = () => Response.json({
      error: `restore import failed for key ${LONG}`,
      rollback: "completed",
      restore_errors: [
        `consumer alice: duplicate key ${LONG}`,
        `api_spec 'spec-1': bad content ${BLOB}`,
        "plugin p1: mode error",
      ],
    }, { status: 500 });
    const failure = await ops.restore(scope, backup(LONG)).catch((e: unknown) => e);

    expectDetached(failure);
    const text = await exposure(failure);
    expectRedacted(text, LONG);
    expect(text).not.toContain(BLOB);
    expect(ops.getRestoreFailure(failure)).toEqual({
      error: "restore import failed for key [REDACTED]",
      rollback: "completed",
      restore_errors: [
        "consumer alice: duplicate key [REDACTED]",
        "api_spec 'spec-1': bad content [REDACTED]",
        "plugin p1: mode [REDACTED]",
      ],
    });
    // The card reports every restore failure itself.
    expect(reported).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body).consumers[0].credentials.keyauth[0].key).toBe(LONG);
  });

  it("keeps a malformed comparison key out of a restore failure, whatever the entry's plugin_name", async () => {
    const key = "synthetic-restore-operand-as-key";
    respond = () => Response.json({
      error: `restore import failed: plugin_configs[0]: unknown field \`${key}\`, expected one of \`exact\``,
      rollback: "completed",
    }, { status: 500 });
    for (const pluginName of [undefined, 42, "waf"]) {
      const entry = {
        id: "p1",
        scope: "global",
        config: {},
        ...(pluginName === undefined ? {} : { plugin_name: pluginName }),
        trigger: { when: { match: { header: { name: "x-skip", value: { [key]: null } } } } },
      };
      const failure = await ops.restore(scope, { version: "1", plugin_configs: [entry] })
        .catch((e: unknown) => e);
      expectDetached(failure);
      expect(await exposure(failure)).not.toContain(key);
      expect(ops.getRestoreFailure(failure)?.error).toBe(
        "restore import failed: plugin_configs[0]: unknown field `[REDACTED]`, expected one of `exact`",
      );
    }
  });

  it("still recognizes the API spec deletion confirmation and an unobserved outcome", async () => {
    respond = () => Response.json({
      error: "restore would delete API specs",
      api_specs_at_risk: 2,
      confirmation_required: "confirm_api_spec_deletion=true",
    }, { status: 409 });
    const conflict = await ops.restore(scope, backup(LONG)).catch((e: unknown) => e);
    expectDetached(conflict);
    expect(ops.getRestoreApiSpecConfirmation(conflict)).toEqual({
      error: "restore would delete API specs",
      api_specs_at_risk: 2,
      confirmation_required: "confirm_api_spec_deletion=true",
    });

    respond = () => { throw new TypeError("Failed to fetch"); };
    const lost = await ops.restore(scope, backup(LONG)).catch((e: unknown) => e);
    expectDetached(lost);
    expect(classifyUnobservedOutcome(lost)?.reason).toBe("transport");
    expect(reported).toEqual([]);
  });

  it("keeps the body's keys and fixed vocabulary when a credential is a short word", async () => {
    // Each credential is classified, and each occurs in a key (`api_specs_at_risk`,
    // `error`, `rollback`) or a value callers decide on
    // (`confirm_api_spec_deletion=true`, `upload`). Free text is still redacted.
    const shortWords = {
      version: "1",
      consumers: [{
        id: "alice",
        username: "alice",
        credentials: {
          basicauth: [{ username: "api", password: "true" }],
          keyauth: [{ key: "ro" }, { key: "load" }],
        },
      }],
    };

    respond = () => Response.json({
      error: "restore would delete api specs for ro users",
      api_specs_at_risk: 2,
      confirmation_required: "confirm_api_spec_deletion=true",
    }, { status: 409 });
    const conflict = await ops.restore(scope, shortWords).catch((e: unknown) => e);
    expectDetached(conflict);
    expect(ops.getRestoreApiSpecConfirmation(conflict)).toEqual({
      error: "restore would delete [REDACTED] specs for [REDACTED] users",
      api_specs_at_risk: 2,
      confirmation_required: "confirm_api_spec_deletion=true",
    });

    respond = () => Response.json({
      error: "restore import failed",
      rollback: "completed",
      failure_class: "data_integrity",
      restore_errors: ["consumer alice: duplicate basic auth username api"],
    }, { status: 500 });
    const failed = await ops.restore(scope, shortWords).catch((e: unknown) => e);
    expectDetached(failed);
    expect(ops.getRestoreFailure(failed)).toEqual({
      error: "restore import failed",
      rollback: "completed",
      failure_class: "data_integrity",
      restore_errors: ["consumer alice: duplicate basic auth username [REDACTED]"],
    });

    respond = () => Response.json(
      { error: "upload timed out", code: "FERRUM_BFF_TIMEOUT", phase: "upload" },
      { status: 504 },
    );
    const timedOut = await ops.restore(scope, shortWords).catch((e: unknown) => e);
    expectDetached(timedOut);
    expect((timedOut as RedactedWriteError).data).toEqual({
      error: "up[REDACTED] timed out",
      code: "FERRUM_BFF_TIMEOUT",
      phase: "upload",
    });
    // The upload phase still proves the complete body never reached the gateway.
    expect(classifyUnobservedOutcome(timedOut)).toBeNull();
    expect(reported).toEqual([]);
  });

  it("keeps the fixed vocabulary only in the body's top-level fields", async () => {
    // No caller reads a nested `code`, `phase`, or `rollback`: each is free
    // text, redacted like any other string.
    const shortWords = {
      version: "1",
      consumers: [{
        id: "alice",
        username: "alice",
        credentials: {
          basicauth: [{ username: "api", password: "s3" }],
          keyauth: [{ key: "load" }],
        },
      }],
    };
    respond = () => Response.json({
      error: "restore import failed",
      rollback: "completed",
      phase: "upload",
      details: { code: "api_error", phase: "upload", rollback: "reload s3" },
    }, { status: 500 });
    const failure = await ops.restore(scope, shortWords).catch((e: unknown) => e);

    expectDetached(failure);
    expect((failure as RedactedWriteError).data).toEqual({
      error: "restore import failed",
      rollback: "completed",
      phase: "upload",
      details: {
        code: "[REDACTED]_error",
        phase: "up[REDACTED]",
        rollback: "re[REDACTED] [REDACTED]",
      },
    });
    expect(reported).toEqual([]);
  });
});

describe("API spec import and replacement (#485)", () => {
  const collector = `https://ops:${LONG}@collector.internal/v1/push`;
  const json = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Orders", version: "1" },
    "x-ferrum-proxy": { name: "orders", listen_path: "/orders" },
    "x-ferrum-plugins": [
      {
        plugin_name: "http_logging",
        config: { endpoint_url: collector, custom_headers: { "X-Tenant": QUOTED } },
      },
      { plugin_name: "acme_custom", config: { mode: "error", seed: PADDED } },
      "not a plugin configuration 0123456789",
    ],
  });

  it("classifies a JSON document by position: secrets redacted, the rest readable", async () => {
    respond = () => Response.json({
      error: "Validation failed",
      failures: [
        { resource_type: "plugin_config", id: "p1", errors: [`header X-Tenant ${QUOTED}`, `endpoint ${collector}`] },
        {
          resource_type: "plugin_config",
          id: "p2",
          errors: [`seed ${PADDED.trim()}`, "mode error", "entry not a plugin configuration 0123456789"],
        },
        { resource_type: "proxy", id: "orders", errors: ["Proxy name 'orders' already exists"] },
      ],
    }, { status: 400 });
    const failure = await apiSpecs.create(scope, json).catch((e: unknown) => e);

    expectDetached(failure);
    const text = await exposure(failure);
    for (const secret of [QUOTED, collector, PADDED]) expectRedacted(text, secret);
    expect(await getApiErrorDetail(failure)).toBe([
      "Validation failed",
      "plugin_config (p1): header X-Tenant [REDACTED]",
      "plugin_config (p1): endpoint [REDACTED]",
      "plugin_config (p2): seed [REDACTED]",
      "plugin_config (p2): mode [REDACTED]",
      "plugin_config (p2): entry [REDACTED]",
      "proxy (orders): Proxy name 'orders' already exists",
    ].join("\n"));
    expect(reported).toEqual([]);
    expect(sent[0].body).toBe(json);
  });

  it("treats every scalar of a YAML document as secret and keeps the gateway's keys", async () => {
    const yaml = [
      "openapi: 3.1.0",
      "x-ferrum-plugins:",
      "  - plugin_name: acme_custom",
      "    config:",
      "      mode: error",
      '      api_secret: "sk-live-\\u0041BC\\"xyz"',
      "      region: 'eu west'",
      "      note: >-",
      "        folded secret part one",
      "        folded secret part two",
      '      flags: [on, "tight, spaced"]',
      "",
    ].join("\n");
    respond = () => Response.json({
      error: "Spec parse failed",
      code: "invalid_plugin",
      details: "x-ferrum-plugins[0]: api_secret sk-live-ABC\"xyz rejected; note folded secret part " +
        "one folded secret part two; flag tight, spaced; region eu west; mode error",
    }, { status: 400 });
    const failure = await apiSpecs.update(scope, "orders-spec", yaml).catch((e: unknown) => e);

    expectDetached(failure);
    expect(Object.keys((failure as RedactedWriteError).data as object))
      .toEqual(["error", "code", "details"]);
    expect(await getApiErrorDetail(failure)).toBe(
      "invalid_plugin: x-ferrum-plugins[0]: api_secret [REDACTED] rejected; note [REDACTED] " +
        "[REDACTED]; flag [REDACTED]; region [REDACTED]; mode [REDACTED]",
    );
    expect(reported).toEqual([]);
  });

  it("keeps the document out of an unknown outcome's cause", async () => {
    respond = () => Response.json({ error: `upstream said ${QUOTED}` }, { status: 503 });
    const failure = await apiSpecs.create(scope, json).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(MutationOutcomeUnknownError);
    const cause = (failure as Error).cause;
    expectDetached(cause);
    expectRedacted(await exposure(cause), QUOTED);
    expect(reported).toEqual([]);
  });

  it("finds a quoted key's value with no space after the colon", async () => {
    // A trailing comma: not JSON, so the document is scanned as YAML, where
    // `"api_key":"…"` is still a key and its value.
    const secret = "sk-compact-0123456789";
    const compact = '{"openapi":"3.1.0","x-ferrum-plugins":[{"plugin_name":"key_auth",' +
      `"config":{"api_key":"${secret}"}}]},`;
    expect(yamlScalars(compact)).toContain(secret);
    respond = () => Response.json({
      error: "Spec parse failed",
      details: `x-ferrum-plugins[0].config: api_key ${secret} rejected`,
    }, { status: 400 });
    const failure = await apiSpecs.create(scope, compact).catch((e: unknown) => e);

    expectDetached(failure);
    expectRedacted(await exposure(failure), secret);
    expect(reported).toEqual([]);
  });

  it("joins a double-quoted scalar continued with a trailing backslash", async () => {
    const first = "first-half-of-the-secret-";
    const second = "second-half-of-the-secret";
    const yaml = [
      "x-ferrum-plugins:",
      "  - plugin_name: acme_custom",
      "    config:",
      `      api_secret: "${first}\\`,
      `        ${second}"`,
      "",
    ].join("\n");
    expect(yamlScalars(yaml)).toEqual(expect.arrayContaining([first, second, first + second]));
    respond = () => Response.json({
      error: "Spec parse failed",
      details: `api_secret ${first}${second} rejected`,
    }, { status: 400 });
    const failure = await apiSpecs.update(scope, "orders-spec", yaml).catch((e: unknown) => e);

    expectDetached(failure);
    expectRedacted(await exposure(failure), `${first}${second}`);
    expect(await getApiErrorDetail(failure))
      .toBe("Spec parse failed\napi_secret [REDACTED] rejected");
  });

  it("joins a continued double-quoted scalar whose pieces are too short to match", async () => {
    // Neither `abc` nor `defghij` is a whole token of the joined echo.
    const yaml = [
      "x-ferrum-plugins:",
      "  - plugin_name: acme_custom",
      "    config:",
      '      api_secret: "abc\\',
      '        defghij"',
      "",
    ].join("\n");
    expect(yamlScalars(yaml)).toContain("abcdefghij");
    respond = () => Response.json({
      error: "Spec parse failed",
      details: "api_secret abcdefghij rejected",
    }, { status: 400 });
    const failure = await apiSpecs.update(scope, "orders-spec", yaml).catch((e: unknown) => e);

    expectDetached(failure);
    expect(await exposure(failure)).not.toContain("abcdefghij");
    expect(await getApiErrorDetail(failure))
      .toBe("Spec parse failed\napi_secret [REDACTED] rejected");
  });

  it("finds every key and value pair when several share a line", async () => {
    // A trailing comma: not JSON, so each line is scanned as YAML.
    const secret = "sk-shared-line-0123456789";
    const document = [
      "{",
      '  "openapi": "3.1.0", "x-ferrum-plugins": [{"plugin_name": "key_auth", ' +
        `"config": {"api_key": "${secret}"}}],`,
      '  "info": {"title": "Orders", "version": "1"},',
      "},",
    ].join("\n");
    expect(yamlScalars(document)).toContain(secret);
    respond = () => Response.json({
      error: "Spec parse failed",
      details: `x-ferrum-plugins[0].config: api_key ${secret} rejected`,
    }, { status: 400 });
    const failure = await apiSpecs.create(scope, document).catch((e: unknown) => e);

    expectDetached(failure);
    expectRedacted(await exposure(failure), secret);
    expect(reported).toEqual([]);
  });

  it("finds each pair of a flow mapping continued onto a line that starts with a key", async () => {
    const yaml = [
      "x-ferrum-plugins:",
      "  - plugin_name: acme_custom",
      "    config: {mode: strict,",
      "      api_key: s3cretvalue, header: X}",
      "",
    ].join("\n");
    expect(yamlScalars(yaml)).toEqual(expect.arrayContaining(["strict", "s3cretvalue", "X"]));
    respond = () => Response.json({
      error: "Spec parse failed",
      details: "api_key s3cretvalue rejected",
    }, { status: 400 });
    const failure = await apiSpecs.update(scope, "orders-spec", yaml).catch((e: unknown) => e);

    expectDetached(failure);
    expect(await exposure(failure)).not.toContain("s3cretvalue");
    expect(await getApiErrorDetail(failure)).toBe("Spec parse failed\napi_key [REDACTED] rejected");
  });

  it("finds YAML scalars without a parser, but not a line that is only a key", () => {
    const scalars = yamlScalars([
      "x-ferrum-plugins:",
      "  - &cfg !!str 'it''s'",
      '  - "a\\x41"',
      "  - {token: t0ken-value, nested: [x, 'y, z']}",
    ].join("\n"));
    expect(scalars).not.toContain("x-ferrum-plugins:");
    expect(scalars).toEqual(expect.arrayContaining(["it's", "aA", "t0ken-value", "x", "y, z"]));
  });

  it("scans a long comma list and retains its last scalar", () => {
    const last = "comma-list-secret-0123456789";
    const items = Array.from({ length: 2000 }, (_, index) => `item-${index}`);
    const document = `[${items.join(", ")}, ${last}]`;

    expect(yamlScalars(document)).toContain(last);
  });

  it("scans a long chain of quoted keys without recursive expansion", () => {
    const secret = "quoted-chain-secret-0123456789";
    const document = `${'"a": '.repeat(2000)}"${secret}"`;

    expect(yamlScalars(document)).toContain(secret);
  });

  it("scans deeply nested flow brackets without recursive expansion", () => {
    const secret = "nested-flow-secret-0123456789";
    const document = `${"[".repeat(2000)}${secret}${"]".repeat(2000)}`;

    expect(yamlScalars(document)).toContain(secret);
  });

  it("joins short continued secrets even when a comment contains an unmatched quote", () => {
    const yaml = ['# "unmatched comment quote', 'api_secret: "abc\\', '  defghij"'].join("\n");

    expect(yamlScalars(yaml)).toContain("abcdefghij");
  });

  it("joins a long sequence of continued lines", () => {
    const parts = Array.from({ length: 300 }, (_, index) => `piece${index}`);
    const yaml = [
      `api_secret: "${parts[0]}\\`,
      ...parts.slice(1, -1).map((part) => `  ${part}\\`),
      `  ${parts.at(-1)}"`,
    ].join("\n");

    expect(yamlScalars(yaml)).toContain(parts.join(""));
  });

  it("keeps block-scalar lines that end in a colon", () => {
    const yaml = [
      "description: |",
      "",
      "  secretpart:",
      "  another secret line",
      "next: value",
    ].join("\n");

    expect(yamlScalars(yaml)).toContain("secretpart:");
  });

  it("recognizes block-scalar headers after anchors and tags", () => {
    const scalars = yamlScalars([
      "api_secret: &a |",
      "  firstpart:",
      "token: !!str |",
      "  secondpart:",
      "--- |",
      "  thirdpart:",
    ].join("\n"));

    expect(scalars).toEqual(
      expect.arrayContaining(["firstpart:", "secondpart:", "thirdpart:"]),
    );
  });

  it("does not treat a comment's block header as a scalar header", () => {
    const commentScalars = yamlScalars([
      "# usage: |",
      "  x-ferrum-plugins:",
      "api_secret: actual-secret-value",
    ].join("\n"));
    const blockScalars = yamlScalars(["description: |", "  x-ferrum-plugins:"].join("\n"));

    expect(commentScalars).not.toContain("x-ferrum-plugins:");
    expect(commentScalars).toContain("actual-secret-value");
    expect(blockScalars).toContain("x-ferrum-plugins:");
  });

  it("opens a double-quoted scalar after a comment marker, as the line scan did", () => {
    const yaml = [
      'url: http://x # "abcdefgh',
      '  ijklmnop"',
      'note: y # "short\\',
      '  value"',
    ].join("\n");

    expect(yamlScalars(yaml)).toEqual(expect.arrayContaining(["abcdefgh", "shortvalue"]));
  });

  it("joins every line of a continuation the primary tracker has lost track of", () => {
    // The quote in the block scalar's prose leaves the primary tracker out of
    // step, so only the tracker that starts on each line joins the value.
    const yaml = [
      "description: |",
      '  He said "hello',
      'api_secret: "abc\\',
      "  def\\",
      '  ghi"',
    ].join("\n");
    const scalars = yamlScalars(yaml);

    expect(scalars).toContain("abcdefghi");
    expect(scalars).not.toContain("abcdef\\ghi");
  });

  it("indents block-scalar content past the key that introduces it", () => {
    const scalars = yamlScalars([
      "paths:",
      "  - description: |",
      "      firstpart:",
      "      note: |",
      "      secondpart:",
      "    x-ferrum-plugins:",
      "  - |",
      "    thirdpart:",
      "x-ferrum-plugins:",
    ].join("\n"));

    expect(scalars).toEqual(expect.arrayContaining(["firstpart:", "secondpart:", "thirdpart:"]));
    expect(scalars).not.toContain("x-ferrum-plugins:");
  });
});
