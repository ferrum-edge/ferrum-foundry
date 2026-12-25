import type { PaginatedResponse } from "./types";

export const ALL_PAGE_SIZE = 250;

/**
 * Page size of the namespace registry list: the most names Edge and the BFF
 * return in one page. For a namespace-scoped session the BFF scans the
 * registry from the start for every page it is asked for
 * (`server/namespace-registry.ts`), so smaller pages repeat that scan. Rows
 * here are bare names, so a full page stays small.
 */
export const NAMESPACE_PAGE_SIZE = 1_000;

/**
 * How many records an ordinary list view will traverse before it stops and
 * says so.
 *
 * Foundry reads these collections with `offset` and `limit` only; the paired
 * gateway's search, id and revision parameters are not used yet (see
 * `docs/data-loading.md`). For a view that needs a derived number over a whole
 * collection, the only honest options are therefore "traverse it" or "say you
 * did not". This budget picks the point where a summary column switches from
 * the first to the second. It is not a cap on correctness-critical reads: a view whose answer
 * is an authorization conclusion traverses the collection completely or
 * reports unknown, never a partial graph.
 */
export const SUMMARY_SCAN_BUDGET = 2_000;

export interface CollectOptions<T> {
  pageSize?: number;
  /**
   * Stop after this many records. The result is then reported as incomplete
   * rather than returned as if it were the whole collection.
   */
  budget?: number;
  /**
   * When the first page reports a total above `budget`, stop there and return
   * no items (`complete: false`, with the reported total), even if that page
   * holds the whole collection. For a caller that discards every row of an
   * incomplete result. The first page is still validated like any other.
   */
  skipOverBudget?: boolean;
  /** Abort in-flight and pending pages; the returned promise rejects. */
  signal?: AbortSignal;
  /**
   * Stable identity of a record. When given, a traversal that observes the
   * same identity twice is rejected: offset pages over a collection that
   * changed under the traversal (a delete plus an earlier-sorting insert
   * keeps the total equal) can repeat a boundary row and omit another while
   * still returning exactly `total` rows, so counts alone cannot establish
   * completeness. Correctness-critical callers must supply this.
   */
  identity?: (item: T) => string;
}

export interface BoundedCollection<T> {
  readonly items: T[];
  /** The collection size the gateway reported. */
  readonly total: number;
  /** True only when `items` is the entire collection. */
  readonly complete: boolean;
}

type PageFetcher<T> = (
  offset: number,
  limit: number,
  signal?: AbortSignal,
) => Promise<PaginatedResponse<T>>;

/**
 * Walk a collection page by page, stopping at `budget` records.
 *
 * Pages are fetched sequentially and each offset is derived from the number of
 * records the previous page actually returned. That is deliberate and is why
 * this is not parallelised: computing offsets ahead of time would assume every
 * page except the last returns exactly `limit` records, and a gateway that
 * returned a short page would silently drop or duplicate records. The existing
 * fail-closed consistency checks — non-advancing pages, a shifting total, an
 * over-long response — are kept for the same reason.
 *
 * A concurrent insert or delete that changes the observed total still aborts
 * the traversal. That is a bounded, explicit failure the caller renders as a
 * read error; it is not a silent truncation and it is not an endless restart.
 */
export async function collectBoundedPages<T>(
  fetchPage: PageFetcher<T>,
  options: CollectOptions<T> = {},
): Promise<BoundedCollection<T>> {
  const pageSize = options.pageSize ?? ALL_PAGE_SIZE;
  const budget = options.budget ?? Number.POSITIVE_INFINITY;

  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new Error("pageSize must be a positive safe integer");
  }
  if (budget !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(budget) || budget < 1)) {
    throw new Error("budget must be a positive safe integer");
  }

  const items: T[] = [];
  const seenIdentities = options.identity ? new Set<string>() : undefined;
  let offset = 0;
  let expectedTotal: number | undefined;

  for (;;) {
    options.signal?.throwIfAborted();
    const page = await fetchPage(offset, pageSize, options.signal);
    options.signal?.throwIfAborted();
    // A body without the envelope (a bare array, say) is malformed, not a
    // complete collection.
    const pagination = page?.pagination;

    if (
      !pagination ||
      !Array.isArray(page.data) ||
      !Number.isSafeInteger(pagination.total) ||
      pagination.total < 0 ||
      !Number.isSafeInteger(pagination.offset) ||
      pagination.offset !== offset
    ) {
      throw new Error("Gateway returned inconsistent pagination metadata");
    }

    if (expectedTotal === undefined) {
      expectedTotal = pagination.total;
    } else if (pagination.total !== expectedTotal) {
      throw new Error("Gateway changed pagination total while collecting pages");
    }
    if (seenIdentities && options.identity) {
      for (const item of page.data) {
        const id = options.identity(item);
        if (seenIdentities.has(id)) {
          throw new Error(
            'Gateway returned a repeated resource while collecting pages; the collection changed during traversal',
          );
        }
        seenIdentities.add(id);
      }
    }
    items.push(...page.data);

    if (items.length > expectedTotal) {
      throw new Error("Gateway returned more resources than its pagination total");
    }
    if (page.data.length === 0 && items.length < expectedTotal) {
      throw new Error("Gateway pagination stopped advancing before completion");
    }

    // The total never changes during a traversal, so only page one gets here.
    if (options.skipOverBudget && expectedTotal > budget) {
      return { items: [], total: expectedTotal, complete: false };
    }

    if (items.length === expectedTotal) {
      return { items, total: expectedTotal, complete: true };
    }

    if (items.length >= budget) {
      return { items, total: expectedTotal, complete: false };
    }

    offset += page.data.length;
  }
}

/**
 * Fetch a collection to completion.
 *
 * Reserved for operations whose answer is wrong if it is partial — an
 * effective-policy graph, a membership set, an export. Ordinary list and
 * detail navigation should use `collectBoundedPages` with a budget and render
 * an explicit incomplete state instead.
 */
export async function collectAllPages<T>(
  fetchPage: PageFetcher<T>,
  pageSize = ALL_PAGE_SIZE,
  signal?: AbortSignal,
  identity?: (item: T) => string,
): Promise<T[]> {
  const collected = await collectBoundedPages(fetchPage, { pageSize, signal, identity });
  return collected.items;
}
