/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – the order in which /health reads were started     */
/* ------------------------------------------------------------------ */

/**
 * Position of each `/health` read in the order the reads were started, kept
 * with what it ended in: the response, or the error.
 * React Query stamps `dataUpdatedAt` from the browser's clock when a response
 * resolves. That clock can be set back, and a slow read for one namespace can
 * resolve after a newer one for another, so it cannot order them. The query
 * disables structural sharing, so every response keeps its own object and
 * therefore its own position.
 */
const positions = new WeakMap<object, number>();
let lastPosition = 0;

/** Take the next position, when a read starts. */
export function nextHealthPosition(): number {
  lastPosition += 1;
  return lastPosition;
}

export function noteHealthPosition(result: object, position: number): void {
  positions.set(result, position);
}

/** The position of the read that ended in `result`; `0`, before every read, if there is none. */
export function healthPosition(result: object | null): number {
  return (result && positions.get(result)) ?? 0;
}
