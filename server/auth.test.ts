import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const BFF_TOKEN = 'development-bff-token-is-long-enough-123';
const ENV = {
  FERRUM_ADMIN_URL: 'http://127.0.0.1:9999',
  FERRUM_JWT_SECRET: 'test-signing-secret-is-long-enough-123',
  FERRUM_BFF_AUTH_TOKEN: BFF_TOKEN,
  FERRUM_AUTH_MODE: 'static',
  FERRUM_SECURE_COOKIES: 'false',
  // The explicit every-namespace grant; static mode refuses to start without a scope.
  FERRUM_JWT_NAMESPACES: '*',
};
const snapshot: Record<string, string | undefined> = {};

let authPlugin: typeof import('./auth.js').authPlugin;
let requireAdminAuth: typeof import('./auth.js').requireAdminAuth;

beforeAll(async () => {
  for (const [key, value] of Object.entries(ENV)) {
    snapshot[key] = process.env[key];
    process.env[key] = value;
  }
  vi.resetModules();
  const auth = await import('./auth.js');
  authPlugin = auth.authPlugin;
  requireAdminAuth = auth.requireAdminAuth;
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
  app.get('/protected', { onRequest: requireAdminAuth }, async (request) => ({
    principal: request.authPrincipal,
  }));
  app.post('/protected', { onRequest: requireAdminAuth }, async () => ({ ok: true }));
  return app;
}

async function login(app: FastifyInstance) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { token: BFF_TOKEN },
  });
  const body = response.json() as { csrfToken: string };
  const cookieHeader = response.cookies.map((entry) => `${entry.name}=${entry.value}`).join('; ');
  return { response, body, cookieHeader };
}

