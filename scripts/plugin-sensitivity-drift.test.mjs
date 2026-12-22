import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareSensitivity,
  edgeMainTables,
  foundryTables,
  orderDependentRules,
  parseKafkaSafeProperties,
  parseSensitivitySchemas,
  SENSITIVITY_VARIANTS,
} from "./plugin-sensitivity-drift.mjs";
import { readSupportedPairing } from "./supported-pairing.mjs";
import {
  PLUGIN_SENSITIVITY,
  PLUGIN_SENSITIVITY_SOURCE,
  pluginSensitivityRules,
  UNRELEASED_PLUGIN_SENSITIVITY,
} from "../src/api/pluginSensitivity.ts";

const UNKNOWN_RULE_CONSTRUCTOR_JWT_CLAIM_PATTERN = /unknown rule constructor `jwt_claim`/;
const UNSUPPORTED_HASHED_SENSITIVITY_PATTERN =
  /FieldSensitivity::Hashed is not one Foundry implements/;
const UNKNOWN_RULE_SET_EXTRA_RULES_PATTERN = /unknown rule set `EXTRA_RULES`/;
const CORS_APPEARS_TWICE_PATTERN = /`cors` appears twice/;
const PLUGIN_SENSITIVITY_SCHEMAS_NOT_FOUND_PATTERN = /`PLUGIN_SENSITIVITY_SCHEMAS` not found/;

/** Shaped like Edge's `plugin_config_projection.rs`, comments and all. */
const SOURCE = `
//! Module docs mentioning \`const fn\` and "quotes".

use serde_json::Value;

pub enum FieldSensitivity {
    Secret,
    EndpointUrl,
    RedisUrl,
    KafkaProducerProperties,
    PrivateKeySource,
    CertificateSource,
    EndpointPath,
}

pub struct SensitivityRule {
    pub path: &'static [&'static str],
    pub sensitivity: FieldSensitivity,
}

const fn secret(path: &'static [&'static str]) -> SensitivityRule {
    SensitivityRule {
        path,
        sensitivity: FieldSensitivity::Secret,
    }
}

const fn endpoint_url(path: &'static [&'static str]) -> SensitivityRule {
    SensitivityRule {
        path,
        sensitivity: FieldSensitivity::EndpointUrl,
    }
}

const fn redis_url(path: &'static [&'static str]) -> SensitivityRule {
    SensitivityRule {
        path,
        sensitivity: FieldSensitivity::RedisUrl,
    }
}

const fn private_key_source(path: &'static [&'static str]) -> SensitivityRule {
    SensitivityRule {
        path,
        sensitivity: FieldSensitivity::PrivateKeySource,
    }
}

const fn endpoint_path(path: &'static [&'static str]) -> SensitivityRule {
    SensitivityRule {
        path,
        sensitivity: FieldSensitivity::EndpointPath,
    }
}

const fn certificate_source(path: &'static [&'static str]) -> SensitivityRule {
    SensitivityRule {
        path,
        sensitivity: FieldSensitivity::CertificateSource,
    }
}

/// The \`redis_url\` rule shared by every Redis-backed plugin.
const REDIS_BACKED: &[SensitivityRule] = &[redis_url(&["redis_url"])];

const NONE: &[SensitivityRule] = &[];

pub const PLUGIN_SENSITIVITY_SCHEMAS: &[(&str, &[SensitivityRule])] = &[
    // ---- Tracing ("quoted" in a comment) ----
    (
        "otel_tracing",
        &[
            endpoint_url(&["endpoint"]),
            secret(&["authorization"]),
            /* block comment */ secret(&["headers", "*"]),
        ],
    ),
    ("cors", NONE),
    ("rate_limiting", REDIS_BACKED),
    (
        "kafka_logging",
        &[SensitivityRule {
            path: &["producer_config"],
            sensitivity: FieldSensitivity::KafkaProducerProperties,
        }],
    ),
];

pub const KAFKA_SAFE_PRODUCER_PROPERTIES: &[&str] = &[
    "acks",
    // a comment between entries
    "linger.ms",
];

fn is_quote(c: char) -> bool {
    c == '"' || c == '\\''
}
`;

