import { describe, expect, it } from "vitest";
import {
  guidedConfigWarnings,
  readGuidedConfig,
  unmodelledEnumSpelling,
  validateGuidedConfig,
  writeGuidedConfig,
  type GuidedValues,
  type JsonObject,
} from "./pluginGuidedConfig";
import { getGuidedSchema, GUIDED_PLUGINS } from "./pluginSchemas";
import { getPluginConfigDefault } from "./pluginConfigDefaults";

const keyAuth = getGuidedSchema("key_auth")!;
const rateLimiting = getGuidedSchema("rate_limiting")!;
const cors = getGuidedSchema("cors")!;

function roundTrip(schema: typeof keyAuth, config: JsonObject): JsonObject {
  const values = readGuidedConfig(schema, config);
  return writeGuidedConfig(schema, config, values, values);
}

describe("losslessness", () => {
  it("returns an untouched configuration byte-identically", () => {
    const config: JsonObject = {
      key_location: "header:X-Custom-Key",
      hide_credentials: false,
    };
    expect(JSON.stringify(roundTrip(keyAuth, config))).toBe(JSON.stringify(config));
  });

  it("preserves fields the descriptors do not model", () => {
    // A newer gateway field, or one this reduction deliberately leaves out.
    const config: JsonObject = {
      key_location: "header:X-API-Key",
      a_field_from_a_newer_gateway: { nested: [1, 2, 3] },
    };
    const values = readGuidedConfig(keyAuth, config);
    const edited = writeGuidedConfig(
      keyAuth,
      config,
      { ...values, key_location: { present: true, text: "query:api_key" } },
      values,
    );
    expect(edited.key_location).toBe("query:api_key");
    expect(edited.a_field_from_a_newer_gateway).toEqual({ nested: [1, 2, 3] });
  });

  it("keeps key order so an untouched round trip is stable", () => {
    const config: JsonObject = { hide_credentials: true, key_location: "header:X-Key" };
    expect(Object.keys(roundTrip(keyAuth, config))).toEqual([
      "hide_credentials",
      "key_location",
    ]);
  });

  it("round-trips every shipped default template unchanged", () => {
    for (const plugin of GUIDED_PLUGINS) {
      const schema = getGuidedSchema(plugin)!;
      const template = getPluginConfigDefault(plugin) as JsonObject;
      expect(schema.unsupported(template), `${plugin} template`).toBeNull();
      expect(JSON.stringify(roundTrip(schema, template)), plugin).toBe(
        JSON.stringify(template),
      );
    }
  });

  it("edits a nested rule without disturbing its siblings", () => {
    const config: JsonObject = {
      limit_by: "consumer",
      limits: [
        {
          scope: "default",
          requests_per_second: 400,
          an_unmodelled_rule_field: true,
        },
      ],
    };
    const values = readGuidedConfig(rateLimiting, config);
    const edited = writeGuidedConfig(
      rateLimiting,
      config,
      {
        ...values,
        "limits.0.requests_per_second": { present: true, text: "900" },
      },
      values,
    );
    expect(edited.limits).toEqual([
      {
        scope: "default",
        requests_per_second: 900,
        an_unmodelled_rule_field: true,
      },
    ]);
  });

  it.each<{ state: string; raw: JsonObject }>([
    {
      state: "object",
      raw: {
        mcp_tool_calls: {
          tools: ["search", "lookup"],
          per_tool: true,
          endpoint_path: "/mcp",
        },
      },
    },
    { state: "explicit null", raw: { mcp_tool_calls: null } },
    { state: "omitted", raw: {} },
  ])("preserves $state MCP tool counting policy during a guided rate edit", ({ raw }) => {
    const config: JsonObject = {
      ...raw,
      limits: [{ scope: "default", requests_per_second: 100, raw_rule_field: null }],
      raw_policy: { enabled: false, nested: [null, { value: "untouched" }] },
    };
    const original = JSON.stringify(config);
    expect(rateLimiting.unsupported(config)).toBeNull();
    const values = readGuidedConfig(rateLimiting, config);
    expect(Object.keys(values).some((path) => path.startsWith("mcp_tool_calls"))).toBe(false);
    const draft = { ...values, "limits.0.requests_per_second": { present: true, text: "200" } };
    const edited = writeGuidedConfig(rateLimiting, config, draft, values);

    expect(edited).toEqual({
      ...config,
      limits: [{ scope: "default", requests_per_second: 200, raw_rule_field: null }],
    });
    expect(Object.hasOwn(edited, "mcp_tool_calls")).toBe(Object.hasOwn(raw, "mcp_tool_calls"));
    expect(edited.mcp_tool_calls).toEqual(config.mcp_tool_calls);
    expect(Object.keys(edited)).toEqual(Object.keys(config));
    expect(JSON.stringify(config)).toBe(original);
    if (edited.mcp_tool_calls !== null && typeof edited.mcp_tool_calls === "object") {
      expect(edited.mcp_tool_calls).not.toBe(config.mcp_tool_calls);
      expect(Object.keys(edited.mcp_tool_calls)).toEqual(["tools", "per_tool", "endpoint_path"]);
    }
    expect(validateGuidedConfig(rateLimiting, draft, edited, values)).toEqual([]);
  });
});