describe('static development sessions', () => {
  it('does not accept the deployment token as a reusable bearer credential', async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/protected',
        headers: { authorization: `Bearer ${BFF_TOKEN}` },
      });
      expect(response.statusCode).toBe(401);
      expect(response.headers['x-ferrum-auth-layer']).toBe('bff');
    } finally {
      await app.close();
    }
  });

  it('rejects malformed JSON before parsing when an early auth hook protects the route', async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/protected',
        headers: { 'content-type': 'application/json' },
        payload: '{ malformed',
      });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: 'Unauthorized' });
    } finally {
      await app.close();
    }
  });

  it('exchanges the token once for an HttpOnly SameSite session', async () => {
    const app = await buildApp();
    try {
      const { response } = await login(app);
      expect(response.statusCode).toBe(200);
      const setCookies = Array.isArray(response.headers['set-cookie'])
        ? response.headers['set-cookie'].join('; ')
        : response.headers['set-cookie'];
      expect(setCookies).toContain('ferrum-foundry-session=');
      expect(setCookies).toContain('HttpOnly');
      expect(setCookies).toContain('SameSite=Strict');
    } finally {
      await app.close();
    }
  });

  it('attaches the static role and exact namespace grants to the session principal', async () => {
    const app = await buildApp();
    try {
      const { cookieHeader } = await login(app);
      const response = await app.inject({
        method: 'GET',
        url: '/protected',
        headers: { cookie: cookieHeader },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().principal).toMatchObject({
        subject: 'ferrum-foundry-static',
        role: 'admin',
        authMode: 'static',
      });
    } finally {
      await app.close();
    }
  });

  it('keeps the static principal unrestricted when FERRUM_JWT_NAMESPACES is *', async () => {
    const config = await import('./config.js');
    const { generateToken } = await import('./jwt.js');
    const app = await buildApp();
    try {
      const { response } = await login(app);
      const principal = response.json().principal;
      expect(principal).not.toHaveProperty('namespaces');
      expect(decodeJwt(await generateToken(config.loadConfig(), principal))).not.toHaveProperty('ns');
    } finally {
      await app.close();
    }
  });

  it('requires the session-bound CSRF token for mutations', async () => {
    const app = await buildApp();
    try {
      const { body, cookieHeader } = await login(app);
      const missing = await app.inject({ method: 'POST', url: '/protected', headers: { cookie: cookieHeader } });
      expect(missing.statusCode).toBe(403);

      const accepted = await app.inject({
        method: 'POST',
        url: '/protected',
        headers: { cookie: cookieHeader, 'x-csrf-token': body.csrfToken },
      });
      expect(accepted.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('names the readable CSRF cookie that carries the session token (#436)', async () => {
    const app = await buildApp();
    try {
      const { response, body } = await login(app);
      const { csrfCookie } = body as { csrfCookie?: string };
      expect(csrfCookie).toBe('ferrum-foundry-csrf');
      const cookie = response.cookies.find((entry) => entry.name === csrfCookie);
      expect(cookie?.value).toBe(body.csrfToken);
      expect(cookie?.httpOnly).toBeFalsy();
    } finally {
      await app.close();
    }
  });

  it('revokes the server-side session on logout', async () => {
    const app = await buildApp();
    try {
      const { body, cookieHeader } = await login(app);
      const logout = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { cookie: cookieHeader, 'x-csrf-token': body.csrfToken },
      });
      expect(logout.statusCode).toBe(200);
      const after = await app.inject({ method: 'GET', url: '/protected', headers: { cookie: cookieHeader } });
      expect(after.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('expires a server-side session without a process restart', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const app = await buildApp();
    try {
      const { cookieHeader } = await login(app);
      vi.setSystemTime(new Date('2026-01-01T02:00:00Z'));
      const response = await app.inject({ method: 'GET', url: '/protected', headers: { cookie: cookieHeader } });
      expect(response.statusCode).toBe(401);
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });

  it('rejects an incorrect login token without disclosing why', async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { token: 'wrong-token-that-is-also-long-enough' },
      });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: 'Unauthorized' });
    } finally {
      await app.close();
    }
  });

  it('locks an address out after repeated failed logins, even for the right token (#588)', async () => {
    const app = await buildApp();
    const attacker = '192.0.2.10';
    const attempt = (token: unknown, remoteAddress = attacker) => app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token },
      remoteAddress,
    });
    try {
      // A malformed body is not a guess and is not counted.
      for (let i = 0; i < 20; i += 1) expect((await attempt(42)).statusCode).toBe(401);
      // The default limit is 10 failures.
      for (let i = 0; i < 10; i += 1) {
        expect((await attempt('wrong-token-that-is-also-long-enough')).statusCode).toBe(401);
      }
      const locked = await attempt(BFF_TOKEN);
      expect(locked.statusCode).toBe(429);
      expect(locked.json()).toEqual({ error: 'Too many failed authentication attempts' });
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(locked.headers['retry-after'])).toBeLessThanOrEqual(60);
      expect(locked.cookies).toHaveLength(0);

      // Another address is unaffected.
      expect((await attempt(BFF_TOKEN, '192.0.2.11')).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('lifts the lockout when it expires and doubles the next one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = await buildApp();
    const attempt = (token: string) => app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token },
      remoteAddress: '192.0.2.20',
    });
    try {
      for (let i = 0; i < 10; i += 1) await attempt('wrong-token-that-is-also-long-enough');
      expect((await attempt(BFF_TOKEN)).statusCode).toBe(429);
      vi.advanceTimersByTime(60_001);
      for (let i = 0; i < 10; i += 1) await attempt('wrong-token-that-is-also-long-enough');
      const again = await attempt(BFF_TOKEN);
      expect(again.statusCode).toBe(429);
      expect(Number(again.headers['retry-after'])).toBe(120);
      vi.advanceTimersByTime(120_001);
      // A successful login clears the address's record.
      expect((await attempt(BFF_TOKEN)).statusCode).toBe(200);
      for (let i = 0; i < 9; i += 1) await attempt('wrong-token-that-is-also-long-enough');
      expect((await attempt(BFF_TOKEN)).statusCode).toBe(200);
    } finally {
      await app.close();
      vi.useRealTimers();
    }
  });
});

