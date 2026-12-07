/* ------------------------------------------------------------------ */
/*  StaleWriteDialog conflict redaction (issue #784)                   */
/* ------------------------------------------------------------------ */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaleResourceDetail } from "@/api/conditionalWrite";
import { StaleWriteDialog } from "./StaleWriteDialog";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function renderDialog(conflict: StaleResourceDetail) {
  await act(async () => {
    root.render(
      <StaleWriteDialog
        conflict={conflict}
        onKeepEditing={vi.fn()}
        onDiscardAndReload={vi.fn()}
      />,
    );
  });
}

function dialogText(): string {
  return document.body.textContent ?? "";
}

describe("StaleWriteDialog conflict diff redaction (#784)", () => {
  it("applies Edge plugin sensitivity rules across all three columns for Kafka producer_config", async () => {
    await renderDialog({
      resource: "plugin configuration",
      operation: "save",
      id: "kafka-1",
      namespace: "tenant-a",
      original: {
        plugin_name: "kafka_logging",
        config: {
          topic: "events",
          producer_config: {
            acks: "1",
            "sasl.username": "orig-kafka-user",
            "sasl.password": "orig-kafka-pass",
            "ssl.key.pem": "orig-key-material",
          },
        },
      },
      current: {
        plugin_name: "kafka_logging",
        config: {
          topic: "events",
          producer_config: {
            acks: "all",
            "sasl.username": "curr-kafka-user",
            "sasl.password": "curr-kafka-pass",
            "ssl.key.pem": "curr-key-material",
          },
        },
      },
      proposed: {
        plugin_name: "kafka_logging",
        config: {
          topic: "events",
          producer_config: {
            acks: "all",
            "linger.ms": "20",
            "sasl.username": "prop-kafka-user",
            "sasl.password": "prop-kafka-pass",
            "ssl.key.pem": "prop-key-material",
          },
        },
      },
    });

    const text = dialogText();
    for (const secret of [
      "orig-kafka-user",
      "orig-kafka-pass",
      "orig-key-material",
      "curr-kafka-user",
      "curr-kafka-pass",
      "curr-key-material",
      "prop-kafka-user",
      "prop-kafka-pass",
      "prop-key-material",
    ]) {
      expect(text).not.toContain(secret);
    }
    // Safe librdkafka properties remain readable so the conflict is actionable.
    expect(text).toContain('"acks":"all"');
    expect(text).toContain('"linger.ms":"20"');
    expect(text).toContain('"sasl.username":"[redacted]"');
  });

  it("redacts webhook URLs, custom auth headers, and body templates in proxy_alerts across all columns", async () => {
    await renderDialog({
      resource: "plugin configuration",
      operation: "save",
      id: "alerts-1",
      namespace: "tenant-a",
      original: {
        plugin_name: "proxy_alerts",
        config: {
          channels: [
            {
              name: "ops",
              webhook_url: "https://hooks.slack.com/services/T1/B1/ORIG_HOOK",
              headers: { "X-Custom-Auth": "orig-header-secret" },
              body_template: "orig-template-secret",
            },
          ],
        },
      },
      current: {
        plugin_name: "proxy_alerts",
        config: {
          channels: [
            {
              name: "ops-2",
              webhook_url: "https://hooks.slack.com/services/T1/B1/CURR_HOOK",
              headers: { "X-Custom-Auth": "curr-header-secret" },
              body_template: "curr-template-secret",
            },
          ],
        },
      },
      proposed: {
        plugin_name: "proxy_alerts",
        config: {
          channels: [
            {
              name: "ops-draft",
              webhook_url: "https://hooks.slack.com/services/T1/B1/PROP_HOOK",
              headers: { "X-Custom-Auth": "prop-header-secret" },
              body_template: "prop-template-secret",
            },
          ],
        },
      },
    });

    const text = dialogText();
    for (const secret of [
      "ORIG_HOOK",
      "CURR_HOOK",
      "PROP_HOOK",
      "orig-header-secret",
      "curr-header-secret",
      "prop-header-secret",
      "orig-template-secret",
      "curr-template-secret",
      "prop-template-secret",
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('"name":"ops-2"');
    expect(text).toContain('"name":"ops-draft"');
    expect(text).toContain('"X-Custom-Auth":"[redacted]"');
  });

  it("redacts URL userinfo, endpoint tokens, service_account_json, and unknown plugins", async () => {
    await renderDialog({
      resource: "plugin configuration",
      operation: "save",
      id: "otel-1",
      namespace: "tenant-a",
      original: {
        plugin_name: "otel_tracing",
        config: {
          endpoint: "https://user:origpass@collector.internal:4318/v1/orig-token?key=origq",
          headers: { "X-Ingest-Key": "orig-ingest" },
          service_account_json: '{"private_key":"orig-sa"}',
        },
      },
      current: {
        plugin_name: "otel_tracing",
        config: {
          endpoint: "https://user:currpass@collector2.internal:4318/v1/curr-token?key=currq",
          headers: { "X-Ingest-Key": "curr-ingest" },
          service_account_json: '{"private_key":"curr-sa"}',
        },
      },
      proposed: {
        plugin_name: "otel_tracing",
        config: {
          endpoint: "https://user:proppass@collector3.internal:4318/v1/prop-token?key=propq",
          headers: { "X-Ingest-Key": "prop-ingest" },
          service_account_json: '{"private_key":"prop-sa"}',
        },
      },
    });

    const text = dialogText();
    for (const secret of [
      "origpass",
      "currpass",
      "proppass",
      "orig-token",
      "curr-token",
      "prop-token",
      "origq",
      "currq",
      "propq",
      "orig-ingest",
      "curr-ingest",
      "prop-ingest",
      "orig-sa",
      "curr-sa",
      "prop-sa",
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("collector2.internal:4318");
    expect(text).toContain("collector3.internal:4318");
  });

  it("fails closed on unknown plugins and hides non-_path inline PEM private keys", async () => {
    const pem = [
      "-----BEGIN PRIVATE KEY-----",
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7syntheticAAAA",
      "-----END PRIVATE KEY-----",
    ].join("\n");

    await renderDialog({
      resource: "plugin configuration",
      operation: "save",
      id: "custom-1",
      namespace: "tenant-a",
      original: {
        plugin_name: "custom_unregistered_plugin",
        config: { custom_setting: "orig-custom-secret", note: pem },
      },
      current: {
        plugin_name: "custom_unregistered_plugin",
        config: { custom_setting: "curr-custom-secret", note: pem },
      },
      proposed: {
        plugin_name: "custom_unregistered_plugin",
        config: { custom_setting: "prop-custom-secret", note: pem },
      },
    });

    const text = dialogText();
    for (const secret of [
      "orig-custom-secret",
      "curr-custom-secret",
      "prop-custom-secret",
      "MIIEvQIB",
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('"custom_setting":"[redacted]"');
  });
});
