import { act, type ReactElement } from "react";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Consumer, PluginConfig, Proxy } from "@/api/types";
import { button, click, createHarness, selectTab, settle, stubFetch } from "@/test/__tests__/harness";
import ProxyDetailPage from "./proxies/$proxyId";
import ConsumerDetailPage from "./consumers/$consumerId";

vi.mock("@/stores/namespace", () => ({
  useNamespace: () => ({ scope: { namespace: "tenant-a" } }),
}));

const at = "2026-09-01T00:00:00Z";
const proxyAt = (index: number): Proxy => ({
  id: `p-${index}`, name: `Proxy ${index}`, listen_path: `/p/${index}`, hosts: [],
  backend_scheme: "http", backend_host: "backend.example.test", backend_port: 8080,
  strip_listen_path: false, preserve_host_header: false,
  backend_connect_timeout_ms: 5000, backend_read_timeout_ms: 5000,
  backend_write_timeout_ms: 5000, backend_tls_verify_server_cert: true,
  auth_mode: "single", frontend_tls: false, passthrough: false,
  udp_idle_timeout_seconds: 60, allowed_ws_origins: [], response_body_mode: "stream",
  plugins: [], created_at: at, updated_at: at,
});
const consumerAt = (index: number): Consumer => ({
  id: `c-${index}`, username: `user-${index}`, acl_groups: [],
  credentials: { keyauth: [{ key: "[REDACTED]" }] }, created_at: at, updated_at: at,
});
/** Holds no credential, so no policy result may list it. */
const refused: Consumer = { ...consumerAt(0), id: "c-refused", username: "refused", credentials: {} };
const keyAuth: PluginConfig = {
  id: "global-key-auth", plugin_name: "key_auth", scope: "global",
  enabled: true, config: {}, created_at: at, updated_at: at,
};

interface Surface {
  label: string;
  Page: () => ReactElement;
  path: string;
  entry: string;
  tab: string;
  href: (index: number) => string;
}

const surfaces: Surface[] = [
  { label: "Authorized consumers", Page: ProxyDetailPage, path: "/proxies/$proxyId",
    entry: "/proxies/p-0", tab: "Consumers", href: (index) => `/consumers/c-${index}` },
  { label: "Authorized proxies", Page: ConsumerDetailPage, path: "/consumers/$consumerId",
    entry: "/consumers/c-0", tab: "Matched Proxies (unknown)", href: (index) => `/proxies/p-${index}` },
];

let ui: ReturnType<typeof createHarness>;
let matches: number;
let failing: boolean;

beforeEach(() => {
  ui = createHarness();
  matches = 120;
  failing = false;
  stubFetch((request) => {
    const url = new URL(request.url);
    const path = url.pathname.replace("/api/proxy/", "");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const limit = Number(url.searchParams.get("limit") ?? "250");
    const paged = <T,>(items: T[]) => Response.json({
      data: items.slice(offset, offset + limit),
      pagination: { offset, limit, total: items.length },
    });
    const all = Array.from({ length: matches }, (_, index) => index);
    if (failing && path === "plugins/config") {
      return Response.json({ error: "Unavailable" }, { status: 400 });
    }
    switch (path) {
      case "proxies": return paged(all.map(proxyAt));
      case "consumers": return paged([refused, ...all.map(consumerAt)]);
      case "plugins/config": return paged([keyAuth]);
      case "proxies/p-0": return Response.json(proxyAt(0));
      case "consumers/c-0": return Response.json(consumerAt(0));
      case "api-specs": return Response.json({ items: [], total: 0, limit: 2, offset: 0, next_offset: null });
      default: throw new Error(`Unexpected request: ${path}`);
    }
  });
});

afterEach(async () => {
  await ui.dispose();
  vi.unstubAllGlobals();
});

