/* ------------------------------------------------------------------ */
/*  useCreatePluginWithMembership role binding (issue #783)            */
/* ------------------------------------------------------------------ */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MaskedSecretWriteError } from "@/api/maskedSecrets";
import type { PluginConfig, Proxy } from "@/api/types";
import type { GatewayRole } from "@/lib/capabilities";
import { PluginMembershipError } from "@/lib/pluginMembership";
import { useCreatePluginWithMembership } from "./usePlugins";

const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

class BasedRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    if (typeof input === "string" && !URL_SCHEME_PATTERN.test(input)) {
      input = new URL(input, "http://localhost").toString();
    }
    super(input, init);
  }
}

const session = vi.hoisted(() => ({
  role: "admin" as GatewayRole | null,
}));

vi.mock("@/stores/namespace", () => ({
  useNamespace: () => ({ scope: { namespace: "tenant-a" } }),
}));

vi.mock("@/stores/capabilities", async () => {
  const { resolveCapabilities } = await import("@/lib/capabilities");
  return {
    useCapabilities: () => {
      const facts = {
        role: session.role,
        namespaceScoped: false,
        mode: null,
        adminWritesEnabled: null,
        status: null,
      };
      return { capabilities: resolveCapabilities(facts), facts };
    },
  };
});

function json(body: unknown, status = 200, etag?: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...(etag && { etag }),
    },
  });
}

function makeProxyWithLiteralPlaceholder(): Proxy {
  return {
    id: "p1",
    backend_host: "p1.internal",
    backend_port: 443,
    backend_tls_client_key_path: "[REDACTED]",
    hosts: ["api.example.com"],
    strip_listen_path: true,
    preserve_host_header: false,
    backend_connect_timeout_ms: 1_000,
    backend_read_timeout_ms: 1_000,
    backend_write_timeout_ms: 1_000,
    backend_tls_verify_server_cert: true,
    auth_mode: "single",
    plugins: [],
    frontend_tls: false,
    passthrough: false,
    udp_idle_timeout_seconds: 60,
    allowed_ws_origins: [],
    response_body_mode: "stream",
    created_at: "v0",
    updated_at: "v1",
  };
}

describe("useCreatePluginWithMembership (#783)", () => {
  let host: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  let calls: string[];
  let storedProxy: Proxy;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("Request", BasedRequest);
    calls = [];
    storedProxy = makeProxyWithLiteralPlaceholder();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request | string | URL) => {
        const request = input instanceof Request ? input : new Request(String(input));
        const path = new URL(request.url).pathname.replace("/api/proxy/", "");
        calls.push(`${request.method} ${path}`);

        if (request.method === "GET" && path === "proxies") {
          return json({
            data: [storedProxy],
            pagination: { offset: 0, limit: 250, total: 1 },
          });
        }
        if (request.method === "GET" && path === "proxies/p1") {
          return json(storedProxy, 200, '"p1@1"');
        }
        if (request.method === "POST" && path === "plugins/config") {
          const body = (await request.clone().json()) as PluginConfig;
          return json({ ...body, id: body.id ?? "pg-1", created_at: "v1", updated_at: "v1" }, 201);
        }
        if (request.method === "GET" && path === "plugins/config/pg-1") {
          return json(
            {
              id: "pg-1",
              plugin_name: "rate_limiting",
              scope: "proxy_group",
              config: {},
              enabled: true,
              created_at: "v1",
              updated_at: "v1",
            },
            200,
            '"pg-1@1"',
          );
        }
        if (request.method === "PUT" && path === "proxies/p1") {
          const body = (await request.clone().json()) as Partial<Proxy>;
          storedProxy = { ...storedProxy, ...body, updated_at: "v2" };
          return json(storedProxy, 200, '"p1@2"');
        }
        if (request.method === "DELETE" && path === "plugins/config/pg-1") {
          return new Response(null, { status: 204 });
        }
        return json({ error: `unexpected ${request.method} ${path}` }, 500);
      }),
    );

    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  async function mountCreateMutation() {
    let trigger!: ReturnType<typeof useCreatePluginWithMembership>["mutateAsync"];
    function Harness() {
      const mutation = useCreatePluginWithMembership();
      trigger = mutation.mutateAsync;
      return null;
    }
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    return trigger;
  }

  it("passes admin role so proxy_group create attaches to a proxy carrying literal [REDACTED]", async () => {
    session.role = "admin";
    const mutateAsync = await mountCreateMutation();

    const created = await mutateAsync({
      data: {
        id: "pg-1",
        plugin_name: "rate_limiting",
        scope: "proxy_group",
        config: {},
        enabled: true,
      },
      proxyIds: ["p1"],
    });

    expect(created.id).toBe("pg-1");
    expect(calls).toContain("PUT proxies/p1");
    expect(storedProxy.plugins).toEqual([{ plugin_config_id: "pg-1" }]);
  });

  it("still blocks operator proxy_group create from writing back a masked proxy secret", async () => {
    session.role = "operator";
    const mutateAsync = await mountCreateMutation();

    const error = await mutateAsync({
      data: {
        id: "pg-1",
        plugin_name: "rate_limiting",
        scope: "proxy_group",
        config: {},
        enabled: true,
      },
      proxyIds: ["p1"],
    }).then(() => null, (caught: unknown) => caught);

    expect(error).toBeInstanceOf(PluginMembershipError);
    expect((error as PluginMembershipError).cause).toBeInstanceOf(MaskedSecretWriteError);
    expect(calls).not.toContain("PUT proxies/p1");
  });
});
