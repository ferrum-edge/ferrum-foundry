/* ------------------------------------------------------------------ */
/*  Guided plugin configuration in the form (issue #383)               */
/* ------------------------------------------------------------------ */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginConfigForm } from "./PluginConfigForm";
import type { PluginConfig, PluginConfigCreate } from "@/api/types";
import { formatPluginName } from "@/lib/pluginConfigDefaults";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const onSubmit = vi.fn<(data: PluginConfigCreate, proxyGroupIds?: string[]) => Promise<void>>(
  async () => {},
);

beforeEach(() => {
  onSubmit.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

function existing(pluginName: string, config: Record<string, unknown>): PluginConfig {
  return {
    id: `${pluginName}-1`,
    plugin_name: pluginName,
    scope: "global",
    config,
    enabled: true,
    created_at: "2026-09-08T00:00:00Z",
    updated_at: "2026-09-08T00:00:00Z",
  };
}

async function renderForm(pluginName: string, config: Record<string, unknown>) {
  await act(async () => {
    root.render(
      <PluginConfigForm
        initialData={existing(pluginName, config)}
        availablePlugins={[pluginName]}
        isLoading={false}
        onSubmit={onSubmit}
      />,
    );
  });
}

function labelledControl(label: string): HTMLElement {
  const field = [...host.querySelectorAll("label")].find(
    (element) => element.textContent?.replace("*", "").trim() === label,
  );
  expect(field, `label ${label}`).toBeTruthy();
  const id = field!.getAttribute("for");
  const control = id ? host.querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null;
  expect(control, `control for ${label}`).toBeTruthy();
  return control!;
}

async function type(label: string, value: string) {
  const control = labelledControl(label) as HTMLInputElement | HTMLTextAreaElement;
  const prototype =
    control instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(control, value);
    control.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function clickButton(label: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (entry) => entry.textContent?.trim() === label,
  );
  expect(button, `button ${label}`).toBeTruthy();
  await act(async () => button!.click());
}

async function submit() {
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
}

function configJsonField(): HTMLTextAreaElement {
  return host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Plugin config JSON"]',
  )!;
}

describe("guided configuration", () => {
  it("labels the fields so no field name has to be copied from source", async () => {
    await renderForm("key_auth", { key_location: "header:X-API-Key" });

    expect(host.textContent).toContain("Key location");
    expect(host.textContent).toContain("Hide credentials from the backend");
    // Descriptions are transcribed from the schema, not invented.
    expect(host.textContent).toContain("header:<name> or query:<name>");
    // The raw editor is not the default surface any more.
    expect(configJsonField()).toBeNull();
  });

  it("saves an edit made through the labelled control", async () => {
    await renderForm("key_auth", { key_location: "header:X-API-Key" });
    await type("Key location", "query:api_key");
    await submit();

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ config: { key_location: "query:api_key" } }),
      undefined,
    );
  });

  it("preserves an explicit null boolean when another field is edited", async () => {
    await renderForm("key_auth", {
      key_location: "header:X-API-Key",
      hide_credentials: null,
    });
    await type("Key location", "query:api_key");
    await submit();

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        config: { key_location: "query:api_key", hide_credentials: null },
      }),
      undefined,
    );
  });

  it.each([
    ["Redis key prefix", { redis_key_prefix: "null" }],
    ["Redis username", { redis_username: "null" }],
  ])("preserves a literal `null` in %s when another field is edited", async (label, fields) => {
    await renderForm("rate_limiting", {
      limits: [{ scope: "default", requests_per_second: 100 }],
      ...fields,
    });
    await type("Requests per second", "200");
    await submit();

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ ...fields }),
      }),
      undefined,
    );
  });

  it("keeps a newly typed Redis password `null` as a string", async () => {
    await renderForm("rate_limiting", {
      limits: [{ scope: "default", requests_per_second: 100 }],
    });

    const passwordLabel = [...host.querySelectorAll("label")].find(
      (element) => element.textContent?.trim() === "Redis password",
    );
    expect(passwordLabel).toBeTruthy();
    const setValueButton = passwordLabel?.parentElement?.querySelector("button");
    expect(setValueButton?.textContent?.trim()).toBe("Set a value");
    await act(async () => setValueButton?.click());

    await type("Redis password", "null");
    await submit();

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ config: expect.objectContaining({ redis_password: "null" }) }),
      undefined,
    );
  });

  it("preserves an explicit null text field when another field is edited", async () => {
    await renderForm("rate_limiting", {
      limits: [{ scope: "default", requests_per_second: 100 }],
      redis_key_prefix: null,
    });
    await type("Requests per second", "200");
    await submit();

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ config: expect.objectContaining({ redis_key_prefix: null }) }),
      undefined,
    );
  });

  it("shows an accessible inline error and refuses to submit an out-of-range value", async () => {
    await renderForm("rate_limiting", {
      limits: [{ scope: "default", requests_per_second: 400 }],
    });
    await type("Requests per second", "2000000");

    const control = labelledControl("Requests per second");
    expect(control.getAttribute("aria-invalid")).toBe("true");
    const described = control.getAttribute("aria-describedby")!;
    const message = host.querySelector(`#${CSS.escape(described.split(" ")[0]!)}`);
    expect(message?.getAttribute("role")).toBe("alert");
    expect(message?.textContent).toContain("at most 1000000");

    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("refuses an empty required list", async () => {
    await renderForm("cors", { allowed_origins: ["https://app.example.com"] });
    await type("Allowed origins", "");
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("at least 1 entry");
  });

  it("states a deployment prerequisite without claiming it is satisfied", async () => {
    await renderForm("key_auth", { key_location: "header:X-API-Key" });
    expect(host.textContent).toContain("Deployment prerequisite (Foundry cannot confirm it)");
    expect(host.textContent).toContain("Consumers must hold a keyauth credential");
  });

  it("says what omitting a field means instead of materialising a default", async () => {
    await renderForm("key_auth", { key_location: "header:X-API-Key" });
    expect(host.textContent).toContain("Not set");
    expect(host.textContent).toContain("the gateway uses");

    // And omission survives the save.
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ config: { key_location: "header:X-API-Key" } }),
      undefined,
    );
  });

  it("preserves a field the guided view does not model", async () => {
    await renderForm("key_auth", {
      key_location: "header:X-API-Key",
      a_field_from_a_newer_gateway: { nested: true },
    });
    await type("Key location", "header:X-Tenant-Key");
    await submit();

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        config: {
          key_location: "header:X-Tenant-Key",
          a_field_from_a_newer_gateway: { nested: true },
        },
      }),
      undefined,
    );
  });

  it("falls back to raw JSON with a reason it can be acted on", async () => {
    await renderForm("cors", {
      allowed_origins: [{ prefix: "https://app." }],
      allow_credentials: false,
    });

    expect(host.textContent).toContain("Guided fields are unavailable");
    expect(host.textContent).toContain("StringMatch");
    expect(host.textContent).toContain("Nothing has been changed");
    // The whole configuration is still editable, and still intact.
    const raw = configJsonField();
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw.value)).toEqual({
      allowed_origins: [{ prefix: "https://app." }],
      allow_credentials: false,
    });
  });

  it("round-trips JSON to guided to JSON without changing the configuration", async () => {
    const config = {
      limit_by: "consumer",
      expose_headers: true,
      limits: [{ scope: "default", requests_per_second: 400, requests_per_minute: 20000 }],
      sync_mode: "local",
      an_unmodelled_key: [1, 2],
    };
    await renderForm("rate_limiting", config);

    await clickButton("Edit as JSON");
    expect(JSON.parse(configJsonField().value)).toEqual(config);

    await clickButton("Guided fields");
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ config }),
      undefined,
    );
  });

  it("leaves a plugin without a guided schema on the raw editor", async () => {
    await renderForm("request_size_limiting", { max_bytes: 4096 });
    expect(configJsonField()).not.toBeNull();
    expect(host.textContent).not.toContain("Guided fields are unavailable");
  });

  it("saves a rate limit with a stored Redis password, keeping the password", async () => {
    await renderForm("rate_limiting", {
      limits: [{ scope: "default", requests_per_second: 400 }],
      sync_mode: "redis",
      redis_url: "redis://redis.internal:6379/0",
      redis_password: "stored-password",
    });
    // Never displayed.
    expect(host.innerHTML).not.toContain("stored-password");

    await type("Requests per second", "500");
    await submit();

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          limits: [{ scope: "default", requests_per_second: 500 }],
          redis_password: "stored-password",
        }),
      }),
      undefined,
    );
  });

  it("edits a gateway-accepted enum spelling as JSON rather than refusing it", async () => {
    await renderForm("rate_limiting", {
      limit_by: "Consumer",
      limits: [{ scope: "default", requests_per_second: 400 }],
    });
    expect(host.textContent).toContain("Guided fields are unavailable");
    expect(JSON.parse(configJsonField().value).limit_by).toBe("Consumer");
    await submit();
    expect(onSubmit).toHaveBeenCalled();
  });

  it("seeds the chosen plugin's default config into the guided fields in create mode", async () => {
    await act(async () => {
      root.render(
        <PluginConfigForm
          availablePlugins={["prometheus_metrics", "key_auth"]}
          isLoading={false}
          onSubmit={onSubmit}
        />,
      );
    });

    const choose = async (pluginName: string) => {
      const trigger = [...host.querySelectorAll<HTMLElement>('[role="combobox"]')].find(
        (entry) =>
          document.getElementById(entry.getAttribute("aria-labelledby") ?? "")?.textContent
            ?.replace("*", "")
            .trim() === "Plugin Name",
      )!;
      await act(async () => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (entry) => entry.textContent === formatPluginName(pluginName),
      )!;
      await act(async () => {
        option.focus();
        option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    };

    await choose("prometheus_metrics");
    await choose("key_auth");
    expect((labelledControl("Key location") as HTMLInputElement).value).toBe("header:X-API-Key");

    await submit();
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]![0].config).toMatchObject({ key_location: "header:X-API-Key" });
  });

  it("remounts guided fields and clears stale values and validation errors on Reset Defaults (#782)", async () => {
    await act(async () => {
      root.render(
        <PluginConfigForm
          defaults={{ pluginName: "rate_limiting" }}
          availablePlugins={["rate_limiting"]}
          isLoading={false}
          onSubmit={onSubmit}
        />,
      );
    });

    const rpsInput = () => labelledControl("Requests per second") as HTMLInputElement;
    const defaultRps = rpsInput().value;

    // Trigger a guided validation error on Requests per second.
    await type("Requests per second", "2000000");
    expect(rpsInput().getAttribute("aria-invalid")).toBe("true");
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();

    // Reset Defaults must remount the guided editor, restoring default value and clearing the error.
    await clickButton("Reset Defaults");
    expect(rpsInput().value).toBe(defaultRps);
    expect(rpsInput().getAttribute("aria-invalid")).toBeNull();
    expect(host.textContent).not.toContain("at most 1000000");
    expect(host.textContent).not.toContain("Reset Defaults");

    // Submitting now succeeds with the default config.
    await submit();
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]![0].config).toMatchObject({
      limits: [expect.objectContaining({ requests_per_second: Number(defaultRps) })],
    });

    // Editing another field after reset must not resurrect pre-reset values.
    onSubmit.mockClear();
    await type("Requests per second", "999");
    await clickButton("Reset Defaults");
    expect(rpsInput().value).toBe(defaultRps);
    await type("Requests per minute", "1234");
    await submit();
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]![0].config).toMatchObject({
      limits: [
        expect.objectContaining({
          requests_per_second: Number(defaultRps),
          requests_per_minute: 1234,
        }),
      ],
    });
  });

  it("shows secret help text matching stored, masked, and newly added states (#787)", async () => {
    const baseRateLimit = {
      limits: [{ scope: "default", requests_per_second: 100 }],
      sync_mode: "redis",
      redis_url: "redis://redis.internal:6379/0",
    };

    // 1. Admin editing an existing unmasked stored secret: "Leave blank to keep" applies.
    await act(async () => {
      root.render(
        <PluginConfigForm
          initialData={existing("rate_limiting", { ...baseRateLimit, redis_password: "stored-password" })}
          availablePlugins={["rate_limiting"]}
          isLoading={false}
          onSubmit={onSubmit}
          role="admin"
        />,
      );
    });
    expect(host.textContent).toContain("Leave blank to keep the existing value");

    // 2. Admin editing a literal "[REDACTED]" secret (unmasked for admin): "Leave blank to keep" applies.
    await act(async () => {
      root.render(
        <PluginConfigForm
          initialData={{
            ...existing("rate_limiting", { ...baseRateLimit, redis_password: "[REDACTED]" }),
            id: "rate_limiting-admin-literal",
          }}
          availablePlugins={["rate_limiting"]}
          isLoading={false}
          onSubmit={onSubmit}
          role="admin"
        />,
      );
    });
    expect(host.textContent).toContain("Leave blank to keep the existing value");

    // 3. Operator editing a masked "[REDACTED]" secret: must not say "Leave blank to keep".
    await act(async () => {
      root.render(
        <PluginConfigForm
          initialData={{
            ...existing("rate_limiting", { ...baseRateLimit, redis_password: "[REDACTED]" }),
            id: "rate_limiting-operator-masked",
          }}
          availablePlugins={["rate_limiting"]}
          isLoading={false}
          onSubmit={onSubmit}
          role="operator"
        />,
      );
    });
    expect(host.textContent).not.toContain("Leave blank to keep the existing value");
    expect(host.textContent).toContain(
      "Hidden from your role. Enter a new value to replace it, or omit this field to clear the stored secret.",
    );

    // 4. Creating a new plugin and enabling Redis password: must not say "Leave blank to keep".
    await act(async () => {
      root.render(
        <PluginConfigForm
          defaults={{ pluginName: "rate_limiting" }}
          availablePlugins={["rate_limiting"]}
          isLoading={false}
          onSubmit={onSubmit}
          role="admin"
        />,
      );
    });
    const passwordLabel = [...host.querySelectorAll("label")].find(
      (element) => element.textContent?.trim() === "Redis password",
    );
    const setValueButton = passwordLabel?.parentElement?.querySelector("button");
    expect(setValueButton?.textContent?.trim()).toBe("Set a value");
    await act(async () => setValueButton?.click());
    expect(host.textContent).not.toContain("Leave blank to keep the existing value");
    expect(host.textContent).toContain(
      "Never displayed after saving. Enter a value, or omit this field to leave it unset.",
    );
  });

  // #803: opting an omitted enum in must keep the guided control and offer a
  // value Edge accepts, never an empty string that drops into raw JSON.
  it.each([
    ["Limit by", "limit_by", "ip"],
    ["Sync mode", "sync_mode", "local"],
    ["When Redis is unreachable", "redis_failure_policy", "local_fallback"],
  ])(
    "sets an omitted %s enum to its documented default, staying guided (#803)",
    async (label, key, expected) => {
      const config = { limits: [{ scope: "default", requests_per_second: 8 }] };
      await renderForm("rate_limiting", config);
      const fieldLabel = [...host.querySelectorAll("label")].find(
        (element) => element.textContent?.trim() === label,
      );
      const setValueButton = fieldLabel?.parentElement?.querySelector("button");
      expect(setValueButton?.textContent?.trim()).toBe("Set a value");
      await act(async () => setValueButton?.click());

      expect(host.textContent).not.toContain("Guided fields are unavailable");
      expect(configJsonField()).toBeNull();
      // The enum trigger is named by its visible label, not its selected value.
      const trigger = host.querySelector<HTMLElement>(
        `[role="combobox"][aria-labelledby="${fieldLabel!.id}"]`,
      );
      expect(fieldLabel!.id).not.toBe("");
      expect(trigger).not.toBeNull();

      await submit();
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ config: { ...config, [key]: expected } }),
        undefined,
      );

      // Omitting it again removes the key.
      onSubmit.mockClear();
      await act(async () => setValueButton?.click());
      await submit();
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ config }),
        undefined,
      );
    },
  );

  it("warns at the CORS credentials checkbox about a wildcard origin and still saves", async () => {
    const config = { allowed_origins: ["*"], allow_credentials: true };
    await renderForm("cors", config);
    const checkbox = labelledControl("Allow credentials") as HTMLInputElement;
    const warning = [...host.querySelectorAll<HTMLElement>('[role="status"]')].find((element) =>
      element.textContent?.includes("wildcard origin"),
    );
    expect(warning).toBeTruthy();
    expect(checkbox.getAttribute("aria-describedby")?.split(" ")).toContain(warning!.id);
    // Not an error: the gateway accepts this policy.
    expect(checkbox.hasAttribute("aria-invalid")).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();

    await submit();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ config }), undefined);
  });
});