async function open(surface: Surface) {
  const parent = createRootRoute();
  const route = createRoute({ getParentRoute: () => parent, path: surface.path, component: surface.Page });
  const router = createRouter({
    routeTree: parent.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [surface.entry] }),
  });
  await router.load();
  await ui.render(<RouterProvider router={router} />);
  await settle(() => expect([...ui.host.querySelectorAll('[role="tab"]')]
    .some((tab) => tab.textContent === surface.tab)).toBe(true));
  await selectTab(surface.tab);
}

/** The hrefs of every row link mounted in the result, in order. */
function links(surface: Surface): (string | null)[] {
  return [...(region(surface)?.querySelectorAll("a") ?? [])].map((link) => link.getAttribute("href"));
}

function region(surface: Surface): Element | null {
  return ui.host.querySelector(`[role="region"][aria-label="${surface.label}"]`);
}

/** What the paging status says, for its live region alone. */
function announced(): string {
  return ui.host.querySelector('p[role="status"].sr-only')!.textContent!;
}

async function refresh() {
  await act(async () => { await ui.client.invalidateQueries(); });
}

function expected(surface: Surface, from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, index) => surface.href(from + index));
}

describe("policy results are paged after a complete evaluation (#873)", () => {
  it.each(surfaces)("mounts one page of $label with the full count, in order", async (surface) => {
    await open(surface);
    await settle(() => expect(links(surface)).toEqual(expected(surface, 0, 50)));
    expect(ui.host.textContent).toContain("1–50 of 120");
    expect(ui.host.textContent).toContain("Matching credential for key_auth");
    expect(button("Previous page").disabled).toBe(true);

    await click("Next page");
    expect(links(surface)).toEqual(expected(surface, 50, 100));
    await click("Next page");
    expect(links(surface)).toEqual(expected(surface, 100, 120));
    expect(button("Next page").disabled).toBe(true);
    if (surface.label === "Authorized proxies") {
      expect(ui.host.textContent).toContain("Matched Proxies (120)");
    }
  });

  it.each(surfaces)("falls back to the last page of $label when the page it was on is gone", async (surface) => {
    await open(surface);
    await settle(() => expect(links(surface)).toHaveLength(50));
    await click("Next page");
    await click("Next page");
    matches = 80;
    await refresh();
    await settle(() => expect(links(surface)).toEqual(expected(surface, 50, 80)));
    expect(ui.host.textContent).toContain("51–80 of 80");

    // The page that was corrected stays put when the result grows again.
    matches = 120;
    await refresh();
    await settle(() => expect(ui.host.textContent).toContain("51–100 of 120"));
    expect(links(surface)).toEqual(expected(surface, 50, 100));
    await click("Previous page");
    expect(links(surface)).toEqual(expected(surface, 0, 50));
  });

  it.each(surfaces)("keeps the page of $label while its result is unknown", async (surface) => {
    await open(surface);
    await settle(() => expect(links(surface)).toHaveLength(50));
    await click("Next page");
    failing = true;
    await refresh();
    await settle(() => expect(links(surface)).toEqual([]));
    failing = false;
    await refresh();
    await settle(() => expect(links(surface)).toEqual(expected(surface, 50, 100)));
  });

  it.each(surfaces)("moves focus to $label and announces the range on each page change", async (surface) => {
    await open(surface);
    await settle(() => expect(links(surface)).toHaveLength(50));
    expect(announced()).toBe("");
    for (const [control, range] of [
      ["Next page", "51 to 100 of 120"],
      ["Next page", "101 to 120 of 120"],
      ["Previous page", "51 to 100 of 120"],
    ] as const) {
      await act(async () => button(control).focus());
      await click(control);
      expect(document.activeElement).toBe(region(surface));
      expect(announced()).toBe(`${surface.label}: ${range}`);
    }
  });

  it.each(surfaces)("shows every row of $label without page controls when they fit", async (surface) => {
    matches = 50;
    await open(surface);
    await settle(() => expect(links(surface)).toEqual(expected(surface, 0, 50)));
    expect(ui.host.querySelector('[aria-label="Next page"]')).toBeNull();
  });
});
