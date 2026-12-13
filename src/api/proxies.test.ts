import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Proxy } from "./types";
import {
  listAll,
  mergeFormUpdatePayload,
  proxyDeleteGuard,
  remove,
  toUpdatePayload,
} from "./proxies";

const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

function fullProxy(): Proxy {
  return {
    id: "proxy-1",
    namespace: "ferrum",
    name: "before",
    listen_path: "/before",
    hosts: ["api.example.com"],
    backend_scheme: "https",
    backend_host: "backend.example.com",
    backend_port: 443,
    backend_path: "/v1",
    strip_listen_path: true,
    preserve_host_header: false,
    backend_connect_timeout_ms: 1_000,
    backend_read_timeout_ms: 2_000,
    backend_write_timeout_ms: 3_000,
    backend_tls_verify_server_cert: true,
    auth_mode: "single",
    plugins: [{ plugin_config_id: "group-1" }],
    frontend_tls: true,
    passthrough: false,
    stream_match: {
      arms: [{ source_namespace: "trusted", source_subnets: ["10.0.0.0/8"] }],
    },
    udp_idle_timeout_seconds: 60,
    allowed_ws_origins: ["https://console.example.com"],
    response_body_mode: "stream",
    pool_enable_http_keep_alive: null,
    pool_enable_http2: null,
    pool_http2_adaptive_window: null,
    pool_http2_max_concurrent_streams: 900,
    api_spec_id: "spec-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
  };
}

describe("proxy full-replacement builders", () => {
  it("strips only server-owned fields", () => {
    const payload = toUpdatePayload(fullProxy());
    expect(payload).not.toHaveProperty("created_at");
    expect(payload).not.toHaveProperty("updated_at");
    expect(payload).not.toHaveProperty("namespace");
    expect(payload).not.toHaveProperty("api_spec_id");
    expect(payload.stream_match).toEqual(fullProxy().stream_match);
  });

  it("preserves opaque routing and pool fields when editing a basic field", () => {
    const payload = mergeFormUpdatePayload(fullProxy(), {
      backend_host: "backend.example.com",
      backend_port: 443,
      name: "after",
      pool_http2_max_concurrent_streams: 900,
    });

    expect(payload.name).toBe("after");
    expect(payload.stream_match).toEqual(fullProxy().stream_match);
    expect(payload.pool_http2_max_concurrent_streams).toBe(900);
    expect(payload).not.toHaveProperty("plugins");
    expect(payload.pool_enable_http_keep_alive).toBeNull();
    expect(payload.pool_enable_http2).toBeNull();
    expect(payload.pool_http2_adaptive_window).toBeNull();
  });

  it("preserves the Edge path parameter setting during a proxy form update", () => {
    const snapshot = { ...fullProxy(), allow_path_parameters: true };
    const payload = mergeFormUpdatePayload(snapshot, {
      backend_host: snapshot.backend_host,
      backend_port: snapshot.backend_port,
    });

    expect(payload.allow_path_parameters).toBe(true);
  });

  it("omits membership from form writes while retaining explicit membership payloads", () => {
    const snapshot = fullProxy();
    for (const plugins of [snapshot.plugins, []]) {
      const formPayload = mergeFormUpdatePayload(snapshot, {
        backend_host: snapshot.backend_host,
        backend_port: snapshot.backend_port,
        name: "after",
        plugins,
      });
      expect(formPayload).not.toHaveProperty("plugins");
    }
    expect(snapshot.plugins).toEqual([{ plugin_config_id: "group-1" }]);
    expect(toUpdatePayload(snapshot).plugins).toEqual(snapshot.plugins);
    expect(toUpdatePayload({ ...snapshot, plugins: [] }).plugins).toEqual([]);
  });

  it("distinguishes explicit false from inherited null", () => {
    const payload = mergeFormUpdatePayload(fullProxy(), {
      backend_host: "backend.example.com",
      backend_port: 443,
      pool_enable_http_keep_alive: false,
      pool_enable_http2: false,
      pool_http2_adaptive_window: false,
    });
    expect(payload.pool_enable_http_keep_alive).toBe(false);
    expect(payload.pool_enable_http2).toBe(false);
    expect(payload.pool_http2_adaptive_window).toBe(false);
  });

  it.each(["udp", "dtls", "http", "https"] as const)(
    "clears stream_match when a form save moves a TCP proxy to %s",
    (backendScheme) => {
      const tcpProxy: Proxy = { ...fullProxy(), backend_scheme: "tcp", listen_path: null };
      const payload = mergeFormUpdatePayload(tcpProxy, {
        backend_host: "backend.example.com",
        backend_port: 443,
        backend_scheme: backendScheme,
      });
      expect(payload.stream_match).toBeNull();
    },
  );

  it.each(["tcp", "tcps"] as const)("keeps stream_match on a %s save", (backendScheme) => {
    const tcpProxy: Proxy = { ...fullProxy(), backend_scheme: "tcp", listen_path: null };
    const payload = mergeFormUpdatePayload(tcpProxy, {
      backend_host: "backend.example.com",
      backend_port: 443,
      backend_scheme: backendScheme,
    });
    expect(payload.stream_match).toEqual(fullProxy().stream_match);
  });

  it("uses explicit null/empty values to clear form-owned optionals", () => {
    const payload = mergeFormUpdatePayload(fullProxy(), {
      backend_host: "backend.example.com",
      backend_port: 443,
    });
    expect(payload.listen_path).toBeNull();
    expect(payload.backend_path).toBeNull();
    expect(payload.hosts).toEqual([]);
    expect(payload.allowed_ws_origins).toEqual([]);
  });
});