describe("one parse per draft (#872)", () => {
  afterEach(() => vi.restoreAllMocks());

  // Keys in an order no serializer would choose, and one the view does not model.
  const config = {
    sync_mode: "local",
    an_unmodelled_key: { z: 1, a: [2, null] },
    limits: [{ scope: "default", requests_per_second: 400 }],
    expose_headers: true,
  };

  async function fillTextarea(label: string, value: string) {
    const field = host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return field;
  }

  function checkboxByLabel(label: string): HTMLInputElement {
    return [...host.querySelectorAll("label")]
      .find((entry) => entry.textContent?.trim() === label)!
      .querySelector<HTMLInputElement>("input")!;
  }

  it("parses a raw draft once and nothing more on unrelated changes or save", async () => {
    await renderForm("mcp_gateway", { mode: "aggregate_router" });
    const parse = vi.spyOn(JSON, "parse");
    // Indented as no serializer here does, so a clone's round trip never matches it.
    const text = JSON.stringify({ mode: "aggregate_router", servers: { a: { url: "https://a.test" } } }, null, 4);
    await fillTextarea("Plugin config JSON", text);
    expect(parse.mock.calls.filter(([source]) => source === text)).toHaveLength(1);
    parse.mockClear();
    await act(async () => checkboxByLabel("Enabled").click());
    await submit();
    expect(parse.mock.calls.filter(([source]) => source === text)).toHaveLength(0);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, config: JSON.parse(text) }),
      undefined,
    );
  });

  it("serializes a guided edit once, and only that edit", async () => {
    await renderForm("rate_limiting", config);
    const stringify = vi.spyOn(JSON, "stringify");
    const configWrites = () => stringify.mock.calls.filter(
      // Draft text is the indented form; a compact round trip is only a clone.
      ([value, , indent]) =>
        indent === 2 && typeof value === "object" && value !== null && "an_unmodelled_key" in value,
    );
    await act(async () => checkboxByLabel("Enabled").click());
    expect(configWrites()).toHaveLength(0);
    await type("Requests per second", "500");
    expect(configWrites()).toHaveLength(1);
  });

  it("keeps text that does not parse exactly as typed, with its error", async () => {
    await renderForm("key_auth", { key_location: "header:X-API-Key" });
    await clickButton("Edit as JSON");
    const broken = '{ "key_location":  "header:X-API-Key", ';
    const field = await fillTextarea("Plugin config JSON", broken);
    await submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(field.value).toBe(broken);
    expect(configJsonField().getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelector("#plugin-config-error")?.textContent).toBe("Invalid JSON");
  });

  it.each([
    ["null", null],
    ["[1]", [1]],
  ])("submits a valid non-object draft %s as written", async (text, expected) => {
    await renderForm("request_size_limiting", { max_bytes: 4096 });
    await fillTextarea("Plugin config JSON", text);
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ config: expected }), undefined);
  });

  it("keeps the text, its unknown keys and their order across editor switches and a guided edit", async () => {
    await renderForm("rate_limiting", config);
    await clickButton("Edit as JSON");
    const compact = JSON.stringify(config);
    await fillTextarea("Plugin config JSON", compact);
    await clickButton("Guided fields");
    await clickButton("Edit as JSON");
    expect(configJsonField().value).toBe(compact);

    await clickButton("Guided fields");
    await type("Requests per second", "500");
    await clickButton("Edit as JSON");
    expect(configJsonField().value).toBe(
      JSON.stringify({ ...config, limits: [{ scope: "default", requests_per_second: 500 }] }, null, 2),
    );
  });
});