const PARSED = new Map([
  ["otel_tracing", [
    { path: ["endpoint"], sensitivity: "endpoint" },
    { path: ["authorization"], sensitivity: "secret" },
    { path: ["headers", "*"], sensitivity: "secret" },
  ]],
  ["cors", []],
  ["rate_limiting", [{ path: ["redis_url"], sensitivity: "redis" }]],
  ["kafka_logging", [{ path: ["producer_config"], sensitivity: "kafka" }]],
]);

function tables(schemas, kafka = ["acks", "linger.ms"]) {
  return { schemas, kafka: new Set(kafka) };
}

const RUST_CONSTRUCTOR = {
  secret: "secret",
  endpoint: "endpoint_url",
  redis: "redis_url",
  certificate: "certificate_source",
  "private-key": "private_key_source",
  "endpoint-path": "endpoint_path",
};

/** Foundry's table rendered back as the Rust Edge writes it. */
function renderRust({ schemas, kafka }) {
  const rule = ({ path, sensitivity }) => {
    const segments = `&[${path.map((segment) => JSON.stringify(segment)).join(", ")}]`;
    return sensitivity === "kafka"
      ? `SensitivityRule { path: ${segments}, sensitivity: FieldSensitivity::KafkaProducerProperties }`
      : `${RUST_CONSTRUCTOR[sensitivity]}(${segments})`;
  };
  const header = SOURCE.slice(0, SOURCE.indexOf("pub const PLUGIN_SENSITIVITY_SCHEMAS"));
  return [
    header,
    "pub const PLUGIN_SENSITIVITY_SCHEMAS: &[(&str, &[SensitivityRule])] = &[",
    ...[...schemas].map(([plugin, rules]) =>
      `    (${JSON.stringify(plugin)}, ${rules.length === 0 ? "NONE" : `&[${rules.map(rule).join(", ")}]`}),`),
    "];",
    "pub const KAFKA_SAFE_PRODUCER_PROPERTIES: &[&str] = &[",
    ...[...kafka].map((property) => `    ${JSON.stringify(property)},`),
    "];",
  ].join("\n");
}

test("parses Edge's table: constructors, named rule sets, struct literals, and comments", () => {
  assert.deepEqual(parseSensitivitySchemas(SOURCE), PARSED);
  assert.deepEqual(parseKafkaSafeProperties(SOURCE), new Set(["acks", "linger.ms"]));
});

test("a faithful transcription has no findings, whatever the rule order", () => {
  const reordered = new Map(PARSED);
  reordered.set("otel_tracing", [...PARSED.get("otel_tracing")].reverse());
  assert.deepEqual(compareSensitivity(tables(PARSED), tables(reordered)), []);
});

test("reports rules whose order would change which sites Edge handles first", () => {
  const overlapping = new Map(PARSED);
  overlapping.set("otel_tracing", [
    { path: ["Headers"], sensitivity: "secret" },
    { path: ["headers", "*"], sensitivity: "secret" },
  ]);
  overlapping.set("kafka_logging", [
    { path: ["producer_config"], sensitivity: "kafka" },
    { path: ["producer_config"], sensitivity: "secret" },
  ]);
  const findings = compareSensitivity(tables(overlapping), tables(overlapping));
  assert.deepEqual(findings, [
    {
      plugin: "otel_tracing",
      status: "order-dependent",
      edge: ["secret Headers / secret headers.*"],
      foundry: null,
    },
    {
      plugin: "kafka_logging",
      status: "order-dependent",
      edge: ["kafka producer_config / secret producer_config"],
      foundry: null,
    },
  ]);
  // Sibling paths, duplicates, and the pinned tables overlap nowhere.
  assert.deepEqual(orderDependentRules(PARSED.get("otel_tracing")), []);
  assert.deepEqual(orderDependentRules([
    { path: ["a"], sensitivity: "secret" },
    { path: ["a"], sensitivity: "secret" },
  ]), []);
  // Equal length is not a duplicate when a segment differs: `x.*` renders
  // `/config/x/0` as an object before `x.b` can record `/config/x/0/b`.
  assert.deepEqual(orderDependentRules([
    { path: ["x", "*"], sensitivity: "secret" },
    { path: ["x", "b"], sensitivity: "secret" },
  ]), ["secret x.* / secret x.b"]);
  for (const [plugin, rules] of foundryTables().schemas) {
    assert.deepEqual(orderDependentRules(rules), [], plugin);
  }
});

