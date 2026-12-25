import { describe, expect, it, vi } from "vitest";
import { collectAllPages, collectBoundedPages } from "./pagination";

describe("collectAllPages", () => {
  it("walks every page using the number of returned records", async () => {
    const fetchPage = vi.fn(async (offset: number, limit: number) => ({
      data: Array.from(
        { length: Math.min(limit, 5 - offset) },
        (_, index) => offset + index,
      ),
      pagination: { offset, limit, total: 5 },
    }));

    await expect(collectAllPages(fetchPage, 2)).resolves.toEqual([0, 1, 2, 3, 4]);
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it("rejects a page that stops advancing before total", async () => {
    await expect(collectAllPages(async (offset) => ({
      data: [],
      pagination: { offset, limit: 10, total: 1 },
    }))).rejects.toThrow("stopped advancing");
  });

  it("rejects inconsistent offsets", async () => {
    await expect(collectAllPages(async () => ({
      data: [1],
      pagination: { offset: 4, limit: 10, total: 1 },
    }))).rejects.toThrow("inconsistent pagination");
  });

  it("rejects a page without the paginated envelope", async () => {
    await expect(collectAllPages(async () => ["a"] as never)).rejects.toThrow(
      "inconsistent pagination",
    );
    await expect(collectAllPages(async () => ({
      data: undefined as unknown as number[],
      pagination: { offset: 0, limit: 10, total: 1 },
    }))).rejects.toThrow("inconsistent pagination");
  });

  it("rejects a total that changes between pages", async () => {
    await expect(
      collectAllPages(
        async (offset) => ({
          data: [offset],
          pagination: { offset, limit: 1, total: offset === 0 ? 2 : 3 },
        }),
        1,
      ),
    ).rejects.toThrow("changed pagination total");
  });

  it("rejects a repeated identity from an equal-total concurrent change", async () => {
    // Page 1 is [a, b]; a delete plus an earlier-sorting insert then keeps
    // the total at 4 while page 2 repeats b and omits the new row. Counts
    // alone would call this complete.
    const pages = new Map([
      [0, [{ id: "a" }, { id: "b" }]],
      [2, [{ id: "b" }, { id: "d" }]],
    ]);
    await expect(
      collectAllPages(
        async (offset, limit) => ({
          data: pages.get(offset) ?? [],
          pagination: { offset, limit, total: 4 },
        }),
        2,
        undefined,
        (item) => item.id,
      ),
    ).rejects.toThrow("repeated resource");
  });

  it("rejects an invalid caller page size", async () => {
    await expect(collectAllPages(async () => ({
      data: [],
      pagination: { offset: 0, limit: 0, total: 0 },
    }), 0)).rejects.toThrow("positive safe integer");
  });
});

describe("collectBoundedPages", () => {
  const gateway = (total: number) =>
    vi.fn(async (offset: number, limit: number) => ({
      data: Array.from(
        { length: Math.max(0, Math.min(limit, total - offset)) },
        (_, index) => offset + index,
      ),
      pagination: { offset, limit, total },
    }));

  it("reports a whole collection as complete", async () => {
    const fetchPage = gateway(5);
    await expect(collectBoundedPages(fetchPage, { pageSize: 2, budget: 100 })).resolves.toEqual({
      items: [0, 1, 2, 3, 4],
      total: 5,
      complete: true,
    });
  });

  it("stops at the budget and says the traversal is incomplete", async () => {
    const fetchPage = gateway(1_000);
    const collected = await collectBoundedPages(fetchPage, { pageSize: 100, budget: 250 });

    expect(collected.complete).toBe(false);
    expect(collected.total).toBe(1_000);
    expect(collected.items).toHaveLength(300);
    // Three pages, then it stops. Not ten.
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it.each([251, 1_000])("skips a collection of %i rows after one page when asked to", async (total) => {
    const fetchPage = gateway(total);
    await expect(
      collectBoundedPages(fetchPage, { pageSize: 100, budget: 250, skipOverBudget: true }),
    ).resolves.toEqual({ items: [], total, complete: false });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it.each([[249, 3], [250, 3]])(
    "still reads all %i rows within the budget when asked to skip larger ones",
    async (total, requests) => {
      const fetchPage = gateway(total);
      const collected = await collectBoundedPages(fetchPage, {
        pageSize: 100,
        budget: 250,
        skipOverBudget: true,
      });
      expect(collected.complete).toBe(true);
      expect(collected.items).toHaveLength(total);
      expect(fetchPage).toHaveBeenCalledTimes(requests);
    },
  );

  it("skips a collection over the budget even when one page holds all of it", async () => {
    const fetchPage = gateway(150);
    await expect(
      collectBoundedPages(fetchPage, { pageSize: 250, budget: 100, skipOverBudget: true }),
    ).resolves.toEqual({ items: [], total: 150, complete: false });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("skips on the reported total even when the first page is short", async () => {
    const fetchPage = vi.fn(async (offset: number, limit: number) => ({
      data: [offset],
      pagination: { offset, limit, total: 251 },
    }));
    await expect(
      collectBoundedPages(fetchPage, { pageSize: 100, budget: 250, skipOverBudget: true }),
    ).resolves.toEqual({ items: [], total: 251, complete: false });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("validates the first page before skipping", async () => {
    const skip = (page: unknown) =>
      collectBoundedPages(async () => page as never, {
        pageSize: 2,
        budget: 2,
        skipOverBudget: true,
        identity: (item: string) => item,
      });
    await expect(skip({ data: ["a"], pagination: { offset: 1, limit: 2, total: 9 } }))
      .rejects.toThrow("inconsistent pagination");
    await expect(skip({ pagination: { offset: 0, limit: 2, total: 9 } }))
      .rejects.toThrow("inconsistent pagination");
    await expect(skip({ data: ["a", "a"], pagination: { offset: 0, limit: 2, total: 9 } }))
      .rejects.toThrow("repeated resource");
    await expect(skip({ data: [], pagination: { offset: 0, limit: 2, total: 9 } }))
      .rejects.toThrow("stopped advancing");
  });

  it("never reports a partial traversal as complete", async () => {
    const collected = await collectBoundedPages(gateway(10), { pageSize: 4, budget: 4 });
    expect(collected.items.length).toBeLessThan(collected.total);
    expect(collected.complete).toBe(false);
  });

  it("abandons the remaining pages when the caller aborts", async () => {
    const controller = new AbortController();
    const fetchPage = vi.fn(async (offset: number, limit: number) => {
      if (offset > 0) controller.abort();
      return {
        data: Array.from({ length: limit }, (_, index) => offset + index),
        pagination: { offset, limit, total: 1_000 },
      };
    });

    await expect(
      collectBoundedPages(fetchPage, { pageSize: 10, signal: controller.signal }),
    ).rejects.toThrow();
    // The page that aborted, and nothing after it.
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("rejects an over-budget first page that arrives after the caller aborts", async () => {
    const controller = new AbortController();
    const fetchPage = vi.fn(async (offset: number, limit: number) => {
      controller.abort();
      return {
        data: Array.from({ length: limit }, (_, index) => offset + index),
        pagination: { offset, limit, total: 1_000 },
      };
    });

    await expect(
      collectBoundedPages(fetchPage, {
        pageSize: 10,
        budget: 100,
        skipOverBudget: true,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("passes the signal down so an in-flight page can be cancelled too", async () => {
    const controller = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    await collectBoundedPages(
      async (offset, limit, signal) => {
        seen.push(signal);
        return { data: [offset], pagination: { offset, limit, total: 1 } };
      },
      { pageSize: 1, signal: controller.signal },
    );
    expect(seen).toEqual([controller.signal]);
  });

  it("rejects a budget that is not a positive integer", async () => {
    await expect(
      collectBoundedPages(gateway(1), { budget: 0 }),
    ).rejects.toThrow("positive safe integer");
  });

  it("still refuses to mix a changed collection total", async () => {
    await expect(
      collectBoundedPages(
        async (offset, limit) => ({
          data: [offset],
          pagination: { offset, limit, total: offset === 0 ? 5 : 6 },
        }),
        { pageSize: 1, budget: 100 },
      ),
    ).rejects.toThrow("changed pagination total");
  });
});
