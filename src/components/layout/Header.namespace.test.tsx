import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NamespaceProvider, NAMESPACE_STORAGE_KEY, useNamespace } from "@/stores/namespace";
import { Header } from "./Header";

const { list, getHealth, auth } = vi.hoisted(() => ({
  list: vi.fn(),
  getHealth: vi.fn(),
  auth: { principal: { namespaces: undefined as string[] | undefined } },
}));
vi.mock("@/api/namespaces", () => ({ list }));
vi.mock("@/api/metrics", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/api/metrics")>(),
  getHealth,
}));
vi.mock("@/stores/auth", () => ({ useAuth: () => ({ ...auth, logout: vi.fn() }) }));
vi.mock("@/stores/theme", () => ({
  useTheme: () => ({ theme: "dark", toggleTheme: vi.fn() }),
}));
vi.mock("@/hooks/useBffHealth", () => ({
  useBffReadiness: () => ({ data: { status: "ready" } }),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let current: ReturnType<typeof useNamespace>;
// A selection that keeps switching would loop synchronously inside `act`;
// failing here turns that into a test failure instead of a hang.
let switches = 0;
function Probe() {
  const value = useNamespace();
  useEffect(() => { current = value; });
  useEffect(() => {
    switches += 1;
    if (switches > 20) throw new Error("the namespace selection keeps switching");
  }, [value.scope.namespace]);
  return <span data-testid="scope">{value.scope.namespace}</span>;
}
let client: QueryClient;
let root: Root;
let host: HTMLDivElement;
async function mount() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NamespaceProvider>
          <Header onToggleSidebar={() => {}} />
          <Probe />
        </NamespaceProvider>
      </QueryClientProvider>,
    );
  });
}
function combobox(): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>('[role="combobox"]')!;
}
async function waitFor(assertion: () => void) {
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assertion();
  });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  switches = 0;
  list.mockReset();
  getHealth.mockReset();
  getHealth.mockResolvedValue({ status: "ok", mode: "database" });
  auth.principal.namespaces = undefined;
  localStorage.setItem(NAMESPACE_STORAGE_KEY, "retired");
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  localStorage.removeItem(NAMESPACE_STORAGE_KEY);
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

