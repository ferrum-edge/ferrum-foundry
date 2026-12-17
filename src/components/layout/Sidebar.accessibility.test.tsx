import { act, useRef, useState } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { button, createHarness, stubMobileViewport } from "@/test/__tests__/harness";
import { Sidebar } from "./Sidebar";

const { auth } = vi.hoisted(() => ({
  auth: { principal: null as { namespaces?: string[] } | null },
}));
vi.mock("@/stores/auth", () => ({ useAuth: () => ({ principal: auth.principal }) }));

let ui: ReturnType<typeof createHarness>;

function SidebarHarness() {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={open}
        aria-controls="mobile-sidebar-dialog"
        onClick={() => setOpen(!open)}
      >Toggle sidebar</button>
      <button type="button">Background control</button>
      <Sidebar open={open} onClose={() => setOpen(false)} triggerRef={toggleRef} />
    </>
  );
}

beforeEach(() => { auth.principal = null; ui = createHarness(); });
afterEach(async () => {
  await ui.dispose();
  vi.unstubAllGlobals();
});

async function mount() {
  const root = createRootRoute({ component: SidebarHarness });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  await ui.render(<RouterProvider router={router} />);
}

describe("mobile sidebar keyboard behavior", () => {
  // Radix restores focus from a zero-delay timer after the dialog unmounts,
  // so the dialog can be gone before focus is back on the toggle (#800). The
  // "late" case runs that timer 30 ms late, as on a busy CI worker, so an
  // assertion that does not wait for the focus fails every time.
  it.each([
    ["promptly", 0],
    ["late", 30],
  ])("contains focus while open and returns it to the toggle after Escape (restored %s)", async (_when, lateMs) => {
    stubMobileViewport();
    await mount();
    const toggle = button("Toggle sidebar");
    await act(async () => {
      toggle.focus();
      toggle.click();
    });

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(dialog?.querySelector("button"));

    await act(async () => {
      dialog?.querySelector("a")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      );
      button("Background control").focus();
    });
    expect(dialog?.contains(document.activeElement)).toBe(true);

    const realSetTimeout = globalThis.setTimeout;
    const delayed = lateMs > 0
      ? vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        handler: () => void, ms?: number, ...args: unknown[]
      ) => realSetTimeout(handler, ms || lateMs, ...args)) as typeof setTimeout)
      : undefined;
    try {
      await act(async () => {
        dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
    } finally {
      delayed?.mockRestore();
    }
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await vi.waitFor(() => expect(document.activeElement).toBe(toggle));
  });

  it("hides fleet-wide navigation from namespace-scoped principals", async () => {
    auth.principal = { namespaces: ["tenant-a"] };
    await mount();

    const links = [...document.querySelectorAll("#desktop-sidebar a")]
      .map((link) => link.textContent?.trim());
    expect(links).not.toContain("Dashboard");
    expect(links).not.toContain("Metrics");
    expect(links).not.toContain("TLS");
    expect(links).not.toContain("Cluster");
    expect(links).toContain("Health");
    expect(links).toContain("Audit Log");
    // Mesh keeps its namespace-scoped Trust tab.
    expect(links).toContain("Mesh");
  });
});
