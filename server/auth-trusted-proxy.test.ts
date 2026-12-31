import cookie from '@fastify/cookie';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const PROXY_SECRET = 'trusted-proxy-shared-secret-is-long-enough';
const ENV = {
  NODE_ENV: 'production',
  FERRUM_ADMIN_URL: 'http://127.0.0.1:9999',
  FERRUM_JWT_SECRET: 'test-signing-secret-is-long-enough-123',
  FERRUM_AUTH_MODE: 'trusted-proxy',
  FERRUM_TRUSTED_PROXY_SECRET: PROXY_SECRET,
  FERRUM_TRUSTED_PROXY_USER_HEADER: 'x-forwarded-user',
  FERRUM_TRUSTED_PROXY_ROLE_HEADER: 'x-ferrum-role',
  FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER: 'x-ferrum-namespaces',
  FERRUM_SECURE_COOKIES: 'false',
};
const snapshot: Record<string, string | undefined> = {};

let authPlugin: typeof import('./auth.js').authPlugin;
let requireAdminAuth: typeof import('./auth.js').requireAdminAuth;
let requireNamespaceCeiling: typeof import('./auth.js').requireNamespaceCeiling;
let requireRole: typeof import('./auth.js').requireRole;

beforeAll(async () => {
  for (const [key, value] of Object.entries(ENV)) {
    snapshot[key] = process.env[key];
    process.env[key] = value;
  }
  delete process.env.FERRUM_BFF_AUTH_TOKEN;
  vi.resetModules();
  const auth = await import('./auth.js');
  authPlugin = auth.authPlugin;
  requireAdminAuth = auth.requireAdminAuth;
  requireNamespaceCeiling = auth.requireNamespaceCeiling;
  requireRole = auth.requireRole;
});

