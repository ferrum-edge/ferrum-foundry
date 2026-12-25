import { useState } from "react";

const LOCAL_PAGE_SIZE = 50;

/**
 * One page of a complete list that is already in memory, so a long result
 * mounts a bounded number of rows. The result spreads into
 * `PaginationControls`; `total` is always the whole list. When the list gets
 * shorter than the page the operator was on, its last page is shown.
 */
export function useLocalPage<T>(items: readonly T[], limit = LOCAL_PAGE_SIZE) {
  const [requested, setRequested] = useState(0);
  const total = items.length;
  const lastOffset = Math.max(0, Math.ceil(total / limit) - 1) * limit;
  const offset = Math.min(requested, lastOffset);

  return {
    rows: items.slice(offset, offset + limit),
    /** Whether there is more than one page to move between. */
    paged: total > limit,
    controls: {
      offset,
      limit,
      total,
      onChange: (next: { offset: number }) => setRequested(next.offset),
    },
  };
}
