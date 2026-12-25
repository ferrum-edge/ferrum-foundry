import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HashOnCookieConfig, ServiceDiscoveryConfig, Upstream, UpstreamCreate } from "@/api/types";
import { inputByLabel } from "@/test/fields";
import { click, createHarness, fill, selectOption } from "@/test/__tests__/harness";
import { UpstreamForm } from "./UpstreamForm";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
let ui: ReturnType<typeof createHarness>;
const submit = vi.fn<(data: UpstreamCreate) => Promise<void>>();
const initial: Upstream = {
  id: "orders", name: "Orders", algorithm: "round_robin",
  targets: [{ host: "backend", port: 8080, weight: 1, path: "/v1", tags: { version: "v1" } }],
  created_at: "2026-09-01T00:00:00Z", updated_at: "2026-09-01T00:00:00Z",
};

beforeEach(() => {
  ui = createHarness();
  submit.mockReset();
  submit.mockResolvedValue(undefined);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
});
afterEach(async () => {
  await ui.dispose();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

async function mount(data?: Upstream) {
  await ui.render(<UpstreamForm initialData={data} onSubmit={submit} isLoading={false} />);
}

async function save() {
  await act(async () => {
    ui.host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}

async function section(title: string) {
  const button = [...ui.host.querySelectorAll<HTMLButtonElement>("button")]
    .find((entry) => entry.textContent?.includes(title))!;
  await act(async () => button.click());
}

async function check(label: string) {
  const control = [...ui.host.querySelectorAll("label")]
    .find((entry) => entry.textContent?.trim() === label)!.querySelector<HTMLInputElement>("input")!;
  await act(async () => control.click());
}

describe("TargetForm inside the upstream payload editor", () => {
  it("keeps target add/edit/remove local until the upstream is explicitly submitted", async () => {
    await mount();
    await save();
    expect(ui.host.textContent).toContain("At least one target is required");
    await click("Add Target", ui.host);
    await fill(inputByLabel(ui.host, "Host"), " orders.internal ");
    await click("Add Target", ui.host);
    expect(submit).not.toHaveBeenCalled();
    expect(ui.host.textContent).toContain("orders.internal:80");
    await fill(inputByLabel(ui.host, "Name"), " Orders ");
    const actions = () => [...ui.host.querySelectorAll<HTMLButtonElement>("button")]
      .filter((entry) => entry.textContent?.trim() === "");
    await act(async () => actions()[0].click());
    await fill(inputByLabel(ui.host, "Port"), "8080");
    await click("Update Target", ui.host);
    expect(submit).not.toHaveBeenCalled();
    await save();
    const expected: UpstreamCreate = {
      name: "Orders", algorithm: "round_robin", backend_tls_verify_server_cert: true,
      targets: [{ host: "orders.internal", port: 8080, weight: 1, path: null, locality: null, tags: {} }],
    };
    expect(submit).toHaveBeenCalledExactlyOnceWith(expected);
    await act(async () => actions()[1].click());
    await save();
    expect(submit).toHaveBeenCalledOnce();
    expect(ui.host.textContent).toContain("At least one target is required");
  });

  it("preserves target tags while configuring cookie hashing and backend TLS", async () => {
    await mount(initial);
    await selectOption("Algorithm", "Consistent Hashing");
    await save();
    expect(ui.host.textContent).toContain("Hash key is required");
    expect(submit).not.toHaveBeenCalled();
    await fill(inputByLabel(ui.host, "Hash On"), "cookie:route");
    await section("Hash Cookie Config");
    for (const [label, value] of [["Path", "/orders"], ["TTL (seconds)", "120"], ["Domain", ".example.test"]]) {
      await fill(inputByLabel(ui.host, label), value);
    }
    await check("HTTP Only");
    await check("Secure");
    await check("Session Cookie");
    await selectOption("SameSite", "Strict");
    await section("Backend TLS");
    for (const [label, value] of [
      ["Client Cert Path (mTLS)", "managed://certificates/client"], ["Client Key Path (mTLS)", "managed://certificates/client"],
      ["Server CA Cert Path", "system://"], ["SNI Override", "orders.example.test"], ["SAN Allow List", " orders.example.test, , api.example.test "],
    ]) await fill(inputByLabel(ui.host, label), value);
    await check("Verify backend server certificate");
    await save();
    expect(submit.mock.calls[0][0]).toEqual({
      name: "Orders", algorithm: "consistent_hashing", targets: initial.targets,
      hash_on: "cookie:route", hash_on_cookie_config: {
        path: "/orders", ttl_seconds: 120, domain: ".example.test", http_only: false,
        secure: true, session_cookie: true, same_site: "Strict",
      },
      backend_tls_client_cert_path: "managed://certificates/client",
      backend_tls_client_key_path: "managed://certificates/client", backend_tls_verify_server_cert: false,
      backend_tls_server_ca_cert_path: "system://", backend_tls_sni: "orders.example.test",
      backend_tls_san_allow_list: ["orders.example.test", "api.example.test"],
    } satisfies UpstreamCreate);
  });

  it("submits active and passive target health policy by presence and omits disabled checks", async () => {
    await mount(initial);
    await section("Health Checks");
    await check("Enable active health checks");
    for (const [label, value] of [["Interval (seconds)", "15"], ["Timeout (ms)", "2000"],
      ["Healthy Threshold", "2"], ["Unhealthy Threshold", "4"], ["HTTP Path", "/ready"],
      ["Healthy Status Codes", "200, 204"]]) await fill(inputByLabel(ui.host, label), value);
    await check("Use HTTPS for health probes");
    await check("Enable passive health checks");
    for (const [label, value] of [["Unhealthy Status Codes", "500, 503"],
      ["Unhealthy Window (seconds)", "45"], ["Auto-recovery After (seconds)", "90"],
      ["Max Ejection Percent", "25"]]) await fill(inputByLabel(ui.host, label), value);
    const thresholds = [...ui.host.querySelectorAll("label")].filter((label) => label.textContent === "Unhealthy Threshold");
    await fill(thresholds[1].control as HTMLInputElement, "6");
    await save();
    expect(submit.mock.calls[0][0].health_checks).toEqual({
      active: { probe_type: "http", interval_seconds: 15, timeout_ms: 2000, healthy_threshold: 2,
        unhealthy_threshold: 4, http_path: "/ready", healthy_status_codes: [200, 204], use_tls: true },
      passive: { unhealthy_status_codes: [500, 503], unhealthy_threshold: 6,
        unhealthy_window_seconds: 45, healthy_after_seconds: 90, max_ejection_percent: 25 },
    });
    await selectOption("Probe Type", "UDP");
    await fill(inputByLabel(ui.host, "UDP Probe Payload"), "aabb");
    await save();
    expect(submit.mock.calls[1][0].health_checks?.active).toMatchObject({ probe_type: "udp", udp_probe_payload: "aabb" });
    await selectOption("Probe Type", "gRPC (grpc.health.v1)");
    await fill(inputByLabel(ui.host, "gRPC Service Name"), "orders.Health");
    await save();
    expect(submit.mock.calls[2][0].health_checks?.active).toMatchObject({ probe_type: "grpc", grpc_service_name: "orders.Health" });
    await check("Enable active health checks");
    await check("Enable passive health checks");
    await save();
    expect(submit.mock.calls[3][0]).not.toHaveProperty("health_checks");
  });

  it("edits subset labels and retains policy when updating a target-bearing upstream", async () => {
    await mount({ ...initial, subsets: [{ name: "old", labels: { version: "v1" }, traffic_policy: { hash_on: "ip" } }] });
    await section("Subsets");
    const group = ui.host.querySelector<HTMLElement>('[role="group"][aria-label="Subset old"]')!;
    await fill(inputByLabel(group, "Subset Name"), " canary ");
    await fill(group.querySelector<HTMLInputElement>('input[aria-label="Subset canary label 1 value"]')!, "v2");
    await click("Add label to subset canary", group);
    await fill(group.querySelector<HTMLInputElement>('input[aria-label="Subset canary label 2 key"]')!, "tier");
    await fill(group.querySelector<HTMLInputElement>('input[aria-label="Subset canary label 2 value"]')!, "canary");
    await fill(inputByLabel(ui.host, "Subset Hash Key"), " header:x-tenant ");
    await selectOption("Subset Algorithm", "Consistent Hashing");
    await click("Add Subset", ui.host);
    await save();
    expect(submit.mock.calls[0][0].subsets).toEqual([{
      name: "canary", labels: { version: "v2", tier: "canary" },
      traffic_policy: { load_balancer_algorithm: "consistent_hashing", hash_on: "header:x-tenant" },
    }]);
    expect(submit.mock.calls[0][0].targets).toEqual(initial.targets);
  });

  it("submits provider-specific discovery for upstreams whose targets are discovered", async () => {
    await mount();
    await section("Service Discovery");
    await check("Enable service discovery");
    await fill(inputByLabel(ui.host, "Service Name"), "orders");
    const cases: Array<{
      label: string;
      fields: Record<string, string>;
      expected: ServiceDiscoveryConfig;
    }> = [
      { label: "DNS Service Discovery", fields: {}, expected: {
        provider: "dns_sd", dns_sd: { service_name: "orders", poll_interval_seconds: 15 },
      } },
      { label: "Kubernetes", fields: { Namespace: "api", "Port Name": "http", "Label Selector": "app=orders" },
        expected: { provider: "kubernetes", kubernetes: {
          service_name: "orders", namespace: "api", port_name: "http", label_selector: "app=orders", poll_interval_seconds: 15,
        } } },
      { label: "Consul", fields: { Address: "https://consul.example.test", Datacenter: "dc1", Tag: "canary" },
        expected: { provider: "consul", consul: {
          address: "https://consul.example.test", service_name: "orders", datacenter: "dc1",
          tag: "canary", healthy_only: false, poll_interval_seconds: 15,
        } } },
      { label: "Ferrum Mesh", fields: { "Mesh Namespace": "api", "Service Port": "8080" },
        expected: { provider: "mesh", mesh: {
          service_name: "orders", namespace: "api", port: 8080, topology: "sidecar", poll_interval_seconds: 15,
        } } },
    ];
    for (const [index, entry] of cases.entries()) {
      await selectOption("Provider", entry.label);
      for (const [label, value] of Object.entries(entry.fields)) await fill(inputByLabel(ui.host, label), value);
      await fill(inputByLabel(ui.host, "Poll Interval (seconds)"), "15");
      await fill(inputByLabel(ui.host, "Default Weight"), "4");
      await fill(inputByLabel(ui.host, "Maximum Stale Age (seconds)"), "120");
      await selectOption("Stale Endpoint Policy", "Withdraw stale endpoints");
      if (entry.label === "Consul") await check("Healthy Only");
      if (entry.label === "Ferrum Mesh") await selectOption("Topology", "Sidecar (mTLS :15006)");
      await save();
      expect(submit.mock.calls[index][0].targets).toEqual([]);
      expect(submit.mock.calls[index][0].service_discovery).toEqual({
        ...entry.expected, default_weight: 4, max_stale_seconds: 120, stale_policy: "withdraw",
      });
    }
  });

  it("holds the save until the discovery default weight is 1 to 65535 (#863)", async () => {
    await mount({
      ...initial,
      service_discovery: {
        provider: "dns_sd", dns_sd: { service_name: "orders", poll_interval_seconds: 30 }, default_weight: 0,
      },
    });
    await save();
    expect(submit).not.toHaveBeenCalled();
    // The save opened the section, with the stored value still in the field.
    expect(inputByLabel(ui.host, "Default Weight").value).toBe("0");
    for (const value of ["0.5", "65536"]) {
      await fill(inputByLabel(ui.host, "Default Weight"), value);
      await save();
      expect(submit, value).not.toHaveBeenCalled();
      expect(inputByLabel(ui.host, "Default Weight").getAttribute("aria-invalid")).toBe("true");
      expect(ui.host.textContent).toContain("Default weight must be a whole number from 1 to 65535");
    }
    for (const value of ["1", "65535"]) {
      await fill(inputByLabel(ui.host, "Default Weight"), value);
      await save();
    }
    expect(submit.mock.calls.map(([data]) => data.service_discovery?.default_weight)).toEqual([1, 65535]);
  });

  it("sends an untouched stored target weight exactly as it was read (#863)", async () => {
    const targets = [{ host: "backend", port: 8080, weight: 0 }, { host: "backup", port: 8080, weight: 2 }];
    await mount({ ...initial, targets });
    expect(ui.host.textContent).toContain("weight 0");
    await fill(inputByLabel(ui.host, "Name"), "Renamed");
    await save();
    expect(submit.mock.calls[0][0].targets).toEqual(targets);
  });

  it("keeps an open target draft on its own target when another row is removed (#448)", async () => {
    const hosts = ["a", "b", "c", "d"];
    await mount({ ...initial, targets: hosts.map((host) => ({ host, port: 80, weight: 1 })) });
    await click("Edit target b:80", ui.host);
    await fill(inputByLabel(ui.host, "Host"), "b-draft");
    // A row before the edited one, then a row after it.
    await click("Remove target a:80", ui.host);
    expect(inputByLabel(ui.host, "Host").value).toBe("b-draft");
    await click("Remove target d:80", ui.host);
    expect(inputByLabel(ui.host, "Host").value).toBe("b-draft");
    expect(ui.host.textContent).toContain("c:80");
    await click("Update Target", ui.host);
    await save();
    expect(submit.mock.calls[0][0].targets).toEqual([
      { host: "b-draft", port: 80, weight: 1, path: null, locality: null, tags: {} },
      { host: "c", port: 80, weight: 1 },
    ]);
  });

  describe("an unfinished inline target holds the upstream save (#821)", () => {
    const blue = { host: "blue.example.com", port: 80, weight: 1, path: null, locality: null, tags: {} };
    const green = { ...blue, host: "green.example.com" };
    const hosts = () => submit.mock.calls[0][0].targets.map((target) => target.host);
    // A click on the outer submit button, so native submission (and any
    // implicit-submission path that reaches it) is exercised.
    const create = () => click("Create Upstream", ui.host);

    async function withBlue() {
      await mount();
      await fill(inputByLabel(ui.host, "Name"), "orders");
      await click("Add Target", ui.host);
      await fill(inputByLabel(ui.host, "Host"), "blue.example.com");
      await click("Add Target", ui.host);
      expect(ui.host.textContent).toContain("blue.example.com:80");
    }

    it("refuses while an edit is open, then submits the committed edit", async () => {
      await withBlue();
      await click("Edit target blue.example.com:80", ui.host);
      await fill(inputByLabel(ui.host, "Host"), "green.example.com");
      await create();
      expect(submit).not.toHaveBeenCalled();
      expect(ui.host.textContent).toContain("Finish the target you are editing");
      expect(inputByLabel(ui.host, "Host").value).toBe("green.example.com");
      await click("Update Target", ui.host);
      expect(ui.host.textContent).not.toContain("Finish the target");
      await create();
      expect(submit).toHaveBeenCalledOnce();
      expect(submit.mock.calls[0][0].targets).toEqual([green]);
    });

    it("refuses while an edit is open, then submits the original after Cancel", async () => {
      await withBlue();
      await click("Edit target blue.example.com:80", ui.host);
      await fill(inputByLabel(ui.host, "Host"), "green.example.com");
      await save();
      expect(submit).not.toHaveBeenCalled();
      await click("Cancel", ui.host); // the inline editor's, first in DOM order
      expect(ui.host.textContent).not.toContain("Finish the target");
      await create();
      expect(hosts()).toEqual(["blue.example.com"]);
    });

    it("refuses while an added row is open, then submits it once added", async () => {
      await withBlue();
      await click("Add Target", ui.host);
      await fill(inputByLabel(ui.host, "Host"), "green.example.com");
      await create();
      expect(submit).not.toHaveBeenCalled();
      expect(ui.host.textContent).toContain("Finish the target you are adding");
      await click("Add Target", ui.host);
      await create();
      expect(hosts()).toEqual(["blue.example.com", "green.example.com"]);
    });

    it("refuses while an added row is open, then submits without it after Cancel", async () => {
      await withBlue();
      await click("Add Target", ui.host);
      await fill(inputByLabel(ui.host, "Host"), "green.example.com");
      await save();
      expect(submit).not.toHaveBeenCalled();
      await click("Cancel", ui.host); // the inline editor's, first in DOM order
      await create();
      expect(hosts()).toEqual(["blue.example.com"]);
    });

    it("holds the first target's draft instead of reporting no targets", async () => {
      await mount();
      await click("Add Target", ui.host);
      await fill(inputByLabel(ui.host, "Host"), "blue.example.com");
      await create();
      expect(submit).not.toHaveBeenCalled();
      expect(ui.host.textContent).toContain("Finish the target you are adding");
      expect(ui.host.textContent).not.toContain("At least one target is required");
    });

    it("holds an edit on an existing upstream too", async () => {
      await mount(initial);
      await click("Edit target backend:8080", ui.host);
      await fill(inputByLabel(ui.host, "Port"), "9090");
      await click("Update Upstream", ui.host);
      expect(submit).not.toHaveBeenCalled();
      await click("Update Target", ui.host);
      await click("Update Upstream", ui.host);
      expect(submit.mock.calls[0][0].targets[0].port).toBe(9090);
    });
  });

  it("names each target row action after its target and hides the icons (#455)", async () => {
    await mount({ ...initial, targets: [
      { host: "backend", port: 8080, weight: 1 }, { host: "backup", port: 9090, weight: 1 },
    ] });
    for (const name of ["Edit target backend:8080", "Remove target backend:8080",
      "Edit target backup:9090", "Remove target backup:9090"]) {
      const action = ui.host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
      expect(action, name).not.toBeNull();
      expect(action!.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    }
    await click("Remove target backend:8080", ui.host);
    expect(ui.host.textContent).not.toContain("backend:8080");
    expect(ui.host.textContent).toContain("backup:9090");
  });

  describe("a stored keyless consistent-hashing upstream hashes on ip (#822)", () => {
    // Edge defaults the upstream key to `ip` and treats null, omitted and ""
    // alike, so a name-only edit must not demand a key, and the save keeps
    // the stored representation. A click on the submit button exercises the
    // field's native `required` validation.
    it.each<[string, Partial<Upstream>, Partial<UpstreamCreate>]>([
      ["null", { hash_on: null }, {}],
      ["omitted", {}, {}],
      ["empty", { hash_on: "" }, { hash_on: "" }],
      ["explicit ip", { hash_on: "ip" }, { hash_on: "ip" }],
    ])("renames one whose key is %s", async (_case, stored, kept) => {
      await mount({ ...initial, algorithm: "consistent_hashing", ...stored });
      expect(inputByLabel(ui.host, "Hash On").value).toBe("ip");
      await fill(inputByLabel(ui.host, "Name"), "Renamed");
      await click("Update Upstream", ui.host);
      expect(submit).toHaveBeenCalledOnce();
      const payload = submit.mock.calls[0][0];
      expect(payload.name).toBe("Renamed");
      expect(payload.algorithm).toBe("consistent_hashing");
      if ("hash_on" in kept) expect(payload.hash_on).toBe(kept.hash_on);
      else expect(payload).not.toHaveProperty("hash_on");
    });

    it("writes a key the operator types instead of the stored default", async () => {
      await mount({ ...initial, algorithm: "consistent_hashing", hash_on: null });
      await fill(inputByLabel(ui.host, "Hash On"), " header:x-user ");
      await click("Update Upstream", ui.host);
      expect(submit.mock.calls[0][0].hash_on).toBe("header:x-user");
    });

    it("still asks for a key after switching an upstream to consistent hashing", async () => {
      await mount(initial);
      await selectOption("Algorithm", "Consistent Hashing");
      expect(inputByLabel(ui.host, "Hash On").value).toBe("");
      await click("Update Upstream", ui.host);
      expect(submit).not.toHaveBeenCalled();
    });

    it("still asks for a key on a new consistent-hashing upstream", async () => {
      await mount();
      await selectOption("Algorithm", "Consistent Hashing");
      expect(inputByLabel(ui.host, "Hash On").value).toBe("");
    });
  });

  describe("hash settings follow the algorithm that reads them", () => {
    it("drops the hash key and cookie config after switching away from consistent hashing", async () => {
      await mount({
        ...initial, algorithm: "consistent_hashing", hash_on: "cookie:route",
        hash_on_cookie_config: { path: "/", ttl_seconds: 3600, http_only: true, secure: false, session_cookie: false },
      });
      expect(ui.host.textContent).toContain("Hash Cookie Config");
      await selectOption("Algorithm", "Round Robin");
      expect(ui.host.textContent).not.toContain("Hash Cookie Config");
      await save();
      const payload = submit.mock.calls[0][0];
      expect(payload.algorithm).toBe("round_robin");
      expect(payload).not.toHaveProperty("hash_on");
      expect(payload).not.toHaveProperty("hash_on_cookie_config");
    });

    // Edge mints every cookie lane's cookie with the upstream's cookie config,
    // so a lane with its own `cookie:` key still consumes it.
    const cookieConfig = {
      path: "/canary", ttl_seconds: 120, http_only: false, secure: true,
      same_site: "None", session_cookie: false,
    } satisfies HashOnCookieConfig;
    it.each<[string, Partial<Upstream>]>([
      ["a subset", {
        subsets: [{
          name: "canary", labels: { version: "v1" },
          traffic_policy: { load_balancer_algorithm: "consistent_hashing", hash_on: "cookie:canary" },
        }],
      }],
      ["a projected port override", {
        port_overrides: { "8443": { algorithm: "consistent_hashing", hash_on: "cookie:port" } },
      }],
      // Edge hashes a hashing subset's traffic on such a port with the port's
      // own key, though the port alone does not hash.
      ["a port override serving a hashing subset", {
        subsets: [{
          name: "canary", labels: { version: "v1" },
          traffic_policy: { load_balancer_algorithm: "consistent_hashing", hash_on: "header:x-user" },
        }],
        port_overrides: { "8443": { hash_on: "cookie:port" } },
      }],
    ])("keeps the cookie config %s with its own cookie key reads, dropping the unused upstream key", async (_lane, lane) => {
      await mount({
        ...initial, hash_on: "cookie:route", hash_on_cookie_config: cookieConfig, ...lane,
      });
      expect(ui.host.textContent).toContain("Hash Cookie Config");
      await fill(inputByLabel(ui.host, "Name"), "Renamed");
      await save();
      const payload = submit.mock.calls[0][0];
      expect(payload.name).toBe("Renamed");
      expect(payload).not.toHaveProperty("hash_on");
      expect(payload.hash_on_cookie_config).toEqual(cookieConfig);
    });

    it("keeps, and shows, the upstream key a hashing subset falls back to", async () => {
      await mount({
        ...initial, hash_on: "header:x-user",
        subsets: [{ name: "canary", labels: { version: "v1" }, traffic_policy: { load_balancer_algorithm: "consistent_hashing" } }],
      });
      expect(inputByLabel(ui.host, "Hash On").value).toBe("header:x-user");
      await save();
      expect(submit.mock.calls[0][0].hash_on).toBe("header:x-user");
    });
  });

  describe("sticky-cookie SameSite through an unrelated save (#449)", () => {
    type SameSite = Pick<HashOnCookieConfig, "same_site">;
    const cookieUpstream = (sameSite: SameSite): Upstream => ({
      ...initial, algorithm: "consistent_hashing", hash_on: "cookie:route",
      hash_on_cookie_config: {
        path: "/", ttl_seconds: 3600, http_only: true, secure: false, session_cookie: false, ...sameSite,
      },
    });

    const stored: [string, SameSite][] = [
      ["null", { same_site: null }],
      ["Strict", { same_site: "Strict" }],
      ["Lax", { same_site: "Lax" }],
      ["None", { same_site: "None" }],
    ];

    it.each(stored)("keeps a stored %s SameSite", async (_label, sameSite) => {
      await mount(cookieUpstream(sameSite));
      await fill(inputByLabel(ui.host, "Name"), "Renamed");
      await save();
      expect(submit.mock.calls[0][0].name).toBe("Renamed");
      expect(submit.mock.calls[0][0].hash_on_cookie_config).toHaveProperty("same_site", sameSite.same_site);
    });

    it("keeps an omitted SameSite omitted", async () => {
      await mount(cookieUpstream({}));
      await fill(inputByLabel(ui.host, "Name"), "Renamed");
      await save();
      expect(submit.mock.calls[0][0].hash_on_cookie_config).not.toHaveProperty("same_site");
    });

    it("lets the operator clear a stored SameSite", async () => {
      await mount(cookieUpstream({ same_site: "Strict" }));
      await section("Hash Cookie Config");
      await selectOption("SameSite", "Not set");
      await save();
      expect(submit.mock.calls[0][0].hash_on_cookie_config).not.toHaveProperty("same_site");
    });

    it("defaults only a cookie config the form creates to Lax", async () => {
      await mount({ ...initial, algorithm: "consistent_hashing", hash_on: "cookie:route" });
      await save();
      expect(submit.mock.calls[0][0].hash_on_cookie_config).toHaveProperty("same_site", "Lax");
    });
  });
});