describe("Header namespace registry reconciliation", () => {
  it("retains the pending selection then persists the first available namespace", async () => {
    let resolve!: (names: string[]) => void;
    list.mockImplementation(() => new Promise<string[]>((done) => { resolve = done; }));
    await mount();
    expect(combobox().textContent).toContain("retired");
    expect(current.scope.namespace).toBe("retired");
    await act(async () => { resolve(["active", "other"]); });
    await waitFor(() => expect(current.scope.namespace).toBe("active"));
    expect(combobox().textContent).toContain("active");
    expect(localStorage.getItem(NAMESPACE_STORAGE_KEY)).toBe("active");
    expect(list).toHaveBeenCalledWith(
      { namespace: "retired", deferQueryErrors: true },
      expect.any(AbortSignal),
    );
  });

  it("chooses a grant-allowed namespace instead of the first global registry name", async () => {
    auth.principal.namespaces = ["retired", "allowed"];
    list.mockResolvedValue(["ungranted", "allowed"]);
    await mount();
    await waitFor(() => expect(current.scope.namespace).toBe("allowed"));
    expect(localStorage.getItem(NAMESPACE_STORAGE_KEY)).toBe("allowed");
  });

  it("reconciles a later successful refresh after a rename or deletion", async () => {
    list.mockResolvedValue(["retired", "other"]);
    await mount();
    await waitFor(() => expect(client.getQueryState(["namespaces"])?.status).toBe("success"));
    expect(current.scope.namespace).toBe("retired");
    list.mockResolvedValue(["renamed", "other"]);
    await act(async () => { await client.refetchQueries({ queryKey: ["namespaces"] }); });
    await waitFor(() => expect(current.scope.namespace).toBe("renamed"));
    expect(localStorage.getItem(NAMESPACE_STORAGE_KEY)).toBe("renamed");
  });

  it("keeps the current binding when the registry is unavailable", async () => {
    list.mockRejectedValue(new Error("registry unavailable"));
    await mount();
    await waitFor(() => expect(client.getQueryState(["namespaces"])?.status).toBe("error"));
    expect(current.scope.namespace).toBe("retired");
    expect(combobox().textContent).toContain("retired");
  });

  it("shows an empty registry without inventing a selectable namespace", async () => {
    list.mockResolvedValue([]);
    await mount();
    await waitFor(() => expect(combobox().disabled).toBe(true));
    expect(combobox().textContent).toContain("No namespaces available");
    expect(combobox().getAttribute("title")).toBe("No namespaces available");
    expect(combobox().textContent).not.toContain("retired");
    expect(localStorage.getItem(NAMESPACE_STORAGE_KEY)).toBe("retired");
  });

  describe("an empty registry on a gateway that names the namespace it serves (#827)", () => {
    const serving = (active: string | null) => ({
      status: "ok", mode: "mesh",
      namespace: { active, serving_scope: "single-namespace-data-plane", data_plane_single_namespace: true },
    });

    it("selects the served namespace for an unrestricted session", async () => {
      list.mockResolvedValue([]);
      getHealth.mockResolvedValue(serving("serving-tenant"));
      await mount();
      await waitFor(() => expect(current.scope.namespace).toBe("serving-tenant"));
      expect(combobox().disabled).toBe(false);
      expect(combobox().textContent).toContain("serving-tenant");
      expect(combobox().textContent).not.toContain("No namespaces available");
      expect(localStorage.getItem(NAMESPACE_STORAGE_KEY)).toBe("serving-tenant");
    });

    it("selects it for a session granted that namespace", async () => {
      // The provider first binds the first grant, `other`; the header then
      // moves it to the served namespace.
      auth.principal.namespaces = ["other", "serving-tenant"];
      list.mockResolvedValue([]);
      getHealth.mockResolvedValue(serving("serving-tenant"));
      await mount();
      await waitFor(() => expect(current.scope.namespace).toBe("serving-tenant"));
      expect(list).toHaveBeenCalledWith(
        { namespace: "other", deferQueryErrors: true },
        expect.any(AbortSignal),
      );
    });

    it("keeps a namespace entered by hand after adopting the served one", async () => {
      list.mockResolvedValue([]);
      getHealth.mockResolvedValue(serving("serving-tenant"));
      await mount();
      await waitFor(() => expect(current.scope.namespace).toBe("serving-tenant"));
      await act(async () => current.setNamespace("manual"));
      await act(async () => { await client.refetchQueries(); });
      await waitFor(() => expect(getHealth).toHaveBeenCalledWith(expect.objectContaining({ namespace: "manual" })));
      expect(current.scope.namespace).toBe("manual");
      expect(combobox().textContent).toContain("manual");
      expect(combobox().disabled).toBe(false);
    });

    it("does not alternate between served namespaces cached under different selections", async () => {
      // Health read under each selection names a different served namespace,
      // as cached snapshots from before and after a gateway restart can.
      const servedUnder: Record<string, string> = { retired: "tenant-a", "tenant-a": "tenant-b", "tenant-b": "tenant-a" };
      list.mockResolvedValue([]);
      getHealth.mockImplementation(async ({ namespace }: { namespace: string }) => serving(servedUnder[namespace]));
      await mount();
      await waitFor(() => expect(current.scope.namespace).toBe("tenant-b"));
      for (let tick = 0; tick < 5; tick += 1) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      }
      expect(current.scope.namespace).toBe("tenant-b");
      expect(getHealth.mock.calls.filter(([scope]) => scope.namespace === "tenant-b")).toHaveLength(1);
    });

    it("does not offer it while the registry read has failed", async () => {
      list.mockRejectedValue(new Error("registry unavailable"));
      getHealth.mockResolvedValue(serving("serving-tenant"));
      await mount();
      await waitFor(() => expect(client.getQueryState(["namespaces"])?.status).toBe("error"));
      await waitFor(() => expect(client.getQueryState(["health", "retired"])?.status).toBe("success"));
      const trigger = combobox();
      await act(async () => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
      const options = [...document.querySelectorAll('[role="option"]')].map((entry) => entry.textContent);
      expect(options).toEqual(["retired"]);
      expect(current.scope.namespace).toBe("retired");
    });

    it("does not offer it to a session without a grant for it", async () => {
      auth.principal.namespaces = ["retired"];
      list.mockResolvedValue([]);
      getHealth.mockResolvedValue(serving("serving-tenant"));
      await mount();
      await waitFor(() => expect(getHealth).toHaveBeenCalled());
      await waitFor(() => expect(combobox().disabled).toBe(true));
      expect(combobox().textContent).toContain("No namespaces available");
      expect(current.scope.namespace).toBe("retired");
    });

    it("keeps the empty state when the gateway serves no namespace", async () => {
      list.mockResolvedValue([]);
      getHealth.mockResolvedValue(serving(null));
      await mount();
      await waitFor(() => expect(getHealth).toHaveBeenCalled());
      await waitFor(() => expect(combobox().disabled).toBe(true));
      expect(current.scope.namespace).toBe("retired");
    });

    it("keeps the empty state when health cannot be read", async () => {
      list.mockResolvedValue([]);
      getHealth.mockRejectedValue(new Error("health unavailable"));
      await mount();
      await waitFor(() => expect(client.getQueryState(["health", "retired"])?.status).toBe("error"));
      expect(combobox().disabled).toBe(true);
      expect(current.scope.namespace).toBe("retired");
    });

    it("prefers a listed registry over the served namespace", async () => {
      list.mockResolvedValue(["listed"]);
      getHealth.mockResolvedValue(serving("serving-tenant"));
      await mount();
      await waitFor(() => expect(current.scope.namespace).toBe("listed"));
      await waitFor(() => expect(getHealth).toHaveBeenCalled());
      expect(combobox().textContent).not.toContain("serving-tenant");
    });
  });

  // jsdom has no layout engine. These assertions protect the responsive
  // container contract; they do not claim pixel visibility at 390px.
  it("keeps the full namespace on the trigger and in the open listbox", async () => {
    const name = "ferrum-foundry-demo";
    localStorage.setItem(NAMESPACE_STORAGE_KEY, name);
    list.mockResolvedValue([name]);
    await mount();
    await waitFor(() => expect(combobox().textContent).toContain(name));
    const trigger = combobox();
    expect(trigger.getAttribute("title")).toBe(name);
    const shell = trigger.closest("[class*='max-w-36']");
    expect(shell?.classList.contains("min-w-0")).toBe(true);
    expect(shell?.classList.contains("max-w-36")).toBe(true);
    expect(trigger.classList.contains("max-w-full")).toBe(true);
    expect(trigger.querySelector(".truncate")).not.toBeNull();
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
    const option = document.querySelector('[role="option"]');
    expect(option?.textContent).toContain(name);
    expect(option?.getAttribute("title")).toBe(name);
  });
});
