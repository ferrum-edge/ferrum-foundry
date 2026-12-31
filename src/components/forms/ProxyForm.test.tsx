import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeFormUpdatePayload } from "@/api/proxies";
import type { Proxy, ProxyCreate } from "@/api/types";
import { clearText, inputByLabel, inputByLabelOrNull, pressKeys, typeText } from "@/test/fields";
import { fill, selectOption } from "@/test/__tests__/harness";
import { ProxyForm } from "./ProxyForm";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
(
  globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const submit = vi.fn(async (_data: ProxyCreate) => {});

beforeEach(() => {
  submit.mockClear();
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

async function renderForm(initialData?: Proxy) {
  await act(async () => {
    root.render(
      <ProxyForm initialData={initialData} onSubmit={submit} isLoading={false} />,
    );
  });
}

async function save() {
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}

const streamProxy: Proxy = {
  id: "proxy-1",
  created_at: "2026-09-06T00:00:00Z",
  updated_at: "2026-09-06T00:00:00Z",
  hosts: [],
  allow_path_parameters: false,
  backend_scheme: "tcp",
  backend_host: "backend",
  backend_port: 8080,
  strip_listen_path: true,
  preserve_host_header: false,
  backend_connect_timeout_ms: 5000,
  backend_read_timeout_ms: 30000,
  backend_write_timeout_ms: 30000,
  backend_tls_verify_server_cert: true,
  auth_mode: "single",
  plugins: [],
  frontend_tls: false,
  passthrough: false,
  udp_idle_timeout_seconds: 60,
  allowed_ws_origins: [],
  response_body_mode: "stream",
  listen_port: null,
};

describe("ProxyForm collapsed validation", () => {
  it("shows listen port errors when Protocol-Specific stays collapsed", async () => {
    await renderForm(streamProxy);
    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Stream proxies must bind a listen port");
    expect(host.textContent).toContain("Fix 1 validation error above");
    const active = document.activeElement as HTMLElement | null;
    expect(active?.getAttribute("aria-invalid")).toBe("true");
    expect(active?.closest("form")).toBe(host.querySelector("form"));
  });

  it("submits a stream proxy when listen port is set", async () => {
    await renderForm({ ...streamProxy, listen_port: 9100 });
    await save();
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0]?.[0]).toMatchObject({
      backend_scheme: "tcp",
      listen_port: 9100,
    });
  });
});

describe("ProxyForm listen path round-trip (#447)", () => {
  it.each(["http", "https"] as const)(
    "preserves a host-only %s proxy without adding a root listen path",
    async (backendScheme) => {
      await renderForm({
        ...httpProxy,
        backend_scheme: backendScheme,
        listen_path: null,
        hosts: ["api.example.test"],
      });
      await save();
      const payload = mergeFormUpdatePayload(
        { ...httpProxy, backend_scheme: backendScheme, listen_path: null },
        submitted(),
      );
      expect(payload.listen_path).toBeNull();
      expect(payload.backend_path).toBeNull();
      expect(payload.dns_override).toBeNull();
      expect(payload.pool_idle_timeout_seconds).toBeNull();
    },
  );

  it("keeps an absent listen path host-only when editing an existing proxy", async () => {
    const { listen_path: _listenPath, ...hostOnlyProxy } = httpProxy;
    await renderForm({ ...hostOnlyProxy, hosts: ["api.example.test"] });
    await save();
    expect(
      mergeFormUpdatePayload(hostOnlyProxy, submitted()).listen_path,
    ).toBeNull();
  });

  it("defaults a new proxy to the root listen path", async () => {
    await renderForm();
    expect(inputByLabel(host, "Listen Path").value).toBe("/");
  });
});

describe("ProxyForm path parameter setting", () => {
  it("loads and submits the Edge path parameter setting", async () => {
    await renderForm({ ...httpProxy, allow_path_parameters: true });
    await toggleSection("Routing Options");
    const checkbox = inputByLabel(host, "Allow semicolon path parameters");
    expect(checkbox.checked).toBe(true);
    await act(async () => checkbox.click());
    expect(checkbox.checked).toBe(false);
    await save();
    expect(submitted().allow_path_parameters).toBe(false);
  });

  it("never sends path parameters for a stream proxy", async () => {
    await renderForm({ ...streamProxy, listen_port: 9100, allow_path_parameters: true });
    expect(host.textContent).not.toContain("Allow semicolon path parameters");
    await save();
    expect(submitted().allow_path_parameters).toBe(false);
  });
});

const httpProxy: Proxy = {
  ...streamProxy,
  backend_scheme: "http",
  listen_path: "/api",
};

async function toggleSection(title: string) {
  const section = Array.from(host.querySelectorAll("button")).find((button) =>
    button.textContent?.includes(title),
  )!;
  await act(async () => section.click());
}

function submitted(): ProxyCreate {
  expect(submit).toHaveBeenCalledOnce();
  return submit.mock.calls[0]![0];
}

describe("ProxyForm backend path", () => {
  it("refuses a query, fragment or space inline and sends a path prefix", async () => {
    await renderForm({ ...httpProxy, backend_path: "/v2?tenant=a" });
    const field = inputByLabel(host, "Backend Path");
    for (const value of ["/v2?tenant=a", "/v2#part", "/v 2"]) {
      await fill(field, value);
      await save();
      expect(submit).not.toHaveBeenCalled();
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(host.textContent).toContain("Use a path prefix without ?, # or spaces");
    }
    await fill(field, "/v2");
    await save();
    expect(submitted().backend_path).toBe("/v2");
  });

  it("does not validate the path a stream proxy never sends", async () => {
    await renderForm({ ...streamProxy, listen_port: 9100, backend_path: "/v2?tenant=a" });
    await save();
    expect(submitted()).not.toHaveProperty("backend_path");
  });
});

describe("ProxyForm numeric drafts (#402)", () => {
  it("clears and replaces the backend port without inserting 0", async () => {
    await renderForm(httpProxy);
    const port = inputByLabel(host, "Backend Port");
    expect(port.value).toBe("8080");
    await clearText(port);
    expect(port.value).toBe("");

    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(port.getAttribute("aria-invalid")).toBe("true");
    expect(host.textContent).toContain("Backend port is required");

    await typeText(port, "9090");
    expect(port.value).toBe("9090");
    await save();
    expect(submitted()).toMatchObject({
      backend_port: 9090,
      backend_connect_timeout_ms: 5000,
      backend_read_timeout_ms: 30000,
      backend_write_timeout_ms: 30000,
      udp_idle_timeout_seconds: 60,
    });
  });

  it.each(["0", "65536", "70000", "80.5"])(
    "rejects backend port %s outside 1-65535 before submit (#678)",
    async (value) => {
      await renderForm(httpProxy);
      const port = inputByLabel(host, "Backend Port");
      await fill(port, value);
      await save();
      expect(submit).not.toHaveBeenCalled();
      expect(port.getAttribute("aria-invalid")).toBe("true");
      expect(host.textContent).toContain("Valid port required (1-65535)");
    },
  );

  it.each([
    ["stream", streamProxy],
    ["HTTP", httpProxy],
  ] as const)("rejects a %s listen port outside 1-65535 before submit (#678)", async (_kind, proxy) => {
    await renderForm({ ...proxy, listen_port: 70000 });
    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Valid port required (1-65535)");
    expect(inputByLabel(host, "Listen Port").getAttribute("aria-invalid")).toBe("true");
  });

  it("sends the documented 0 for an empty port on an upstream-linked proxy", async () => {
    await renderForm({ ...httpProxy, upstream_id: "orders-pool" });
    await clearText(inputByLabel(host, "Backend Port"));
    await save();
    expect(submitted()).toMatchObject({ upstream_id: "orders-pool", backend_port: 0 });
  });

  it("reopens Backend Timeouts for a cleared timeout and blocks submit", async () => {
    await renderForm(httpProxy);
    await toggleSection("Backend Timeouts");
    const connect = inputByLabel(host, "Connect Timeout (ms)");
    await clearText(connect);
    expect(connect.value).toBe("");
    await toggleSection("Backend Timeouts");
    expect(inputByLabelOrNull(host, "Connect Timeout (ms)")).toBeNull();

    await save();
    expect(submit).not.toHaveBeenCalled();
    const reopened = inputByLabel(host, "Connect Timeout (ms)");
    expect(reopened.value).toBe("");
    expect(reopened.getAttribute("aria-invalid")).toBe("true");
    expect(host.textContent).toContain("Connect timeout is required");

    await typeText(reopened, "2500");
    await save();
    expect(submitted().backend_connect_timeout_ms).toBe(2500);
  });

  it("clears and retypes circuit-breaker and retry settings", async () => {
    await renderForm({
      ...httpProxy,
      circuit_breaker: {
        failure_threshold: 5,
        success_threshold: 3,
        timeout_seconds: 30,
        failure_status_codes: [500],
        half_open_max_requests: 1,
        trip_on_connection_errors: true,
      },
      retry: {
        max_retries: 3,
        retryable_status_codes: [503],
        retryable_methods: ["GET"],
        backoff: { fixed: { delay_ms: 100 } },
        retry_on_connect_failure: true,
      },
    });
    await toggleSection("Circuit Breaker");
    await toggleSection("Retry");

    const failures = inputByLabel(host, "Failure Threshold");
    const retries = inputByLabel(host, "Max Retries");
    const delay = inputByLabel(host, "Delay (ms)");
    for (const field of [failures, retries, delay]) {
      await clearText(field);
      expect(field.value).toBe("");
    }
    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Failure threshold is required");
    expect(host.textContent).toContain("Max retries is required");
    expect(host.textContent).toContain("Delay is required");

    await typeText(failures, "7");
    await typeText(retries, "0");
    await typeText(delay, "250");
    await save();
    const data = submitted();
    expect(data.circuit_breaker?.failure_threshold).toBe(7);
    expect(data.retry).toMatchObject({ max_retries: 0, backoff: { fixed: { delay_ms: 250 } } });
  });

  it("round-trips an exponential retry backoff and refuses a cleared bound", async () => {
    const retry = {
      max_retries: 3,
      retryable_status_codes: [503],
      retryable_methods: ["GET"],
      backoff: { exponential: { base_ms: 40, max_ms: 8000 } },
      retry_on_connect_failure: true,
    };
    await renderForm({ ...httpProxy, retry });
    await save();
    expect(submitted().retry).toEqual(retry);

    submit.mockClear();
    await toggleSection("Retry");
    const base = inputByLabel(host, "Base (ms)");
    await clearText(base);
    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Base delay is required");

    await typeText(base, "75");
    await save();
    expect(submitted().retry?.backoff).toEqual({ exponential: { base_ms: 75, max_ms: 8000 } });
  });
});

describe("ProxyForm status-code lists (#870)", () => {
  const policyProxy: Proxy = {
    ...httpProxy,
    circuit_breaker: {
      failure_threshold: 5,
      success_threshold: 3,
      timeout_seconds: 30,
      failure_status_codes: [503],
      half_open_max_requests: 1,
      trip_on_connection_errors: true,
    },
    retry: {
      max_retries: 3,
      retryable_status_codes: [503],
      retryable_methods: ["GET"],
      backoff: { fixed: { delay_ms: 100 } },
      retry_on_connect_failure: true,
    },
  };
  const lists = [
    {
      section: "Circuit Breaker",
      enable: "Enable circuit breaker",
      label: "Failure Status Codes",
      codes: (data: ProxyCreate) => data.circuit_breaker?.failure_status_codes,
    },
    {
      section: "Retry",
      enable: "Enable retry",
      label: "Retryable Status Codes",
      codes: (data: ProxyCreate) => data.retry?.retryable_status_codes,
    },
  ];
  const enter = (field: HTMLInputElement) =>
    act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

  describe.each(lists)("$label", ({ section, enable, label, codes }) => {
    it.each([
      ["502, 5O4, 500", "5O4", "502, 504, 500", [503, 502, 504, 500]],
      ["502, 600, 502", "600", "502, 502", [503, 502]],
      ["502, 50.4", "50.4", "502", [503, 502]],
    ])("holds the save on %j until it is corrected", async (pasted, bad, fixed, expected) => {
      await renderForm(policyProxy);
      await toggleSection(section);
      const field = inputByLabel(host, label);
      await fill(field, pasted);
      await enter(field);
      expect(field.value).toBe(pasted);
      await save();
      expect(submit).not.toHaveBeenCalled();
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(host.textContent).toContain(`"${bad}" is not an HTTP status code (100-599)`);

      await fill(field, fixed);
      await enter(field);
      expect(field.value).toBe("");
      await save();
      expect(codes(submitted())).toEqual(expected);
    });

    it("holds the save, and reopens the section, on bad text left in a collapsed section", async () => {
      await renderForm(policyProxy);
      await toggleSection(section);
      await fill(inputByLabel(host, label), "5O4");
      await toggleSection(section);
      expect(inputByLabelOrNull(host, label)).toBeNull();
      await save();
      expect(submit).not.toHaveBeenCalled();
      expect(inputByLabel(host, label).value).toBe("5O4");
      expect(inputByLabel(host, label).getAttribute("aria-invalid")).toBe("true");
    });

    it("never joins a refused code to the next one typed", async () => {
      await renderForm(policyProxy);
      await toggleSection(section);
      const field = inputByLabel(host, label);
      await pressKeys(field, "0,502");
      await save();
      expect(submit).not.toHaveBeenCalled();
      expect(field.value).toBe("0,502");
      expect(host.textContent).toContain('"0" is not an HTTP status code');
    });

    it("counts the error in the summary only while it remains", async () => {
      await renderForm({ ...policyProxy, backend_host: "" });
      await toggleSection(section);
      const field = inputByLabel(host, label);
      await fill(field, "5O4");
      await save();
      expect(host.textContent).toContain("Fix 2 validation errors above");
      await fill(field, "600");
      expect(host.textContent).toContain('"600" is not an HTTP status code');
      expect(host.textContent).toContain("Fix 2 validation errors above");
      await fill(field, "504");
      await enter(field);
      expect(field.getAttribute("aria-invalid")).toBeNull();
      expect(host.textContent).toContain("Fix 1 validation error above");
    });

    it("removes the summary with the last error", async () => {
      await renderForm(policyProxy);
      await toggleSection(section);
      const field = inputByLabel(host, label);
      await fill(field, "5O4");
      await save();
      expect(host.textContent).toContain("Fix 1 validation error above");
      await fill(field, "504");
      expect(host.textContent).not.toContain("validation error");
    });

    it.each([
      {
        how: "its policy is switched off",
        hide: () => act(async () => inputByLabel(host, enable).click()),
        restore: () => act(async () => inputByLabel(host, enable).click()),
      },
      {
        how: "the scheme has no HTTP matchers",
        hide: () => selectOption("Backend Scheme", "TCP (raw stream)"),
        restore: () => selectOption("Backend Scheme", "HTTP (REST / gRPC / WebSocket)"),
      },
    ])("does not count the error while $how, and keeps the text", async ({ hide, restore }) => {
      await renderForm(policyProxy);
      await toggleSection(section);
      await fill(inputByLabel(host, label), "5O4");
      await save();
      expect(host.textContent).toContain("Fix 1 validation error above");
      await hide();
      expect(inputByLabelOrNull(host, label)).toBeNull();
      expect(host.textContent).not.toContain("validation error");
      await restore();
      expect(inputByLabel(host, label).value).toBe("5O4");
      expect(inputByLabel(host, label).getAttribute("aria-invalid")).toBe("true");
      expect(host.textContent).toContain("Fix 1 validation error above");
    });

    it("sends valid codes typed but not yet added", async () => {
      await renderForm(policyProxy);
      await toggleSection(section);
      await fill(inputByLabel(host, label), "504, 503, 504");
      await save();
      expect(codes(submitted())).toEqual([503, 504]);
    });
  });

  it("refuses circuit-breaker and retry numbers outside Edge's limits", async () => {
    await renderForm(policyProxy);
    await toggleSection("Circuit Breaker");
    await toggleSection("Retry");
    await fill(inputByLabel(host, "Failure Threshold"), "0");
    await fill(inputByLabel(host, "Max Retries"), "101");
    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Failure threshold must be a whole number from 1 to 10000");
    expect(host.textContent).toContain("Max retries must be a whole number from 0 to 100");
    await fill(inputByLabel(host, "Failure Threshold"), "1");
    await fill(inputByLabel(host, "Max Retries"), "100");
    await save();
    expect(submitted().circuit_breaker?.failure_threshold).toBe(1);
    expect(submitted().retry?.max_retries).toBe(100);
  });
});

describe("ProxyForm method restriction", () => {
  it("refuses an empty restriction inline instead of sending allowed_methods: []", async () => {
    await renderForm({ ...httpProxy, allowed_methods: [] as unknown as Proxy["allowed_methods"] });
    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Select at least one method");
  });

  it("sends a non-empty restriction and null when unrestricted", async () => {
    await renderForm({ ...httpProxy, allowed_methods: ["GET"] as Proxy["allowed_methods"] });
    await save();
    expect(submitted().allowed_methods).toEqual(["GET"]);
    submit.mockClear();
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderForm({ ...httpProxy, allowed_methods: null });
    await save();
    expect(submitted().allowed_methods).toBeNull();
  });
});

describe("ProxyForm per-scheme fields (#655)", () => {
  // 999 is not a status code Edge accepts: a stream proxy must not send it.
  const breaker = {
    failure_threshold: 5,
    success_threshold: 3,
    timeout_seconds: 30,
    failure_status_codes: [999],
    half_open_max_requests: 1,
    trip_on_connection_errors: true,
  };
  const retry = {
    max_retries: 2,
    retryable_status_codes: [999],
    retryable_methods: ["GET"],
    backoff: { fixed: { delay_ms: 100 } },
    retry_on_connect_failure: true,
  };
  const { failure_status_codes: _breakerCodes, ...streamBreaker } = breaker;
  const {
    retryable_status_codes: _retryCodes,
    retryable_methods: _retryMethods,
    ...tcpRetry
  } = retry;
  const expectNoMatchers = (body: ProxyCreate) => {
    expect(body.circuit_breaker).toEqual(streamBreaker);
    for (const key of ["retryable_status_codes", "retryable_methods"]) {
      expect(body.retry ?? {}, key).not.toHaveProperty(key);
    }
  };
  // Every HTTP-only setting filled in, plus an empty method restriction that
  // the HTTP form refuses.
  const tunedHttpProxy: Proxy = {
    ...httpProxy,
    listen_port: 9100,
    backend_path: "/v2",
    preserve_host_header: true,
    auth_mode: "multi",
    response_body_mode: "buffer",
    allowed_methods: [] as unknown as Proxy["allowed_methods"],
    allowed_ws_origins: ["https://app.example.test"],
    websocket_idle_timeout_seconds: 120,
    upstream_id: "orders-pool",
    upstream_subset: "v2",
    circuit_breaker: breaker,
    retry,
    pool_idle_timeout_seconds: 30,
    pool_enable_http_keep_alive: true,
    pool_enable_http2: true,
    pool_tcp_keepalive_seconds: 60,
    pool_http2_keep_alive_interval_seconds: 10,
    pool_http2_max_concurrent_streams: 100,
  };
  const httpOnlyKeys = [
    "listen_path",
    "backend_path",
    "strip_listen_path",
    "preserve_host_header",
    "auth_mode",
    "allowed_methods",
    "allowed_ws_origins",
    "websocket_idle_timeout_seconds",
    "pool_idle_timeout_seconds",
    "pool_enable_http_keep_alive",
    "pool_enable_http2",
    "pool_tcp_keepalive_seconds",
    "pool_http2_keep_alive_interval_seconds",
    "pool_http2_max_concurrent_streams",
  ];
  const sectionButton = (title: string) =>
    Array.from(host.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(title),
    );

  it("neither validates nor sends HTTP-only settings or retry after switching to UDP", async () => {
    await renderForm({
      ...tunedHttpProxy,
      backend_read_timeout_ms: "" as unknown as number,
      retry: { ...retry, max_retries: "" as unknown as number },
    });
    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Select at least one method");
    expect(host.textContent).toContain("Read timeout is required");
    expect(host.textContent).toContain("Max retries is required");

    await selectOption("Backend Scheme", "UDP (datagram)");
    for (const title of ["Routing Options", "Retry", "Connection Pool"]) {
      expect(sectionButton(title), title).toBeUndefined();
    }
    expect(inputByLabelOrNull(host, "Read Timeout (ms)")).toBeNull();
    expect(inputByLabelOrNull(host, "Upstream Subset")).toBeNull();
    await save();
    const payload = submitted();
    for (const key of [
      ...httpOnlyKeys,
      "retry",
      "backend_read_timeout_ms",
      "backend_write_timeout_ms",
      "upstream_subset",
    ]) {
      expect(payload, key).not.toHaveProperty(key);
    }
    // Edge's UDP relay consults the breaker on every backend dial, but never
    // its HTTP status codes.
    expect(payload).toMatchObject({
      backend_scheme: "udp",
      response_body_mode: "stream",
      allow_path_parameters: false,
      listen_port: 9100,
      upstream_id: "orders-pool",
    });
    expectNoMatchers(payload);
    const update = mergeFormUpdatePayload(tunedHttpProxy, payload);
    expectNoMatchers(update);
    expect(update).toMatchObject({
      allowed_methods: null,
      backend_path: null,
      retry: null,
      upstream_subset: null,
      pool_idle_timeout_seconds: null,
      websocket_idle_timeout_seconds: null,
      allowed_ws_origins: [],
      response_body_mode: "stream",
    });
  });

  it("keeps the circuit breaker, retry and I/O timeouts TCP uses and drops the rest", async () => {
    await renderForm(tunedHttpProxy);
    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Select at least one method");

    await selectOption("Backend Scheme", "TCP (raw stream)");
    expect(sectionButton("Routing Options")).toBeUndefined();
    expect(sectionButton("Connection Pool")).toBeUndefined();
    expect(sectionButton("Retry")).toBeDefined();
    await save();
    const payload = submitted();
    for (const key of httpOnlyKeys) expect(payload, key).not.toHaveProperty(key);
    expect(payload).toMatchObject({
      backend_scheme: "tcp",
      response_body_mode: "stream",
      backend_read_timeout_ms: 30000,
      backend_write_timeout_ms: 30000,
      upstream_subset: "v2",
      retry: tcpRetry,
    });
    expectNoMatchers(payload);
    const update = mergeFormUpdatePayload(tunedHttpProxy, payload);
    expectNoMatchers(update);
    expect(update.retry).toEqual(tcpRetry);
    expect(update.allowed_methods).toBeNull();
  });

  it("offers and sends no pool_max_requests_per_connection, which Edge removed (#701)", async () => {
    const read: Proxy = {
      ...tunedHttpProxy,
      allowed_methods: null,
    };
    await renderForm(read);
    await toggleSection("Connection Pool");
    expect(inputByLabel(host, "HTTP/2 Max Concurrent Streams").value).toBe("100");
    expect(inputByLabelOrNull(host, "Max Requests per Connection")).toBeNull();
    await save();
    const payload = submitted();
    expect(payload.pool_http2_max_concurrent_streams).toBe(100);
    expect(payload).not.toHaveProperty("pool_max_requests_per_connection");
    expect(mergeFormUpdatePayload(read, payload))
      .not.toHaveProperty("pool_max_requests_per_connection");
  });

  it("keeps the HTTP matchers an HTTP proxy reads", async () => {
    await renderForm({ ...tunedHttpProxy, allowed_methods: null });
    await save();
    const payload = submitted();
    expect(payload.circuit_breaker).toEqual(breaker);
    expect(payload.retry).toEqual(retry);
  });

  it("drops backend TLS settings after switching an HTTPS proxy to plain TCP", async () => {
    const tlsProxy: Proxy = {
      ...httpProxy,
      backend_scheme: "https",
      listen_port: 9100,
      backend_tls_verify_server_cert: false,
      backend_tls_client_cert_path: "/certs/client.pem",
      backend_tls_client_key_path: "/certs/client.key",
      backend_tls_server_ca_cert_path: "/certs/ca.pem",
    };
    await renderForm(tlsProxy);
    await toggleSection("TLS Settings");
    expect(inputByLabel(host, "Backend TLS Client Cert Path").value).toBe("/certs/client.pem");

    await selectOption("Backend Scheme", "TCP (raw stream)");
    expect(inputByLabelOrNull(host, "Backend TLS Client Cert Path")).toBeNull();
    expect(inputByLabelOrNull(host, "Verify backend TLS server certificate")).toBeNull();
    await save();
    const payload = submitted();
    const paths = [
      "backend_tls_client_cert_path",
      "backend_tls_client_key_path",
      "backend_tls_server_ca_cert_path",
    ];
    for (const key of paths) expect(payload, key).not.toHaveProperty(key);
    expect(payload.backend_tls_verify_server_cert).toBe(true);
    const update = mergeFormUpdatePayload(tlsProxy, payload);
    for (const key of paths) expect(update[key as keyof ProxyCreate], key).toBeNull();
    expect(update.backend_tls_verify_server_cert).toBe(true);
  });

  it("sends no backend TLS material for a passthrough TCP + TLS proxy", async () => {
    await renderForm({
      ...streamProxy,
      backend_scheme: "tcps",
      listen_port: 9100,
      passthrough: true,
      backend_tls_server_ca_cert_path: "/certs/ca.pem",
    });
    await save();
    const payload = submitted();
    expect(payload).toMatchObject({ backend_scheme: "tcps", passthrough: true });
    expect(payload).not.toHaveProperty("backend_tls_server_ca_cert_path");
  });

  it("validates the circuit breaker a TCP proxy uses, without HTTP status codes", async () => {
    await renderForm({
      ...streamProxy,
      listen_port: 9100,
      circuit_breaker: { ...breaker, failure_threshold: "" as unknown as number },
    });
    await save();
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Failure threshold is required");
    expect(inputByLabel(host, "Failure Threshold").value).toBe("");
    expect(host.textContent).not.toContain("Failure Status Codes");
  });

  it("drops stream-only settings after switching a TCP proxy to HTTPS", async () => {
    await renderForm({
      ...streamProxy,
      hosts: ["api.example.test"],
      listen_port: 9100,
      passthrough: true,
      tcp_idle_timeout_seconds: 30,
      stream_proxy_protocol: true,
      backend_proxy_protocol: "v2",
    });
    await selectOption("Backend Scheme", "HTTPS (REST / gRPC / WebSocket, auto H2/H3)");
    await save();
    const payload = submitted();
    expect(payload).toMatchObject({ backend_scheme: "https", passthrough: false });
    for (const key of [
      "tcp_idle_timeout_seconds",
      "stream_proxy_protocol",
      "backend_proxy_protocol",
      "udp_max_response_amplification_factor",
    ]) {
      expect(payload, key).not.toHaveProperty(key);
    }
  });
});

describe("ProxyForm masked backend TLS key (ferrum-edge#7060)", () => {
  const maskedProxy: Proxy = {
    ...httpProxy,
    backend_scheme: "https",
    backend_tls_client_cert_path: "/certs/client.pem",
    backend_tls_client_key_path: "[REDACTED]",
  };

  async function renderWithRole(initialData: Proxy, role?: "admin" | "operator") {
    await act(async () => {
      root.render(
        <ProxyForm initialData={initialData} onSubmit={submit} isLoading={false} role={role} />,
      );
    });
  }

  it.each(["operator", undefined] as const)(
    "blocks Save for %s while the key is the placeholder a non-admin read returns",
    async (role) => {
      await renderWithRole(maskedProxy, role);
      // TLS Settings is collapsed; the refusal reopens it at the key.
      await save();
      expect(submit).not.toHaveBeenCalled();
      expect(host.textContent).toContain(
        "Hidden from your role: re-enter it, or clear it (clearing deletes the stored secret).",
      );
      expect(inputByLabel(host, "Backend TLS Client Key Path").getAttribute("aria-invalid"))
        .toBe("true");
      expect(inputByLabel(host, "Backend TLS Client Cert Path").getAttribute("aria-invalid"))
        .not.toBe("true");
    },
  );

  it("saves once the key is cleared, omitting it so the save deletes the stored key", async () => {
    await renderWithRole(maskedProxy, "operator");
    await save();
    await clearText(inputByLabel(host, "Backend TLS Client Key Path"));
    await save();
    const payload = submitted();
    expect(payload).not.toHaveProperty("backend_tls_client_key_path");
    expect(payload.backend_tls_client_cert_path).toBe("/certs/client.pem");
    expect(mergeFormUpdatePayload(maskedProxy, payload).backend_tls_client_key_path).toBeNull();
  });

  it("saves an admin's literal placeholder as written", async () => {
    await renderWithRole(maskedProxy, "admin");
    await save();
    expect(submitted().backend_tls_client_key_path).toBe("[REDACTED]");
    expect(host.textContent).not.toContain("Hidden from your role");
  });

  it("blocks nothing for a scheme that sends no backend TLS", async () => {
    await renderWithRole({ ...maskedProxy, backend_scheme: "http" }, "operator");
    await save();
    expect(submitted()).not.toHaveProperty("backend_tls_client_key_path");
  });
});