afterAll(() => {
  for (const key of Object.keys(ENV)) {
    const value = snapshot[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(authPlugin);
  app.get('/protected', { onRequest: requireAdminAuth }, async (request) => request.authPrincipal);
  app.post('/protected', { onRequest: requireAdminAuth }, async () => ({ ok: true }));
  const proxyAuth = [requireAdminAuth, requireNamespaceCeiling];
  app.get('/api/proxy/test', { onRequest: proxyAuth }, async () => ({ ok: true }));
  app.get('/api/proxy/admin/tls/inventory', { onRequest: proxyAuth }, async () => ({ ok: true }));
  app.get('/api/proxy/*', { onRequest: proxyAuth }, async () => ({ ok: true }));
  app.post('/api/proxy/*', { onRequest: proxyAuth }, async () => ({ ok: true }));
  app.get('/admin-only', { onRequest: requireRole('admin') }, async () => ({ ok: true }));
  return app;
}

/** Builds an app from an independently imported auth module, i.e. a second replica. */
async function buildAppFrom(auth: typeof import('./auth.js')): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(auth.authPlugin);
  app.get('/protected', { onRequest: auth.requireAdminAuth }, async (request) => request.authPrincipal);
  app.post('/protected', { onRequest: auth.requireAdminAuth }, async () => ({ ok: true }));
  return app;
}

function cookieHeaderOf(response: { cookies: { name: string; value: string }[] }): string {
  return response.cookies.map((entry) => `${entry.name}=${entry.value}`).join('; ');
}

async function issueCsrf(
  app: FastifyInstance,
  headers: Record<string, string> = identityHeaders(),
): Promise<{ csrfToken: string; cookieHeader: string }> {
  const session = await app.inject({ method: 'GET', url: '/api/auth/session', headers });
  return {
    csrfToken: (session.json() as { csrfToken: string }).csrfToken,
    cookieHeader: cookieHeaderOf(session),
  };
}

async function rawGet(
  app: FastifyInstance,
  path: string,
  headers: Record<string, string>,
): Promise<{ statusCode: number; body: string }> {
  if (!app.server.listening) await app.listen({ host: '127.0.0.1', port: 0 });
  const port = (app.server.address() as AddressInfo).port;
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      response.on('end', () => resolve({
        statusCode: response.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.on('error', reject);
    request.end();
  });
}

function identityHeaders(overrides: Record<string, string> = {}) {
  return {
    'x-ferrum-auth-secret': PROXY_SECRET,
    'x-forwarded-user': 'alice@example.test',
    'x-ferrum-role': 'viewer',
    'x-ferrum-namespaces': 'tenant-a,tenant-b',
    ...overrides,
  };
}

describe('trusted proxy proof throttle (#588)', () => {
  it('locks out an address that keeps presenting a wrong proof', async () => {
    const app = await buildApp();
    const remoteAddress = '198.51.100.7';
    const get = (headers: Record<string, string>) => app.inject({
      method: 'GET', url: '/protected', headers, remoteAddress,
    });
    try {
      // No proof at all is anonymous, not a guess.
      for (let i = 0; i < 20; i += 1) {
        expect((await get({ 'x-forwarded-user': 'alice@example.test' })).statusCode).toBe(401);
      }
      for (let i = 0; i < 10; i += 1) {
        const wrong = await get(identityHeaders({ 'x-ferrum-auth-secret': `wrong-proof-${i}-is-long-enough-too` }));
        expect(wrong.statusCode).toBe(401);
      }
      // Refused before the comparison, so the right proof cannot be confirmed.
      const locked = await get(identityHeaders());
      expect(locked.statusCode).toBe(429);
      expect(locked.json()).toEqual({ error: 'Too many failed authentication attempts' });
      expect(locked.headers['x-ferrum-auth-layer']).toBe('bff');
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);

      const session = await app.inject({
        method: 'GET', url: '/api/auth/session', headers: identityHeaders(), remoteAddress,
      });
      expect(session.statusCode).toBe(429);

      // The proxy's own address is unaffected.
      expect((await app.inject({ method: 'GET', url: '/protected', headers: identityHeaders() })).statusCode)
        .toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('trusted OIDC proxy authentication', () => {
  it('requires a trusted proxy proof and validated identity headers', async () => {
    const app = await buildApp();
    try {
      expect((await app.inject({ method: 'GET', url: '/protected' })).statusCode).toBe(401);
      const response = await app.inject({ method: 'GET', url: '/protected', headers: identityHeaders() });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        subject: 'alice@example.test',
        role: 'viewer',
        namespaces: ['tenant-a', 'tenant-b'],
        authMode: 'trusted-proxy',
      });
    } finally {
      await app.close();
    }
  });

  it('requires explicit namespace grants for non-admin identities', async () => {
    const app = await buildApp();
    try {
      const headers = identityHeaders();
      delete (headers as Partial<typeof headers>)['x-ferrum-namespaces'];
      const response = await app.inject({ method: 'GET', url: '/protected', headers });
      expect(response.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('refuses a present but empty namespace header instead of reading it as absent', async () => {
    const app = await buildApp();
    try {
      for (const value of ['', ' ', '\t', ' , ', ',']) {
        const headers = identityHeaders({ 'x-ferrum-role': 'admin', 'x-ferrum-namespaces': value });
        const response = await app.inject({ method: 'GET', url: '/protected', headers });
        expect(response.statusCode, JSON.stringify(value)).toBe(401);
        const session = await app.inject({ method: 'GET', url: '/api/auth/session', headers });
        expect(session.statusCode, JSON.stringify(value)).toBe(401);
      }
      // Over a real socket as well, where the empty value reaches rawHeaders.
      const raw = await rawGet(app, '/protected', identityHeaders({
        'x-ferrum-role': 'admin',
        'x-ferrum-namespaces': '',
      }));
      expect(raw.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('keeps an admin that omits the namespace header unrestricted', async () => {
    const app = await buildApp();
    try {
      const headers = identityHeaders({ 'x-ferrum-role': 'admin' });
      delete (headers as Partial<typeof headers>)['x-ferrum-namespaces'];
      const response = await app.inject({ method: 'GET', url: '/protected', headers });
      expect(response.statusCode).toBe(200);
      expect(response.json()).not.toHaveProperty('namespaces');
    } finally {
      await app.close();
    }
  });

  // Each header is otherwise complete, namespace grants included, so only the
  // named defect can be what refuses the request.
  it.each([
    ['an unknown role', { 'x-ferrum-role': 'superuser' }],
    ['a role in another case', { 'x-ferrum-role': 'Admin' }],
    ['a list of roles', { 'x-ferrum-role': 'viewer,admin' }],
    ['an empty role', { 'x-ferrum-role': '' }],
    ['a missing role', { 'x-ferrum-role': undefined }],
    ['a missing actor', { 'x-forwarded-user': undefined }],
    ['a whitespace-only actor', { 'x-forwarded-user': '  ' }],
    ['an actor longer than 254 characters', { 'x-forwarded-user': 'a'.repeat(255) }],
    ['an actor with an embedded tab', { 'x-forwarded-user': 'alice\tadmin' }],
    ['an actor with an embedded DEL', { 'x-forwarded-user': 'alice\u007fadmin' }],
  ])('refuses %s even with a valid proof and explicit grants', async (_defect, change) => {
    const app = await buildApp();
    try {
      const headers = Object.fromEntries(
        Object.entries({ ...identityHeaders(), ...change }).filter(([, value]) => value !== undefined),
      ) as Record<string, string>;
      for (const url of ['/protected', '/api/auth/session']) {
        const response = await app.inject({ method: 'GET', url, headers });
        expect(response.statusCode, url).toBe(401);
        expect(response.json(), url).toEqual({ error: 'Unauthorized' });
        expect(response.cookies, url).toHaveLength(0);
      }
    } finally {
      await app.close();
    }
  });

  it('accepts an actor of exactly 254 characters', async () => {
    const app = await buildApp();
    try {
      const subject = 'a'.repeat(254);
      const response = await app.inject({
        method: 'GET', url: '/protected', headers: identityHeaders({ 'x-forwarded-user': subject }),
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ subject });
    } finally {
      await app.close();
    }
  });

  it('exposes no static login, even when a static token is still configured', async () => {
    const staticToken = 'left-over-static-token-is-long-enough-123';
    vi.stubEnv('FERRUM_BFF_AUTH_TOKEN', staticToken);
    vi.resetModules();
    const app = await buildAppFrom(await import('./auth.js'));
    try {
      const response = await app.inject({
        method: 'POST', url: '/api/auth/login', payload: { token: staticToken },
      });
      expect(response.statusCode).toBe(404);
      expect(response.cookies).toHaveLength(0);
      expect((await app.inject({ method: 'GET', url: '/api/auth/config' })).json())
        .toMatchObject({ mode: 'trusted-proxy' });
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it('refuses a literal * or a glob in the namespace header for every role (#464)', async () => {
    const app = await buildApp();
    try {
      for (const role of ['viewer', 'operator', 'admin']) {
        for (const value of ['*', ' * ', '*,', ',*', '*,*', '*,tenant-a', 'tenant-*']) {
          const headers = identityHeaders({ 'x-ferrum-role': role, 'x-ferrum-namespaces': value });
          const response = await app.inject({ method: 'GET', url: '/protected', headers });
          expect(response.statusCode, `${role} ${JSON.stringify(value)}`).toBe(401);
        }
      }
    } finally {
      await app.close();
    }
  });

  it('drops empty entries between namespace grants', async () => {
    const app = await buildApp();
    try {
      const headers = identityHeaders({ 'x-ferrum-namespaces': ' tenant-a,, tenant-b ,' });
      const response = await app.inject({ method: 'GET', url: '/protected', headers });
      expect(response.statusCode).toBe(200);
      expect(response.json().namespaces).toEqual(['tenant-a', 'tenant-b']);
    } finally {
      await app.close();
    }
  });

  it('requires a granted namespace on namespace-scoped gateway requests', async () => {
    const app = await buildApp();
    try {
      const missing = await app.inject({
        method: 'GET',
        url: '/api/proxy/proxies',
        headers: identityHeaders(),
      });
      expect(missing.statusCode).toBe(403);

      const denied = await app.inject({
        method: 'GET',
        url: '/api/proxy/proxies',
        headers: identityHeaders({ 'x-ferrum-namespace': 'tenant-c' }),
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toEqual({ error: 'Namespace access denied' });

      const allowed = await app.inject({
        method: 'GET',
        url: '/api/proxy/proxies',
        headers: identityHeaders({ 'x-ferrum-namespace': 'tenant-a' }),
      });
      expect(allowed.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('allows the explicit Edge global ceiling and refuses fleet TLS reads', async () => {
    const app = await buildApp();
    try {
      const local = await app.inject({ method: 'GET', url: '/protected', headers: identityHeaders() });
      // Edge v0.9.16+ refuses every `/admin/tls/*` route to an `ns`-claim JWT.
      const fleetGlobal = await app.inject({
        method: 'GET',
        url: '/api/proxy/admin/tls/inventory',
        headers: identityHeaders(),
      });
      const edgeGlobal = await app.inject({
        method: 'GET',
        url: '/api/proxy/live',
        headers: identityHeaders(),
      });
      expect(local.statusCode).toBe(200);
      expect(fleetGlobal.statusCode).toBe(403);
      expect(fleetGlobal.json()).toEqual({ error: 'Namespace access denied' });
      expect(edgeGlobal.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('refuses fleet-wide admin route classes and unknown routes before proxying', async () => {
    const app = await buildApp();
    try {
      // A trusted-proxy POST must present a valid double-submit CSRF token to
      // reach the namespace ceiling rather than failing CSRF validation first.
      const { csrfToken, cookieHeader } = await issueCsrf(app);
      for (const [method, path] of [
        ['GET', '/api/proxy/charges'],
        ['GET', '/api/proxy/admin/metrics'],
        ['GET', '/api/proxy/cluster'],
        ['GET', '/api/proxy/mesh/service-graph'],
        ['GET', '/api/proxy/mesh/egress-scope'],
        ['GET', '/api/proxy/overload'],
        ['GET', '/api/proxy/metrics'],
        ['GET', '/api/proxy/config/apply-status'],
        ['GET', '/api/proxy/admin/tls/certificates'],
        ['POST', '/api/proxy/admin/tls/validate'],
        ['POST', '/api/proxy/admin/tls/rotate/all'],
        ['POST', '/api/proxy/admin/tls/certificates'],
        ['POST', '/api/proxy/backend-capabilities/refresh'],
        ['GET', '/api/proxy/new-admin-route'],
      ] as const) {
        const response = await app.inject({
          method,
          url: path,
          headers: identityHeaders({ cookie: cookieHeader, 'x-csrf-token': csrfToken }),
        });
        expect(response.statusCode, `${method} ${path}`).toBe(403);
        expect(response.json()).toEqual({ error: 'Namespace access denied' });
      }
    } finally {
      await app.close();
    }
  });

  it('does not let dot segments cross the fleet-global TLS authorization boundary', async () => {
    const app = await buildApp();
    try {
      for (const path of [
        '/api/proxy/admin/tls/../../proxies',
        '/api/proxy/admin/tls/%2e%2e/%2e%2e/proxies',
        '/api/proxy/admin/tls/%252e%252e/%252e%252e/proxies',
      ]) {
        const response = await rawGet(app, path, identityHeaders());
        expect(response.statusCode).toBe(403);
        expect(JSON.parse(response.body)).toEqual({ error: 'Namespace access denied' });
      }
    } finally {
      await app.close();
    }
  });

  it('uses the matched proxy route when the raw prefix is percent-encoded', async () => {
    const app = await buildApp();
    try {
      for (const path of ['/%61pi/proxy/proxies', '/api/pro%78y/proxies']) {
        const response = await rawGet(app, path, identityHeaders());
        expect(response.statusCode).toBe(403);
        expect(JSON.parse(response.body)).toEqual({ error: 'Namespace access denied' });
      }

      const edgeGlobal = await rawGet(app, '/%61pi/proxy/live', identityHeaders());
      expect(edgeGlobal.statusCode).toBe(200);
      const fleetGlobal = await rawGet(app, '/%61pi/proxy/admin/tls/inventory', identityHeaders());
      expect(fleetGlobal.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('enforces BFF-local role requirements before privileged server settings', async () => {
    const app = await buildApp();
    try {
      const viewer = await app.inject({ method: 'GET', url: '/admin-only', headers: identityHeaders() });
      expect(viewer.statusCode).toBe(403);
      const admin = await app.inject({
        method: 'GET',
        url: '/admin-only',
        headers: identityHeaders({ 'x-ferrum-role': 'admin' }),
      });
      expect(admin.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('uses a non-secret double-submit CSRF value for trusted sessions', async () => {
    const app = await buildApp();
    try {
      const session = await app.inject({ method: 'GET', url: '/api/auth/session', headers: identityHeaders() });
      const { csrfToken } = session.json() as { csrfToken: string };
      const cookieHeader = session.cookies.map((entry) => `${entry.name}=${entry.value}`).join('; ');
      const response = await app.inject({
        method: 'POST',
        url: '/protected',
        headers: identityHeaders({ cookie: cookieHeader, 'x-csrf-token': csrfToken }),
      });
      expect(response.statusCode).toBe(200);
      expect(session.headers['set-cookie']).not.toContain('ferrum-foundry-session=');
    } finally {
      await app.close();
    }
  });

  it('keeps the CSRF token stable across session checks that present the cookie', async () => {
    const app = await buildApp();
    try {
      const first = await app.inject({ method: 'GET', url: '/api/auth/session', headers: identityHeaders() });
      expect(first.statusCode).toBe(200);
      // The token is derived from the subject and the expiry second, so two
      // cookie-less calls only match when they land in the same second. The
      // stability guarantee is for a caller that presents the cookie it holds.
      const cookie = first.cookies.map((entry) => `${entry.name}=${entry.value}`).join('; ');
      const second = await app.inject({
        method: 'GET',
        url: '/api/auth/session',
        headers: identityHeaders({ cookie }),
      });
      expect(second.statusCode).toBe(200);
      expect(second.json().csrfToken).toBe(first.json().csrfToken);
    } finally {
      await app.close();
    }
  });

  it('accepts a CSRF token minted by a different replica holding the same secret', async () => {
    const first = await buildApp();
    let issued: { csrfToken: string; cookieHeader: string };
    try {
      issued = await issueCsrf(first);
    } finally {
      await first.close();
    }

    // A fresh module graph has none of the first instance's in-process state,
    // exactly like a sibling pod behind the load balancer.
    vi.resetModules();
    const replica = await import('./auth.js');
    expect(replica.requireAdminAuth).not.toBe(requireAdminAuth);
    const second = await buildAppFrom(replica);
    try {
      const response = await second.inject({
        method: 'POST',
        url: '/protected',
        headers: identityHeaders({
          cookie: issued.cookieHeader,
          'x-csrf-token': issued.csrfToken,
        }),
      });
      expect(response.statusCode).toBe(200);
    } finally {
      await second.close();
    }
  });

  it('binds a CSRF token to the subject the identity proxy asserted', async () => {
    const app = await buildApp();
    try {
      const { csrfToken, cookieHeader } = await issueCsrf(app);
      const response = await app.inject({
        method: 'POST',
        url: '/protected',
        headers: identityHeaders({
          'x-forwarded-user': 'mallory@example.test',
          cookie: cookieHeader,
          'x-csrf-token': csrfToken,
        }),
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: 'CSRF validation failed' });
    } finally {
      await app.close();
    }
  });

  it('rejects tampered and malformed CSRF tokens', async () => {
    const app = await buildApp();
    try {
      const { csrfToken } = await issueCsrf(app);
      const [encodedExpiry, mac] = csrfToken.split('.');
      const flipped = `${mac[0] === 'A' ? 'B' : 'A'}${mac.slice(1)}`;
      const nonIntegerExpiry = Buffer.from('not-a-number', 'utf8').toString('base64url');

      const candidates = [
        `${encodedExpiry}.${flipped}`,
        `${encodedExpiry}${mac}`,
        `${nonIntegerExpiry}.${mac}`,
        `${encodedExpiry}.${mac}.${mac}`,
      ];
      for (const candidate of candidates) {
        const response = await app.inject({
          method: 'POST',
          url: '/protected',
          headers: identityHeaders({
            cookie: `ferrum-foundry-csrf=${candidate}`,
            'x-csrf-token': candidate,
          }),
        });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({ error: 'CSRF validation failed' });
      }
    } finally {
      await app.close();
    }
  });

  it('rejects a CSRF token past its signed expiry', async () => {
    const previousTtl = process.env.FERRUM_SESSION_TTL;
    process.env.FERRUM_SESSION_TTL = '60';
    vi.resetModules();
    const shortTtl = await import('./auth.js');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));
    const app = await buildAppFrom(shortTtl);
    try {
      const { csrfToken, cookieHeader } = await issueCsrf(app);
      const headers = identityHeaders({ cookie: cookieHeader, 'x-csrf-token': csrfToken });

      vi.setSystemTime(new Date('2026-03-01T00:00:30Z'));
      const live = await app.inject({ method: 'POST', url: '/protected', headers });
      expect(live.statusCode).toBe(200);

      vi.setSystemTime(new Date('2026-03-01T00:01:01Z'));
      const expired = await app.inject({ method: 'POST', url: '/protected', headers });
      expect(expired.statusCode).toBe(403);
      expect(expired.json()).toEqual({ error: 'CSRF validation failed' });
    } finally {
      await app.close();
      vi.useRealTimers();
      if (previousTtl === undefined) delete process.env.FERRUM_SESSION_TTL;
      else process.env.FERRUM_SESSION_TTL = previousTtl;
    }
  });

  it('keeps a fresh CSRF cookie stable and rotates it inside the final quarter', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));
    const app = await buildApp();
    try {
      const { csrfToken, cookieHeader } = await issueCsrf(app);
      const withCookie = identityHeaders({ cookie: cookieHeader });

      // Half of the 3600s default TTL elapsed: the open tab keeps its cookie.
      vi.setSystemTime(new Date('2026-03-01T00:30:00Z'));
      const reused = await app.inject({ method: 'GET', url: '/api/auth/session', headers: withCookie });
      expect(reused.json().csrfToken).toBe(csrfToken);

      // 80% elapsed, inside the final quarter: reissue before it can expire.
      vi.setSystemTime(new Date('2026-03-01T00:48:00Z'));
      const rotated = await app.inject({ method: 'GET', url: '/api/auth/session', headers: withCookie });
      expect(rotated.json().csrfToken).not.toBe(csrfToken);
      expect(rotated.cookies.map((entry) => entry.value)).toContain(rotated.json().csrfToken);
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });

  it('names the shared CSRF cookie so a tab can follow a renewal made by another tab (#436)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));
    const app = await buildApp();
    try {
      // Both tabs of one browser hold the first token and share its cookie.
      const first = await app.inject({ method: 'GET', url: '/api/auth/session', headers: identityHeaders() });
      const original = first.json() as { csrfToken: string; csrfCookie: string };
      expect(original.csrfCookie).toBe('ferrum-foundry-csrf');
      expect(first.cookies.find((entry) => entry.name === original.csrfCookie)?.value)
        .toBe(original.csrfToken);

      // 2701 s into a 3600 s grant: tab A's refresh renews the shared cookie
      // while the original token is still validly signed and unexpired.
      vi.setSystemTime(new Date('2026-03-01T00:45:01Z'));
      const renewal = await app.inject({
        method: 'GET',
        url: '/api/auth/session',
        headers: identityHeaders({ cookie: cookieHeaderOf(first) }),
      });
      const renewed = renewal.json() as { csrfToken: string; csrfCookie: string };
      expect(renewed.csrfToken).not.toBe(original.csrfToken);
      expect(renewed.csrfCookie).toBe(original.csrfCookie);
      const jar = cookieHeaderOf(renewal);
      expect(jar).toBe(`${renewed.csrfCookie}=${renewed.csrfToken}`);

      // Tab B still holding the original token in memory is rejected: the
      // double-submit equality check is not relaxed for a valid sibling token.
      const stale = await app.inject({
        method: 'POST',
        url: '/protected',
        headers: identityHeaders({ cookie: jar, 'x-csrf-token': original.csrfToken }),
      });
      expect(stale.statusCode).toBe(403);
      expect(stale.json()).toEqual({ error: 'CSRF validation failed' });

      // Tab B sending the value of the cookie the response named passes, for
      // an ordinary write and for signing out.
      const write = await app.inject({
        method: 'POST',
        url: '/protected',
        headers: identityHeaders({ cookie: jar, 'x-csrf-token': renewed.csrfToken }),
      });
      expect(write.statusCode).toBe(200);
      const logout = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: identityHeaders({ cookie: jar, 'x-csrf-token': renewed.csrfToken }),
      });
      expect(logout.statusCode).toBe(200);
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });
});