describe("omission and clear semantics", () => {
  it("keeps an absent field absent", () => {
    const config: JsonObject = { key_location: "header:X-API-Key" };
    expect("hide_credentials" in roundTrip(keyAuth, config)).toBe(false);
  });

  it("keeps an explicit null distinct from absent", () => {
    const config: JsonObject = { limit_by: null, limits: [{ scope: "default", requests_per_second: 1 }] };
    const result = roundTrip(rateLimiting, config);
    expect("limit_by" in result).toBe(true);
    expect(result.limit_by).toBeNull();
  });

  it("keeps literal `null` strings and surrounding whitespace when another field changes", () => {
    const config: JsonObject = {
      limits: [{ scope: "default", requests_per_second: 100 }],
      redis_key_prefix: "  null  ",
      redis_username: "null",
    };
    const values = readGuidedConfig(rateLimiting, config);
    const edited = writeGuidedConfig(
      rateLimiting,
      config,
      { ...values, "limits.0.requests_per_second": { present: true, text: "200" } },
      values,
    );

    expect(edited.redis_key_prefix).toBe("  null  ");
    expect(edited.redis_username).toBe("null");
  });

  it("keeps explicitly null text fields null until the field is edited", () => {
    const config: JsonObject = {
      limits: [{ scope: "default", requests_per_second: 100 }],
      redis_key_prefix: null,
    };
    const values = readGuidedConfig(rateLimiting, config);
    const edited = writeGuidedConfig(
      rateLimiting,
      config,
      { ...values, "limits.0.requests_per_second": { present: true, text: "200" } },
      values,
    );

    expect(edited.redis_key_prefix).toBeNull();
  });

  it("keeps an explicit null boolean when another field is edited", () => {
    const config: JsonObject = {
      key_location: "header:X-API-Key",
      hide_credentials: null,
    };
    const values = readGuidedConfig(keyAuth, config);
    const edited = writeGuidedConfig(
      keyAuth,
      config,
      { ...values, key_location: { present: true, text: "query:api_key" } },
      values,
    );

    expect(edited).toEqual({
      key_location: "query:api_key",
      hide_credentials: null,
    });
  });

  it("allows an explicit null boolean to be deliberately changed", () => {
    const config: JsonObject = { hide_credentials: null };
    const values = readGuidedConfig(keyAuth, config);
    const edited = writeGuidedConfig(
      keyAuth,
      config,
      {
        ...values,
        hide_credentials: { present: true, text: "true", checked: true },
      },
      values,
    );

    expect(edited.hide_credentials).toBe(true);
  });

  it("removes the key when a field is explicitly omitted", () => {
    const config: JsonObject = { key_location: "header:X-API-Key", hide_credentials: false };
    const values = readGuidedConfig(keyAuth, config);
    const edited = writeGuidedConfig(
      keyAuth,
      config,
      { ...values, hide_credentials: { ...values.hide_credentials!, present: false } },
      values,
    );
    expect("hide_credentials" in edited).toBe(false);
    expect(edited.key_location).toBe("header:X-API-Key");
  });

  it("keeps an explicitly empty list rather than dropping it", () => {
    const config: JsonObject = {
      allowed_origins: ["https://app.example.com"],
      exposed_headers: [],
    };
    const result = roundTrip(cors, config);
    expect(result.exposed_headers).toEqual([]);
  });
});

