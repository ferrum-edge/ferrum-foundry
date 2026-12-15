/* ------------------------------------------------------------------ */
/*  Edge main's TLS-source and path classes in failed-write redaction */
/* ------------------------------------------------------------------ */

/**
 * Ferrum Edge (ferrum-edge#7054) includes
 * `FieldSensitivity::CertificateSource`, `PrivateKeySource` and
 * `EndpointPath`. This file verifies that a failed write keeps back exactly
 * what a non-admin read withholds for each of those sensitivity classes.
 *
 * It also carries Edge main's `proxy_alerts` entry (ferrum-edge#7613, after
 * v1.1.0), which classifies the native PagerDuty and Opsgenie channels.
 * `PLUGIN_SENSITIVITY` transcribes the pinned Edge source, so it takes that
 * entry when the pin moves to a release that has it.
 */

import { describe, expect, it, vi } from "vitest";
import type { SensitivityRule } from "./pluginSensitivity";
import { pluginConfigPlaceholderSites } from "./maskedSecretSites";
import { pluginConfigSecrets, type Secrets } from "./secretRedaction";

vi.mock("./pluginSensitivity", async (importOriginal) => {
  const original = await importOriginal<typeof import("./pluginSensitivity")>();
  const rule = (sensitivity: SensitivityRule["sensitivity"], ...path: string[]) => ({
    path,
    sensitivity,
  });
  // Edge main's rules, as `plugin_config_projection.rs` declares them.
  const edgeMain = new Map<string, readonly SensitivityRule[]>([
    ["mtls_auth", [rule("certificate", "allowed_issuers", "*", "ca_certificate_pem")]],
    ["soap_ws_security", [
      rule("certificate", "x509_signature", "trusted_certs", "*"),
      rule("certificate", "saml", "trusted_signing_certs", "*"),
    ]],
    ["udp_logging", [
      rule("private-key", "dtls_key_path"),
      rule("certificate", "dtls_cert_path"),
      rule("certificate", "dtls_ca_cert_path"),
    ]],
    ["request_mirror", [rule("endpoint-path", "mirror_path")]],
    ["proxy_alerts", [
      rule("endpoint", "channels", "*", "webhook_url"),
      rule("endpoint", "channels", "*", "url"),
      rule("endpoint", "channels", "*", "api_url"),
      rule("secret", "channels", "*", "routing_key"),
      rule("secret", "channels", "*", "api_key"),
      rule("secret", "channels", "*", "headers", "*"),
      rule("secret", "channels", "*", "body_template"),
    ]],
  ]);
  return {
    ...original,
    PLUGIN_SENSITIVITY: new Map([...original.PLUGIN_SENSITIVITY, ...edgeMain]),
  };
});

const KEY = [
  "-----BEGIN EC PRIVATE KEY-----",
  "c3ludGhldGljLXByaXZhdGUta2V5LW1hdGVyaWFsLWZvci10ZXN0cy1vbmx5BBBB",
  "-----END EC PRIVATE KEY-----",
].join("\n");
const CERT = "-----BEGIN CERTIFICATE-----\nMIIBsyntheticcertificate\n-----END CERTIFICATE-----";
const BUNDLE = `${CERT}\n${KEY}`;

function classifiedValues(secrets: Secrets): string[] {
  expect(secrets.tokens).toEqual([]);
  return [...secrets.values].sort();
}

// Foundry's own floor is wider than Edge's for some of these fields: it takes
// any `*_pem` or `*signature*` field whole, inline PEM in any `*_path` field,
// and the path of any absolute URL. The cases below use values only the new
// classes decide.
describe("certificate sources (CertificateSource)", () => {
  it("keep certificate-only PEM and references readable, and take a certificate-plus-key bundle", () => {
    expect(classifiedValues(pluginConfigSecrets("soap_ws_security", {
      saml: { trusted_signing_certs: ["/etc/ferrum/idp.pem", CERT, BUNDLE] },
    }))).toEqual([BUNDLE]);
  });

  it("fail closed on a value that is not a string", () => {
    expect(classifiedValues(pluginConfigSecrets("soap_ws_security", {
      saml: { trusted_signing_certs: [{ pem: "nested-material-1" }] },
    }))).toEqual(["nested-material-1"]);
  });
});

