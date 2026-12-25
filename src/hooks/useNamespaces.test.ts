import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, settle, stubFetch } from "@/test/__tests__/harness";
import { reconcileNamespaceCache, useNamespaces } from "./useNamespaces";

vi.mock("@/stores/namespace", () => ({
  useNamespace: () => ({ scope: { namespace: "ferrum" } }),
}));

describe("useNamespaces", () => {
  it("abandons the remaining pages once nothing displays the list", async () => {
    let answer: (response: Response) => void = () => {};
    const fetchMock = stubFetch(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const Probe = () => {
      useNamespaces();
      return null;
    };
    const harness = createHarness();
    try {
      await harness.render(createElement(Probe));
      await settle(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await harness.dispose();
      answer(Response.json({ data: ["a"], pagination: { offset: 0, limit: 1000, total: 2 } }));
      // Long enough for an uncancelled traversal to ask for its second page.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * Regression coverage for the rename/delete cache path: a retired namespace
 * name must be dropped from the cache, never invalidated. Invalidating it
 * refetches `GET /namespaces/{old}` — which the gateway no longer resolves —
 * and pops a spurious 404 on top of an otherwise successful mutation.
 */
describe("reconcileNamespaceCache", () => {
  let qc: QueryClient;

  const seed = (names: string[]) => {
    qc.setQueryData(["namespaces"], names);
    for (const name of names) {
      qc.setQueryData(["namespace", name], {
        name,
        created_at: "2026-08-24T00:00:00Z",
        updated_at: "2026-08-24T00:00:00Z",
      });
    }
  };

  const detailKeys = () =>
    qc
      .getQueryCache()
      .findAll({ queryKey: ["namespace"] })
      .map((query) => query.queryKey[1] as string)
      .sort();

  beforeEach(() => {
    qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  });

  it("drops the old detail entry on a rename", () => {
    seed(["ferrum", "production"]);

    reconcileNamespaceCache(qc, "production", "production-eu");

    expect(detailKeys()).toEqual(["ferrum"]);
    expect(qc.getQueryData(["namespace", "production"])).toBeUndefined();
  });

  it("drops the detail entry on a delete", () => {
    seed(["ferrum", "staging"]);

    reconcileNamespaceCache(qc, "staging", null);

    expect(detailKeys()).toEqual(["ferrum"]);
    expect(qc.getQueryData(["namespace", "staging"])).toBeUndefined();
  });

  it("retires every resource cached under a deleted or renamed-away namespace", () => {
    for (const retired of [null, "staging-eu"]) {
      qc.clear();
      seed(["ferrum", "staging"]);
      for (const kind of ["proxy", "upstream", "consumer", "pluginConfig", "apiSpecDocument"]) {
        qc.setQueryData([kind, "staging", "starter-keyauth"], { id: "starter-keyauth" });
        qc.setQueryData([kind, "ferrum", "starter-keyauth"], { id: "starter-keyauth" });
      }
      qc.setQueryData(["proxies", "staging", { offset: 0, limit: 25 }], { data: [] });

      reconcileNamespaceCache(qc, "staging", retired);

      for (const kind of ["proxy", "upstream", "consumer", "pluginConfig", "apiSpecDocument"]) {
        expect(qc.getQueryData([kind, "staging", "starter-keyauth"]), `${kind} ${retired}`)
          .toBeUndefined();
        expect(qc.getQueryData([kind, "ferrum", "starter-keyauth"])).toBeDefined();
      }
      expect(qc.getQueryData(["proxies", "staging", { offset: 0, limit: 25 }])).toBeUndefined();
      expect(qc.getQueryData(["namespaces"])).toBeDefined();
    }
  });

  it("keeps and invalidates the detail entry on a description-only update", () => {
    seed(["ferrum", "staging"]);

    reconcileNamespaceCache(qc, "staging", "staging");

    // The name still resolves, so the entry survives — marked stale, not removed.
    expect(detailKeys()).toEqual(["ferrum", "staging"]);
    expect(qc.getQueryState(["namespace", "staging"])?.isInvalidated).toBe(true);
  });

  it("never touches sibling namespaces' detail entries", () => {
    seed(["ferrum", "staging", "production"]);

    reconcileNamespaceCache(qc, "production", "production-eu");

    expect(qc.getQueryState(["namespace", "ferrum"])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(["namespace", "staging"])?.isInvalidated).toBe(false);
  });

  it("always invalidates the namespace list", () => {
    seed(["ferrum"]);

    reconcileNamespaceCache(qc, "ferrum", "ferrum");

    expect(qc.getQueryState(["namespaces"])?.isInvalidated).toBe(true);
  });

  it("invalidates the list even when the namespace was deleted", () => {
    seed(["ferrum", "staging"]);

    reconcileNamespaceCache(qc, "staging", null);

    expect(qc.getQueryState(["namespaces"])?.isInvalidated).toBe(true);
  });
});