describe("secret-bearing fields", () => {
  const config: JsonObject = {
    limits: [{ scope: "default", requests_per_second: 10 }],
    sync_mode: "redis",
    redis_url: "redis://redis.internal:6379/0",
    redis_password: "a-real-password",
  };

  it("never reads the stored value into the editor", () => {
    const values = readGuidedConfig(rateLimiting, config);
    expect(values.redis_password).toEqual({ present: true, text: "", checked: undefined });
    expect(JSON.stringify(values)).not.toContain("a-real-password");
  });

  it("keeps the stored value when the operator does not type one", () => {
    const values = readGuidedConfig(rateLimiting, config);
    const edited = writeGuidedConfig(
      rateLimiting,
      config,
      { ...values, sync_mode: { present: true, text: "local" } },
      values,
    );
    expect(edited.redis_password).toBe("a-real-password");
  });

  it("flags whitespace typed over a stored secret instead of saving it silently", () => {
    const values = readGuidedConfig(rateLimiting, config);
    const draft = { ...values, redis_password: { present: true, text: "   " } };
    const issues = validateGuidedConfig(rateLimiting, draft, config, values);
    expect(issues.map((issue) => issue.path)).toContain("redis_password");
  });

  it("replaces it when the operator types a new one", () => {
    const values = readGuidedConfig(rateLimiting, config);
    const edited = writeGuidedConfig(
      rateLimiting,
      config,
      { ...values, redis_password: { present: true, text: "rotated" } },
      values,
    );
    expect(edited.redis_password).toBe("rotated");
  });

  it("removes it when the operator omits the field", () => {
    const values = readGuidedConfig(rateLimiting, config);
    const edited = writeGuidedConfig(
      rateLimiting,
      config,
      { ...values, redis_password: { present: false, text: "" } },
      values,
    );
    expect("redis_password" in edited).toBe(false);
  });
});

describe("unsupported shapes fall back rather than reshaping", () => {
  it("declines a multi-rule rate-limit policy", () => {
    const reason = rateLimiting.unsupported({
      limit_by: "consumer",
      limits: [
        { scope: "default", requests_per_second: 10 },
        { scope: "consumers", consumers: ["alice"], requests_per_second: 100 },
      ],
    });
    expect(reason).toContain("2 rate-limit rules");
  });

  it("declines Istio StringMatch origins instead of rewriting them", () => {
    const reason = cors.unsupported({
      allowed_origins: [{ prefix: "https://app." }],
    });
    expect(reason).toContain("StringMatch");
  });

  it("declines an Istio-projected CORS policy whose omissions mean something else", () => {
    expect(
      cors.unsupported({ allowed_origins: ["*"], unmatched_preflights: "ignore" }),
    ).toContain("unmatched_preflights");
  });

  it("declines an ordered list of key locations instead of flattening it", () => {
    const reason = keyAuth.unsupported({ key_location: ["header:X-API-Key", "query:api_key"] });
    expect(reason).toContain("ordered list");
    expect(keyAuth.unsupported({ key_location: "header:X-API-Key" })).toBeNull();
  });

  it("accepts the ordinary shapes", () => {
    expect(cors.unsupported({ allowed_origins: ["https://app.example.com"] })).toBeNull();
    expect(
      rateLimiting.unsupported({ limits: [{ scope: "default", requests_per_second: 1 }] }),
    ).toBeNull();
  });
});