describe('static session table', () => {
  it('evicts the least recently used session past its 256-session bound', async () => {
    const app = await buildApp();
    const probe = (cookieHeader: string) => app.inject({
      method: 'GET', url: '/protected', headers: { cookie: cookieHeader },
    });
    try {
      const sessions: string[] = [];
      for (let i = 0; i < 256; i += 1) sessions.push((await login(app)).cookieHeader);
      // Using the oldest session moves it behind the second oldest.
      expect((await probe(sessions[0])).statusCode).toBe(200);

      const newest = (await login(app)).cookieHeader;
      expect((await probe(sessions[1])).statusCode).toBe(401);
      expect((await probe(sessions[0])).statusCode).toBe(200);
      expect((await probe(sessions[2])).statusCode).toBe(200);
      expect((await probe(newest)).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('secure cookies', () => {
  let secureAuth: typeof import('./auth.js');

  beforeAll(async () => {
    process.env.FERRUM_SECURE_COOKIES = 'true';
    vi.resetModules();
    secureAuth = await import('./auth.js');
  });

  afterAll(() => {
    process.env.FERRUM_SECURE_COOKIES = ENV.FERRUM_SECURE_COOKIES;
  });

  it('issues, requires, and clears only __Host- cookies', async () => {
    const app = Fastify();
    await app.register(cookie);
    await app.register(secureAuth.authPlugin);
    app.post('/protected', { onRequest: secureAuth.requireAdminAuth }, async () => ({ ok: true }));
    const names = ['__Host-ferrum-foundry-csrf', '__Host-ferrum-foundry-session'];
    try {
      const { response, body, cookieHeader } = await login(app);
      expect(response.cookies.map(({ name }) => name).sort()).toEqual(names);
      // A browser drops a __Host- cookie without Secure and Path=/, or with a Domain.
      for (const issued of response.cookies) {
        expect(issued).toMatchObject({ secure: true, path: '/', sameSite: 'Strict' });
        expect(issued).not.toHaveProperty('domain');
      }
      const send = (cookies: string) => app.inject({
        method: 'POST', url: '/protected', headers: { cookie: cookies, 'x-csrf-token': body.csrfToken },
      });
      expect((await send(cookieHeader)).statusCode).toBe(200);
      // An unprefixed cookie is one a sibling subdomain could have planted.
      // One at a time: without a session, the CSRF cookie is never looked at.
      const unprefixed = (name: string) => cookieHeader.replace(`__Host-${name}=`, `${name}=`);
      expect((await send(unprefixed('ferrum-foundry-session'))).statusCode).toBe(401);
      expect((await send(unprefixed('ferrum-foundry-csrf'))).statusCode).toBe(403);

      const logout = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { cookie: cookieHeader, 'x-csrf-token': body.csrfToken },
      });
      expect(logout.statusCode).toBe(200);
      expect(logout.cookies.map(({ name }) => name).sort()).toEqual(names);
      for (const cleared of logout.cookies) {
        expect(cleared).toMatchObject({ value: '', maxAge: 0, secure: true, path: '/' });
      }
    } finally {
      await app.close();
    }
  });
});

describe('failed-login throttle disabled', () => {
  let disabledAuth: typeof import('./auth.js');

  beforeAll(async () => {
    process.env.FERRUM_AUTH_MAX_FAILURES = '0';
    vi.resetModules();
    disabledAuth = await import('./auth.js');
  });

  afterAll(() => {
    delete process.env.FERRUM_AUTH_MAX_FAILURES;
  });

  it('never locks out when FERRUM_AUTH_MAX_FAILURES=0', async () => {
    const app = Fastify();
    await app.register(cookie);
    await app.register(disabledAuth.authPlugin);
    try {
      for (let i = 0; i < 30; i += 1) {
        const failed = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { token: 'wrong-token-that-is-also-long-enough' },
          remoteAddress: '192.0.2.30',
        });
        expect(failed.statusCode).toBe(401);
      }
      const ok = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { token: BFF_TOKEN },
        remoteAddress: '192.0.2.30',
      });
      expect(ok.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('scoped static principal', () => {
  let scopedAuth: typeof import('./auth.js');
  let scopedConfig: typeof import('./config.js');
  let scopedJwt: typeof import('./jwt.js');

  beforeAll(async () => {
    process.env.FERRUM_JWT_NAMESPACES = ' tenant-a , tenant-b ';
    vi.resetModules();
    scopedAuth = await import('./auth.js');
    scopedConfig = await import('./config.js');
    scopedJwt = await import('./jwt.js');
  });

  afterAll(() => {
    process.env.FERRUM_JWT_NAMESPACES = ENV.FERRUM_JWT_NAMESPACES;
  });

  async function buildScopedApp(): Promise<FastifyInstance> {
    const app = Fastify();
    await app.register(cookie);
    await app.register(scopedAuth.authPlugin);
    app.get('/api/proxy/*', {
      onRequest: [scopedAuth.requireAdminAuth, scopedAuth.requireNamespaceCeiling],
    }, async () => ({ ok: true }));
    return app;
  }

  it('carries exact grants into the session and every minted JWT', async () => {
    const app = await buildScopedApp();
    try {
      const { response, cookieHeader } = await login(app);
      const principal = response.json().principal;
      expect(principal.namespaces).toEqual(['tenant-a', 'tenant-b']);

      const token = await scopedJwt.generateToken(scopedConfig.loadConfig(), principal);
      expect(decodeJwt(token).ns).toEqual(['tenant-a', 'tenant-b']);

      const granted = await app.inject({
        method: 'GET',
        url: '/api/proxy/proxies',
        headers: { cookie: cookieHeader, 'x-ferrum-namespace': 'tenant-b' },
      });
      expect(granted.statusCode).toBe(200);
      for (const namespace of ['tenant-c', undefined]) {
        const denied = await app.inject({
          method: 'GET',
          url: '/api/proxy/proxies',
          headers: { cookie: cookieHeader, ...(namespace ? { 'x-ferrum-namespace': namespace } : {}) },
        });
        expect(denied.statusCode).toBe(403);
        expect(denied.json()).toEqual({ error: 'Namespace access denied' });
      }
    } finally {
      await app.close();
    }
  });
});
