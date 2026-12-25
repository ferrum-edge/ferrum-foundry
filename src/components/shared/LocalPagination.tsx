import { useState, type RefObject } from "react";
import { PaginationControls, type PaginationControlsProps } from "./PaginationControls";

interface LocalPaginationProps extends PaginationControlsProps {
  /** What the pages hold, as the results region is labelled. */
  label: string;
  /** The results region (`ResourceGrid`'s `regionRef`), above these controls. */
  regionRef: RefObject<HTMLElement | null>;
}

/**
 * Page controls below a result that is paged in place. Moving to another page
 * takes focus back up to the results, since the new rows come before the
 * controls and the button just used may now be disabled, and announces the
 * range shown. Shows no controls when everything fits on one page.
 */
export function LocalPagination({ label, regionRef, onChange, ...page }: LocalPaginationProps) {
  const { offset, limit, total } = page;
  // Silent until the operator moves: the first page is not a change.
  const [moved, setMoved] = useState(false);
  const paged = total > limit;

  return (
    <>
      <p role="status" className="sr-only">
        {moved && paged
          ? `${label}: ${offset + 1} to ${Math.min(offset + limit, total)} of ${total}`
          : ""}
      </p>
      {paged && (
        <PaginationControls
          {...page}
          onChange={(next) => {
            setMoved(true);
            onChange(next);
            regionRef.current?.focus();
          }}
        />
      )}
    </>
  );
}
