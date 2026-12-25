import { useState } from "react";

const LOCAL_PAGE_SIZE = 50;

/**
 * One page of a complete list that is already in memory, so a long result
 * mounts a bounded number of rows. `controls` goes to `LocalPagination`;
 * `total` is always the whole list.
 *
 * When a `complete` list is shorter than the page the operator was on, its
 * last page becomes the current one, and stays so if the list grows again.
 * While the result is loading or unknown the caller passes `complete` false
 * and whatever rows it has: that says nothing about the page, which is kept.
 */
export function useLocalPage<T>(
  items: readonly T[],
  complete: boolean,
  limit = LOCAL_PAGE_SIZE,
) {
  const [requested, setRequested] = useState(0);
  const total = items.length;
  const lastOffset = Math.max(0, Math.ceil(total / limit) - 1) * limit;
  const offset = Math.min(requested, lastOffset);
  if (complete && requested !== offset) setRequested(offset);

  return {
    rows: items.slice(offset, offset + limit),
    controls: {
      offset,
      limit,
      total,
      onChange: (next: { offset: number }) => setRequested(next.offset),
    },
  };
}