describe("validation", () => {
  function issuesFor(schema: typeof keyAuth, config: JsonObject, overrides: GuidedValues = {}) {
    const values = { ...readGuidedConfig(schema, config), ...overrides };
    const written = writeGuidedConfig(schema, config, values, values);
    return validateGuidedConfig(schema, values, written);
  }

  it("reports a numeric bound from the schema", () => {
    const issues = issuesFor(
      rateLimiting,
      { limits: [{ scope: "default", requests_per_second: 10 }] },
      { "limits.0.requests_per_second": { present: true, text: "2000000" } },
    );
    expect(issues.map((issue) => issue.message).join(" ")).toContain("at most 1000000");
  });

  it("bounds the Edge v0.9.15 IPv6 prefix and leaves it omitted by default", () => {
    const config: JsonObject = { limits: [{ scope: "default", requests_per_second: 10 }] };
    expect("ipv6_prefix" in roundTrip(rateLimiting, config)).toBe(false);
    for (const [text, message] of [
      ["0", "IPv6 prefix length must be at least 1."],
      ["129", "IPv6 prefix length must be at most 128."],
    ]) {
      const issues = issuesFor(rateLimiting, config, { ipv6_prefix: { present: true, text } });
      expect(issues.map((issue) => issue.message)).toEqual([message]);
    }
    const perAddress = { ipv6_prefix: { present: true, text: "128" } };
    expect(issuesFor(rateLimiting, config, perAddress)).toEqual([]);
    const values = { ...readGuidedConfig(rateLimiting, config), ...perAddress };
    expect(writeGuidedConfig(rateLimiting, config, values, values).ipv6_prefix).toBe(128);
  });

  it("models the Edge v0.9.19+ aggregate limit and key-state cap", () => {
    const config: JsonObject = { limits: [{ scope: "default", requests_per_second: 10 }] };
    expect("max_state_entries" in roundTrip(rateLimiting, config)).toBe(false);
    expect(issuesFor(rateLimiting, config, { limit_by: { present: true, text: "service" } }))
      .toEqual([]);
    for (const [text, message] of [
      ["0", "Maximum tracked keys must be at least 1."],
      ["10000001", "Maximum tracked keys must be at most 10000000."],
    ]) {
      const issues = issuesFor(rateLimiting, config, { max_state_entries: { present: true, text } });
      expect(issues.map((issue) => issue.message)).toEqual([message]);
    }
    const capped = {
      limit_by: { present: true, text: "service" },
      max_state_entries: { present: true, text: "5000" },
    };
    const values = { ...readGuidedConfig(rateLimiting, config), ...capped };
    expect(writeGuidedConfig(rateLimiting, config, values, values)).toMatchObject({
      limit_by: "service",
      max_state_entries: 5000,
    });
  });

  it("bounds the Edge v0.9.19+ CORS lists at 128 entries", () => {
    const config: JsonObject = { allowed_origins: ["https://app.example.com"] };
    const methods = Array.from({ length: 129 }, (_, index) => `M${index}`).join("\n");
    const issues = issuesFor(cors, config, { allowed_methods: { present: true, text: methods } });
    expect(issues.map((issue) => issue.message)).toEqual([
      "Allowed methods allows at most 128 entries.",
    ]);
  });

  it("writes the Edge v0.9.19+ Private Network Access opt-in only when set", () => {
    const config: JsonObject = { allowed_origins: ["https://app.example.com"] };
    expect("allow_private_network" in roundTrip(cors, config)).toBe(false);
    const optIn = { allow_private_network: { present: true, text: "", checked: true } };
    const values = { ...readGuidedConfig(cors, config), ...optIn };
    expect(writeGuidedConfig(cors, config, values, values).allow_private_network).toBe(true);
  });

  it("reports a non-integer where the schema requires one", () => {
    const issues = issuesFor(
      rateLimiting,
      { limits: [{ scope: "default", requests_per_second: 10 }] },
      { "limits.0.requests_per_second": { present: true, text: "12.5" } },
    );
    expect(issues[0]?.message).toContain("whole number");
  });

  it("reports an enum value the schema does not allow", () => {
    const issues = issuesFor(
      rateLimiting,
      { limits: [{ scope: "default", requests_per_second: 10 }] },
      { sync_mode: { present: true, text: "postgres" } },
    );
    expect(issues[0]?.message).toContain("local, redis");
  });

  it("reports a required field that is not set", () => {
    const issues = issuesFor(cors, { allowed_origins: ["https://a.example"] }, {
      allowed_origins: { present: false, text: "" },
    });
    expect(issues[0]?.message).toContain("required");
  });

  it("reports a pattern the schema states, with its hint", () => {
    const issues = issuesFor(keyAuth, { key_location: "header:X-API-Key" }, {
      key_location: { present: true, text: "cookie:session" },
    });
    expect(issues[0]?.message).toContain("header:<name>");
  });

  it("reports an item pattern on a list", () => {
    const issues = issuesFor(cors, { allowed_origins: ["https://a.example"] }, {
      allowed_methods: { present: true, text: "GET\nNOT A METHOD" },
    });
    expect(issues[0]?.message).toContain("NOT A METHOD");
  });

  it("enforces the schema's mutually exclusive rate styles", () => {
    const issues = issuesFor(
      rateLimiting,
      { limits: [{ scope: "default", requests_per_second: 10, window_seconds: 60, max_requests: 5 }] },
    );
    expect(issues.map((issue) => issue.message).join(" ")).toContain("never both");
  });

  it("enforces that redis counters need an endpoint", () => {
    const issues = issuesFor(
      rateLimiting,
      { limits: [{ scope: "default", requests_per_second: 10 }], sync_mode: "redis" },
    );
    expect(issues.map((issue) => issue.path)).toContain("redis_url");
  });

  it.each([[["*"]], [["https://app.example.com", "*"]]])(
    "warns about credentials beside a wildcard origin without refusing them (%j)",
    (allowed_origins) => {
      const config = { allowed_origins, allow_credentials: true };
      expect(issuesFor(cors, config)).toEqual([]);
      expect(guidedConfigWarnings(cors, config)).toEqual([
        { path: "allow_credentials", message: expect.stringContaining("wildcard origin") },
      ]);
    },
  );

  it("gives no warning when the gateway applies the policy as written", () => {
    expect(
      guidedConfigWarnings(cors, {
        allowed_origins: ["https://app.example.com"],
        allow_credentials: true,
      }),
    ).toEqual([]);
    expect(
      guidedConfigWarnings(cors, { allowed_origins: ["*"], allow_credentials: false }),
    ).toEqual([]);
    expect(guidedConfigWarnings(keyAuth, {})).toEqual([]);
  });

  it("accepts a valid configuration", () => {
    expect(
      issuesFor(cors, {
        allowed_origins: ["https://app.example.com"],
        allowed_methods: ["GET", "POST"],
        max_age: 300,
      }),
    ).toEqual([]);
  });
});