/* ================================================================== */
/*  listAll namespace binding                                          */
/* ================================================================== */

describe("listAll", () => {
  const captured: Array<{ offset: string | null; namespace: string | null }> = [];

  class BasedRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      if (typeof input === "string" && !URL_SCHEME_PATTERN.test(input)) {
        input = new URL(input, "http://localhost").toString();
      }
      super(input, init);
    }
  }

  beforeEach(() => {
    captured.length = 0;
    localStorage.setItem("ferrum:namespace", "tenant-a");
    vi.stubGlobal("Request", BasedRequest);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request | string | URL) => {
        const request = input instanceof Request ? input : new Request(String(input));
        const url = new URL(request.url);
        const namespace = request.headers.get("x-ferrum-namespace");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        captured.push({ offset: String(offset), namespace });
        // The tab (or another one) switches between the first and second
        // page; the shared preference now says tenant-b.
        localStorage.setItem("ferrum:namespace", "tenant-b");
        const rows = [
          { id: "a-1", namespace },
          { id: "a-2", namespace },
          { id: "a-3", namespace },
        ];
        return new Response(
          JSON.stringify({
            data: rows.slice(offset, offset + 2),
            pagination: { offset, limit: 250, total: rows.length },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.removeItem("ferrum:namespace");
  });

  it("carries the starting namespace on every page", async () => {
    const rows = await listAll({ namespace: "tenant-a" });

    expect(captured).toEqual([
      { offset: "0", namespace: "tenant-a" },
      { offset: "2", namespace: "tenant-a" },
    ]);
    // A page fetched under the switched namespace would show up here as a
    // tenant-b record inside a collection cached as tenant-a.
    expect(rows.map((proxy) => proxy.namespace)).toEqual([
      "tenant-a",
      "tenant-a",
      "tenant-a",
    ]);
  });
});

describe("proxy item path segments", () => {
  const paths: string[] = [];

  class BasedRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      if (typeof input === "string" && input.startsWith("/")) {
        input = new URL(input, "http://localhost").toString();
      }
      super(input, init);
    }
  }

  beforeEach(() => {
    paths.length = 0;
    vi.stubGlobal("Request", BasedRequest);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request | string | URL) => {
        const request = input instanceof Request ? input : new Request(String(input));
        paths.push(new URL(request.url).pathname);
        return new Response(null, { status: 204 });
      }),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["/", "/api/proxy/proxies/%2F"],
    ["%2F", "/api/proxy/proxies/%252F"],
    ["?", "/api/proxy/proxies/%3F"],
    ["#", "/api/proxy/proxies/%23"],
  ])("deletes only the proxy item for identifier %j", async (id, expectedPath) => {
    await remove({ namespace: "tenant-a" }, id, null);

    expect(paths).toEqual([expectedPath]);
  });

  it("keeps the proxy's upstream rather than orphan-cleaning it (#806)", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request | string | URL) => {
        const request = input instanceof Request ? input : new Request(String(input));
        urls.push(`${request.method} ${new URL(request.url).pathname}${new URL(request.url).search}`);
        return new Response(null, { status: 204 });
      }),
    );

    await remove({ namespace: "tenant-a" }, "checkout", null);

    expect(urls).toEqual([
      "DELETE /api/proxy/proxies/checkout?cleanup_orphaned_upstream=false",
    ]);
  });

  it("keeps the upstream on a guarded delete too, conditional on the verifying read (#806)", async () => {
    const shown = { ...fullProxy(), upstream_id: "outlet" };
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request | string | URL) => {
        const request = input instanceof Request ? input : new Request(String(input));
        const url = new URL(request.url);
        urls.push(`${request.method} ${url.pathname}${url.search} ${request.headers.get("If-Match") ?? ""}`.trim());
        return request.method === "GET"
          ? Response.json(shown, { headers: { ETag: '"r1"' } })
          : new Response(null, { status: 204 });
      }),
    );

    await remove({ namespace: "tenant-a" }, "proxy-1", proxyDeleteGuard(shown));

    expect(urls).toEqual([
      "GET /api/proxy/proxies/proxy-1",
      'DELETE /api/proxy/proxies/proxy-1?cleanup_orphaned_upstream=false "r1"',
    ]);
  });

  it.each([".", ".."])("refuses dot segment identifier %j before sending", async (id) => {
    await expect(remove({ namespace: "tenant-a" }, id, null)).rejects.toThrow(TypeError);

    expect(paths).toEqual([]);
  });

  it("keeps the advisory cascade retargeting payload inside the proxy item path", async () => {
    await remove({ namespace: "tenant-a" }, "../namespaces/victim?confirm=true", null);

    expect(paths).toEqual([
      "/api/proxy/proxies/..%2Fnamespaces%2Fvictim%3Fconfirm%3Dtrue",
    ]);
    expect(paths.some((path) => path.includes("/namespaces/"))).toBe(false);
  });

  it("double-encodes an already encoded slash in an identifier", async () => {
    await remove({ namespace: "tenant-a" }, "..%2Fnamespaces%2Fvictim%3Fconfirm%3Dtrue", null);

    expect(paths).toEqual([
      "/api/proxy/proxies/..%252Fnamespaces%252Fvictim%253Fconfirm%253Dtrue",
    ]);
  });
});
