import { createHash } from 'node:crypto';
import { signAdminJwt } from '../shared/admin-jwt.js';
import type { AuthPrincipal } from './auth-types.js';
import type { Config } from './config.js';

interface CachedToken {
  token: string;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 256;
const tokenCache = new Map<string, CachedToken>();

function tokenFingerprint(config: Config, principal: AuthPrincipal): string {
  return createHash('sha256')
    .update(config.jwtSecret)
    .update('\0')
    .update(JSON.stringify({
      adminUrl: config.adminUrl,
      issuer: config.jwtIssuer,
      ttl: config.jwtTtl,
      audience: config.jwtAudience,
      subject: principal.subject,
      role: principal.role,
      namespaces: principal.namespaces,
    }))
    .digest('hex');
}

function pruneCache(now: number): void {
  for (const [key, value] of tokenCache) {
    if (value.expiresAt <= now) tokenCache.delete(key);
  }
  while (tokenCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = tokenCache.keys().next().value as string | undefined;
    if (!oldest) break;
    tokenCache.delete(oldest);
  }
}

export async function generateToken(config: Config, principal: AuthPrincipal): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const fingerprint = tokenFingerprint(config, principal);
  const cached = tokenCache.get(fingerprint);
  const refreshBuffer = Math.min(60, Math.max(1, Math.floor(config.jwtTtl / 4)));
  if (cached && now < cached.expiresAt - refreshBuffer) {
    // Refresh insertion order so active users stay in the bounded LRU cache.
    tokenCache.delete(fingerprint);
    tokenCache.set(fingerprint, cached);
    return cached.token;
  }

  const expiresAt = now + config.jwtTtl;
  const token = await signAdminJwt({
    secret: config.jwtSecret,
    issuer: config.jwtIssuer,
    subject: principal.subject,
    role: principal.role,
    audience: config.jwtAudience,
    namespaces: principal.namespaces,
    ttlSeconds: config.jwtTtl,
    now,
  });
  // Make room only now: while this was signing, concurrent requests may have
  // filled the cache. Dropping this principal's old entry first keeps a renewal
  // from evicting another principal, and moves it to the most recently used end.
  tokenCache.delete(fingerprint);
  pruneCache(now);
  tokenCache.set(fingerprint, { token, expiresAt });
  return token;
}