describe("never stricter than the gateway", () => {
  const defaultRule = { limits: [{ scope: "default", requests_per_second: 5 }] };

  function issuesSeeded(config: JsonObject) {
    const values = readGuidedConfig(rateLimiting, config);
    const written = writeGuidedConfig(rateLimiting, config, values, values);
    return validateGuidedConfig(rateLimiting, values, written, values);
  }

  it("does not refuse a stored secret it deliberately left blank", () => {
    // Read as present-but-blank so it is never displayed; kept on write.
    // Treating that as "set but empty" made the config unsavable.
    expect(
      issuesSeeded({
        ...defaultRule,
        sync_mode: "redis",
        redis_url: "redis://redis.internal:6379/0",
        redis_password: "stored",
      }),
    ).toEqual([]);
  });

  it("still refuses a secret the operator newly set to an empty value", () => {
    const config: JsonObject = { ...defaultRule };
    const seeded = readGuidedConfig(rateLimiting, config);
    const values = { ...seeded, redis_password: { present: true, text: "" } };
    const written = writeGuidedConfig(rateLimiting, config, values, seeded);
    const issues = validateGuidedConfig(rateLimiting, values, written, seeded);
    expect(issues.map((issue) => issue.path)).toContain("redis_password");
  });

  it("accepts a Redis URL with a bare trailing slash", () => {
    expect(
      issuesSeeded({ ...defaultRule, sync_mode: "redis", redis_url: "redis://redis.internal:6379/" }),
    ).toEqual([]);
  });

  it("hands a non-canonical enum spelling to the JSON editor instead of refusing it", () => {
    for (const limit_by of ["Consumer", "IP", "spiffe"]) {
      expect(
        unmodelledEnumSpelling(rateLimiting, { ...defaultRule, limit_by }),
        limit_by,
      ).toContain(JSON.stringify(limit_by));
    }
    expect(unmodelledEnumSpelling(rateLimiting, { ...defaultRule, limit_by: "consumer" })).toBeNull();
    expect(unmodelledEnumSpelling(rateLimiting, { ...defaultRule, limit_by: null })).toBeNull();
    expect(unmodelledEnumSpelling(rateLimiting, { ...defaultRule, sync_mode: "Redis" })).toContain(
      "sync_mode",
    );
  });
});

describe("integer drafts", () => {
  it("never writes an empty integer field as 0", () => {
    const config: JsonObject = { max_age: 600 };
    const values = readGuidedConfig(cors, config);
    const edited = writeGuidedConfig(
      cors,
      config,
      { ...values, max_age: { present: true, text: "" } },
      values,
    );
    expect(edited.max_age).not.toBe(0);
    expect(edited.max_age).toBe("");
  });

  it("writes a typed integer as a number", () => {
    const config: JsonObject = { max_age: 600 };
    const values = readGuidedConfig(cors, config);
    const edited = writeGuidedConfig(
      cors,
      config,
      { ...values, max_age: { present: true, text: " 120 " } },
      values,
    );
    expect(edited.max_age).toBe(120);
  });
});