test("reports a built-in Foundry is missing, a changed rule, an extra plugin, and Kafka drift", () => {
  const edge = new Map(PARSED);
  edge.set("new_builtin", [{ path: ["token"], sensitivity: "secret" }]);
  edge.set("rate_limiting", [
    { path: ["redis_url"], sensitivity: "redis" },
    { path: ["headers", "*"], sensitivity: "secret" },
  ]);
  const foundry = new Map(PARSED);
  foundry.set("retired_builtin", []);

  assert.deepEqual(
    compareSensitivity(tables(edge, ["acks", "linger.ms", "batch.size"]), tables(foundry, ["acks", "retries"])),
    [
      {
        plugin: "rate_limiting",
        status: "changed",
        edge: ["redis redis_url", "secret headers.*"],
        foundry: ["redis redis_url"],
      },
      { plugin: "new_builtin", status: "missing", edge: ["secret token"], foundry: null },
      { plugin: "retired_builtin", status: "extra", edge: null, foundry: [] },
      {
        plugin: "KAFKA_SAFE_PRODUCER_PROPERTIES",
        status: "changed",
        edge: ["+ linger.ms", "+ batch.size"],
        foundry: ["- retries"],
      },
    ],
  );
});

test("reads Edge v0.9.21's certificate, private-key, and destination-path classes (ferrum-edge#7054)", () => {
  // Shaped like Edge's constructors and rules for these classes.
  const rules = `
    (
        "mtls_auth",
        // Inline CA certificates; a pasted certificate-plus-key bundle is
        // withheld.
        &[certificate_source(&[
            "allowed_issuers",
            "*",
            "ca_certificate_pem",
        ])],
    ),
    (
        "request_mirror",
        &[endpoint_path(&["mirror_path"])],
    ),
    (
        "udp_logging",
        &[
            private_key_source(&["dtls_key_path"]),
            certificate_source(&["dtls_cert_path"]),
            certificate_source(&["dtls_ca_cert_path"]),
        ],
    ),
    ("cors", NONE),`;
  const source = SOURCE.replace('    ("cors", NONE),', rules);
  const parsed = parseSensitivitySchemas(source);
  assert.deepEqual(parsed.get("mtls_auth"), [
    { path: ["allowed_issuers", "*", "ca_certificate_pem"], sensitivity: "certificate" },
  ]);
  assert.deepEqual(parsed.get("request_mirror"), [
    { path: ["mirror_path"], sensitivity: "endpoint-path" },
  ]);
  assert.deepEqual(parsed.get("udp_logging"), [
    { path: ["dtls_key_path"], sensitivity: "private-key" },
    { path: ["dtls_cert_path"], sensitivity: "certificate" },
    { path: ["dtls_ca_cert_path"], sensitivity: "certificate" },
  ]);
  // A struct literal names the variant directly.
  const literal = SOURCE.replace(
    "FieldSensitivity::KafkaProducerProperties,\n        }",
    "FieldSensitivity::CertificateSource,\n        }",
  );
  assert.deepEqual(parseSensitivitySchemas(literal).get("kafka_logging"), [
    { path: ["producer_config"], sensitivity: "certificate" },
  ]);
  // Every variant the parser accepts is one the replay and redaction handle.
  assert.deepEqual(Object.values(SENSITIVITY_VARIANTS).sort(), [
    "certificate", "endpoint", "endpoint-path", "kafka", "private-key", "redis", "secret",
  ]);
});