describe("private-key sources (PrivateKeySource)", () => {
  it("keep a reference readable and take key material or a control character", () => {
    expect(classifiedValues(pluginConfigSecrets("udp_logging", {
      dtls_key_path: "/etc/ferrum/dtls.key",
      dtls_cert_path: "/etc/ferrum/dtls.crt",
      dtls_ca_cert_path: "system://",
    }))).toEqual([]);
    expect(classifiedValues(pluginConfigSecrets("udp_logging", { dtls_key_path: KEY })))
      .toEqual([KEY]);
    // A control character is never part of a path or reference.
    const control = "/etc/ferrum/dtls\u0007.key";
    expect(classifiedValues(pluginConfigSecrets("udp_logging", { dtls_key_path: control })))
      .toEqual([control]);
    expect(classifiedValues(pluginConfigSecrets("udp_logging", { dtls_cert_path: control })))
      .toEqual([]);
  });
});

describe("destination paths (EndpointPath)", () => {
  it("keep an empty or root path readable and take any other path", () => {
    expect(classifiedValues(pluginConfigSecrets("request_mirror", { mirror_path: "/" }))).toEqual([]);
    expect(classifiedValues(pluginConfigSecrets("request_mirror", { mirror_path: "" }))).toEqual([]);
    expect(classifiedValues(pluginConfigSecrets("request_mirror", {
      mirror_host: "shadow.internal",
      mirror_path: "/ingest/tok-123",
    }))).toEqual(["/ingest/tok-123"]);
  });
});

describe("the TLS-material layer", () => {
  it("takes a PEM private-key block in any field of a known plugin", () => {
    expect(classifiedValues(pluginConfigSecrets("stdout_logging", { note: BUNDLE, level: "info" })))
      .toEqual([BUNDLE]);
    expect(classifiedValues(pluginConfigSecrets("stdout_logging", { note: CERT }))).toEqual([]);
  });
});

describe("native PagerDuty and Opsgenie alert channels (ferrum-edge#7613)", () => {
  it("take the routing key, the API key, and an api_url's credential-bearing parts", () => {
    expect(classifiedValues(pluginConfigSecrets("proxy_alerts", {
      channels: [
        {
          type: "pagerduty",
          routing_key: "pd-routing-1",
          api_url: "https://events.pd.internal/v2/enqueue?tenant=pdq-1",
        },
        { type: "opsgenie", api_key: "og-key-1", api_url: "https://api.og.internal" },
      ],
    }))).toEqual([
      "/v2/enqueue?tenant=pdq-1",
      "https://events.pd.internal/v2/enqueue?tenant=pdq-1",
      "og-key-1",
      "pd-routing-1",
    ]);
  });

  it("fail closed on an api_url that is not a URL, as Edge withholds it whole", () => {
    expect(classifiedValues(pluginConfigSecrets("proxy_alerts", {
      channels: { pager: { type: "pagerduty", api_url: "events.pd.internal/t0ken" } },
    }))).toEqual(["events.pd.internal/t0ken"]);
  });

  it("block a placeholder sent back at any of the three fields, a URL-shaped one included", () => {
    expect(pluginConfigPlaceholderSites("proxy_alerts", {
      channels: [
        { type: "pagerduty", routing_key: "[REDACTED]", api_url: "[REDACTED]" },
        { type: "opsgenie", api_key: "[REDACTED]" },
        {
          type: "pagerduty",
          api_url: "https://events.pd.internal/[REDACTED_PATH]?[REDACTED_QUERY]",
        },
      ],
    }, "operator")).toEqual({
      blocking: [
        "/config/channels/0/routing_key",
        "/config/channels/0/api_url",
        "/config/channels/1/api_key",
        "/config/channels/2/api_url",
      ],
      sources: [],
      reserved: [],
      other: [],
    });
  });
});
