import { isIP } from 'node:net';
import { isLoopbackAdminOrigin } from '../shared/admin-origin.js';
import { normalizeAdminUrl } from './config.js';

/** A `Host` value: a bracketed IPv6 address or a name, and an optional port. */
const HOST_PATTERN = /^(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::\d{1,5})?$/i;

/** The host as a URL spells it: lower-cased, an IPv6 address in brackets. */
function parseHost(host: string | undefined): URL | undefined {
  if (host === undefined || !HOST_PATTERN.test(host)) return undefined;
  try {
    return new URL(`http://${host}`);
  } catch {
    return undefined;
  }
}

/**
 * Which `Host` values the BFF answers outside production. A development BFF
 * has no TLS or identity proxy in front of it to decide which names it serves,
 * and its session relies on being same-origin, so it answers only requests
 * addressed to a name it is known by:
 *
 * - the loopback names (`localhost`, `127.0.0.0/8`, `::1`), which Vite's proxy
 *   sends as well;
 * - the address `FERRUM_BIND_ADDRESS` names, or any IP address when it names
 *   all interfaces;
 * - the host of `VITE_BFF_URL`, the origin Vite reaches the BFF on.
 */
export function developmentHostCheck(
  bindAddress: string,
  viteBffUrl?: string,
): (host: string | undefined) => boolean {
  const configured = new Set<string>();
  const bound = parseHost(isIP(bindAddress) === 6 ? `[${bindAddress}]` : bindAddress)?.hostname;
  if (bound !== undefined) configured.add(bound);
  const allInterfaces = bound === '0.0.0.0' || bound === '[::]';
  const viteTarget = viteBffUrl?.trim();
  if (viteTarget) {
    configured.add(new URL(normalizeAdminUrl(viteTarget, 'VITE_BFF_URL')).hostname);
  }

  return (host) => {
    const parsed = parseHost(host);
    if (parsed === undefined) return false;
    return isLoopbackAdminOrigin(parsed)
      || configured.has(parsed.hostname)
      || (allInterfaces && (parsed.hostname.startsWith('[') || isIP(parsed.hostname) === 4));
  };
}