test("fails loudly on a shape it cannot read rather than passing over it", () => {
  assert.throws(
    () => parseSensitivitySchemas(SOURCE.replace('("cors", NONE)', '("cors", &[jwt_claim(&["sub"])])')),
    UNKNOWN_RULE_CONSTRUCTOR_JWT_CLAIM_PATTERN,
  );
  assert.throws(
    () => parseSensitivitySchemas(SOURCE.replace("FieldSensitivity::KafkaProducerProperties,\n        }", "FieldSensitivity::Hashed,\n        }")),
    UNSUPPORTED_HASHED_SENSITIVITY_PATTERN,
  );
  assert.throws(
    () => parseSensitivitySchemas(SOURCE.replace('("cors", NONE)', '("cors", EXTRA_RULES)')),
    UNKNOWN_RULE_SET_EXTRA_RULES_PATTERN,
  );
  assert.throws(
    () => parseSensitivitySchemas(SOURCE.replace('("rate_limiting", REDIS_BACKED)', '("cors", REDIS_BACKED)')),
    CORS_APPEARS_TWICE_PATTERN,
  );
  assert.throws(
    () => parseSensitivitySchemas(SOURCE.replace("PLUGIN_SENSITIVITY_SCHEMAS", "RENAMED")),
    PLUGIN_SENSITIVITY_SCHEMAS_NOT_FOUND_PATTERN,
  );
});

test("reads back every shape Foundry's own table uses", () => {
  const foundry = foundryTables();
  const source = renderRust(foundry);
  assert.deepEqual(compareSensitivity(
    { schemas: parseSensitivitySchemas(source), kafka: parseKafkaSafeProperties(source) },
    foundry,
  ), []);
  assert.ok(foundry.schemas.size > 50);
});

test("an unreleased rule matches Edge main and leaves the pinned comparison exact (#848)", () => {
  const read = (declared) => {
    const source = renderRust(declared);
    return { schemas: parseSensitivitySchemas(source), kafka: parseKafkaSafeProperties(source) };
  };
  // Edge main with exactly the unreleased rules is clean; without them (Edge
  // dropped one, or this is the pinned release) each one is reported.
  assert.deepEqual(compareSensitivity(read(edgeMainTables()), edgeMainTables()), []);
  assert.deepEqual(
    compareSensitivity(read(foundryTables()), edgeMainTables()).map(({ plugin }) => plugin).sort(),
    [...UNRELEASED_PLUGIN_SENSITIVITY.keys()].sort(),
  );
  // The pinned table never absorbs them: a pin that has them fails until they
  // move into PLUGIN_SENSITIVITY.
  assert.deepEqual(
    compareSensitivity(read(edgeMainTables()), foundryTables()).map(({ plugin }) => plugin).sort(),
    [...UNRELEASED_PLUGIN_SENSITIVITY.keys()].sort(),
  );
});

test("unreleased rules only add paths, and Foundry classifies by both lists", () => {
  for (const [plugin, rules] of UNRELEASED_PLUGIN_SENSITIVITY) {
    assert.ok(rules.length > 0, `${plugin} lists a rule`);
    // Neither a duplicate of a pinned rule (move it, do not copy it) nor a
    // second handling of a path the pinned table already classifies.
    const paths = [...(PLUGIN_SENSITIVITY.get(plugin) ?? []), ...rules].map(({ path }) =>
      path.join("."));
    assert.equal(new Set(paths).size, paths.length, `${plugin} classifies each path once`);
    assert.deepEqual(orderDependentRules(edgeMainTables().schemas.get(plugin)), [], plugin);
  }
  for (const [plugin, rules] of PLUGIN_SENSITIVITY) {
    assert.deepEqual(
      pluginSensitivityRules(plugin),
      [...rules, ...(UNRELEASED_PLUGIN_SENSITIVITY.get(plugin) ?? [])],
      plugin,
    );
  }
  // An unnamed plugin stays secret throughout.
  assert.equal(pluginSensitivityRules("not_a_builtin"), undefined);
});

test("the table records the Edge source CI pins, so moving the pin means re-reading it", () => {
  assert.equal(PLUGIN_SENSITIVITY_SOURCE.commit, readSupportedPairing().edge.source_commit);
});
