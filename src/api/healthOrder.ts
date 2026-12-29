/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – the order in which /health reads were started     */
/* ------------------------------------------------------------------ */

import type { HealthResponse } from "./types";

/**
 * Position of each `/health` response in the order the reads were started.
 * React Query stamps `dataUpdatedAt` from the browser's clock when a response
 * resolves. That clock can be set back, and a slow read for one namespace can
 * resolve after a newer one for another, so it cannot order them. The query
 * disables structural sharing, so every response keeps its own object and
 * therefore its own position.
 */
const positions = new WeakMap<HealthResponse, number>();
let lastPosition = 0;

/** Take the next position, when a read starts. */
export function nextHealthPosition(): number {
  lastPosition += 1;
  return lastPosition;
}

export function noteHealthPosition(health: HealthResponse, position: number): void {
  positions.set(health, position);
}

/** The position of the read that returned `health`; `0`, before every read, if there is none. */
export function healthPosition(health: HealthResponse | null): number {
  return (health && positions.get(health)) ?? 0;
}
