import type { UpstreamTarget } from "@/api/types";
import { targetAddress } from "./upstreamTargets";

/* ------------------------------------------------------------------ */
/*  Backend path prefixes                                              */
/* ------------------------------------------------------------------ */

/** `?`, `#`, or any Unicode whitespace, as Edge's `char::is_whitespace` reads it. */
const NOT_IN_A_PATH_PREFIX = /[?#\p{White_Space}]/u;

/**
 * Why Ferrum Edge v1.2.0 refuses `value` as a proxy's `backend_path` or an
 * upstream target's `path`. Edge appends the forwarded path to either, so both
 * are path prefixes without a query string or fragment. An empty value is no
 * prefix at all, which is valid.
 */
export function backendPathError(value: string): string | undefined {
  return NOT_IN_A_PATH_PREFIX.test(value)
    ? "Use a path prefix without ?, # or spaces"
    : undefined;
}

/**
 * Why Ferrum Edge v1.2.0 refuses `targets` over a `path`, naming each target at
 * fault. Every save sends the whole list and Edge checks all of it, so a path
 * stored before the rule existed blocks a change to any other target.
 */
export function targetPathsError(targets: readonly UpstreamTarget[]): string | undefined {
  const invalid = targets.filter((target) => backendPathError(target.path ?? "") !== undefined);
  if (invalid.length === 0) return undefined;
  return `Fix the path of ${invalid.map(targetAddress).join(", ")} first: `
    + "a target path is a path prefix without ?, # or spaces.";
}
