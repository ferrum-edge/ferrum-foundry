import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { Agent, request as httpRequest } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CSP_NONCE_PLACEHOLDER } from '../shared/csp-nonce.js';
import type { BuildAppOptions } from './app.js';

const FERRUM_JWT_NAMESPACES_IS_REQUIRED_PATTERN =
  /FERRUM_JWT_NAMESPACES is required in static authentication mode \(FERRUM_AUTH_MODE=static, the default\); set it to namespace names, or \* for every namespace/;
const FERRUM_JWT_NAMESPACES_MUST_LIST_PATTERN =
  /FERRUM_JWT_NAMESPACES must list at least one namespace, or \* for every namespace/;
const NONCE_PATTERN = /'nonce-([^']+)'/;
const HEX_32_PATTERN = /^[0-9a-f]{32}$/;
const NO_CSP_NONCE_PLACEHOLDER_PATTERN = /no CSP nonce placeholder/;

const ENV = {
  NODE_ENV: 'production',
  FERRUM_ADMIN_URL: 'http://127.0.0.1:9999',
  FERRUM_JWT_SECRET: 'test-signing-secret-is-long-enough-123',
  FERRUM_AUTH_MODE: 'trusted-proxy',
  FERRUM_TRUSTED_PROXY_SECRET: 'trusted-proxy-shared-secret-is-long-enough',
  FERRUM_JWT_NAMESPACES: undefined,
  FERRUM_SECURE_COOKIES: undefined,
  FERRUM_ENABLE_HSTS: undefined,
};
const snapshot: Record<string, string | undefined> = {};

async function loadApp(
  overrides: Record<string, string | undefined> = {},
  logger: BuildAppOptions['logger'] = false,
  appOptions: BuildAppOptions = { serveStatic: false },
) {
  for (const [key, value] of Object.entries({ ...ENV, ...overrides })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.resetModules();
  const { buildApp } = await import('./app.js');
  const app = await buildApp({ ...appOptions, logger });
  app.get('/ip', async (request) => ({ ip: request.ip }));
  return app;
}

beforeAll(() => {
  for (const key of Object.keys(ENV)) snapshot[key] = process.env[key];
});

afterAll(() => {
  for (const key of Object.keys(ENV)) {
    const value = snapshot[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('request receive deadline', () => {
  it('applies a server-level absolute receive timeout as an upload backstop', async () => {
    const previous = process.env.FERRUM_UPLOAD_TIMEOUT;
    delete process.env.FERRUM_UPLOAD_TIMEOUT;
    const app = await loadApp();
    try {
      // Node's own absolute receive deadline, kept deliberately looser than the
      // proxy's upload deadline so it only catches a request that never reaches
      // the guarded upload stream.
      expect(app.server.requestTimeout).toBe(305_000);
    } finally {
      await app.close();
      if (previous === undefined) delete process.env.FERRUM_UPLOAD_TIMEOUT;
      else process.env.FERRUM_UPLOAD_TIMEOUT = previous;
    }
  });
});

describe('forwarded client address', () => {
  it('exports a predicate that trusts only the directly connected hop', async () => {
    const { trustDirectlyConnectedProxy } = await import('./app.js');
    expect(trustDirectlyConnectedProxy('10.0.0.5', 0)).toBe(true);
    expect(trustDirectlyConnectedProxy('203.0.113.9', 1)).toBe(false);
    expect(trustDirectlyConnectedProxy('203.0.113.9', 7)).toBe(false);
  });

  it('takes the client address the identity proxy appended, and nothing further out', async () => {
    const app = await loadApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/ip',
        remoteAddress: '10.0.0.5',
        headers: { 'x-forwarded-for': '203.0.113.9, 198.51.100.7' },
      });
      expect(response.statusCode).toBe(200);
      // 10.0.0.5 is the proxy itself; 203.0.113.9 could have been supplied by
      // anyone upstream of the proxy. 198.51.100.7 is what the proxy observed.
      expect(response.json()).toEqual({ ip: '198.51.100.7' });
    } finally {
      await app.close();
    }
  });

  it('ignores forwarded headers outside production', async () => {
    const app = await loadApp({
      NODE_ENV: 'test',
      FERRUM_AUTH_MODE: 'static',
      FERRUM_BFF_AUTH_TOKEN: 'development-bff-token-is-long-enough-123',
      FERRUM_JWT_NAMESPACES: '*',
    });
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/ip',
        remoteAddress: '10.0.0.5',
        headers: { 'x-forwarded-for': '203.0.113.9' },
      });
      expect(response.json()).toEqual({ ip: '10.0.0.5' });
    } finally {
      await app.close();
    }
  });
});

describe('static namespace scope at startup', () => {
  const STATIC_MODE = {
    NODE_ENV: 'test',
    FERRUM_AUTH_MODE: 'static',
    FERRUM_BFF_AUTH_TOKEN: 'development-bff-token-is-long-enough-123',
  };

  it('refuses to start when FERRUM_JWT_NAMESPACES is unset, naming both options', async () => {
    await expect(loadApp({ ...STATIC_MODE, FERRUM_JWT_NAMESPACES: undefined })).rejects.toThrow(
      FERRUM_JWT_NAMESPACES_IS_REQUIRED_PATTERN,
    );
  });

  it('refuses to start when FERRUM_JWT_NAMESPACES names no namespace', async () => {
    await expect(loadApp({ ...STATIC_MODE, FERRUM_JWT_NAMESPACES: ' , ' })).rejects.toThrow(
      FERRUM_JWT_NAMESPACES_MUST_LIST_PATTERN,
    );
  });

  it.each(['*', 'tenant-a,tenant-b'])('starts with an explicit scope %j', async (value) => {
    const app = await loadApp({ ...STATIC_MODE, FERRUM_JWT_NAMESPACES: value });
    await app.close();
  });

  it('starts in trusted-proxy mode without FERRUM_JWT_NAMESPACES, where the identity proxy supplies grants', async () => {
    const app = await loadApp({
      FERRUM_AUTH_MODE: 'trusted-proxy',
      FERRUM_BFF_AUTH_TOKEN: undefined,
      FERRUM_JWT_NAMESPACES: undefined,
    });
    await app.close();
  });
});

describe('Strict-Transport-Security (#589)', () => {
  it('is sent by default in production and suppressed by an explicit opt-out', async () => {
    const defaults = await loadApp();
    try {
      const response = await defaults.inject({ method: 'GET', url: '/api/health/live' });
      expect(response.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    } finally {
      await defaults.close();
    }

    const optedOut = await loadApp({ FERRUM_ENABLE_HSTS: 'false' });
    try {
      const response = await optedOut.inject({ method: 'GET', url: '/api/health/live' });
      expect(response.headers['strict-transport-security']).toBeUndefined();
    } finally {
      await optedOut.close();
    }

    const plainHttp = await loadApp({ FERRUM_SECURE_COOKIES: 'false' });
    try {
      const response = await plainHttp.inject({ method: 'GET', url: '/api/health/live' });
      expect(response.headers['strict-transport-security']).toBeUndefined();
    } finally {
      await plainHttp.close();
    }
  });
});

describe('no CORS grant (#590)', () => {
  it.each<[string, Record<string, string | undefined>]>([
    ['production', {}],
    ['development', {
      NODE_ENV: 'test',
      FERRUM_AUTH_MODE: 'static',
      FERRUM_BFF_AUTH_TOKEN: 'development-bff-token-is-long-enough-123',
      FERRUM_JWT_NAMESPACES: '*',
    }],
  ])('answers a cross-origin request and preflight without any grant in %s', async (_label, env) => {
    const app = await loadApp(env);
    try {
      const simple = await app.inject({
        method: 'GET',
        url: '/api/health/live',
        headers: { origin: 'https://evil.example' },
      });
      expect(simple.headers['access-control-allow-origin']).toBeUndefined();
      expect(simple.headers['access-control-allow-credentials']).toBeUndefined();

      const preflight = await app.inject({
        method: 'OPTIONS',
        url: '/api/health/live',
        headers: {
          origin: 'https://evil.example',
          'access-control-request-method': 'POST',
        },
      });
      expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
      expect(preflight.headers['access-control-allow-methods']).toBeUndefined();
      expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});

describe('Host names outside production', () => {
  const DEVELOPMENT = {
    NODE_ENV: 'test',
    FERRUM_AUTH_MODE: 'static',
    FERRUM_BFF_AUTH_TOKEN: 'development-bff-token-is-long-enough-123',
    FERRUM_JWT_NAMESPACES: '*',
    FERRUM_BIND_ADDRESS: undefined,
    VITE_BFF_URL: undefined,
  };
  const login = (host: string) => ({
    method: 'POST' as const,
    url: '/api/auth/login',
    headers: { host, origin: `http://${host}` },
    payload: { token: DEVELOPMENT.FERRUM_BFF_AUTH_TOKEN },
  });

  afterEach(() => {
    delete process.env.FERRUM_BIND_ADDRESS;
    delete process.env.VITE_BFF_URL;
  });

  it('signs in on the loopback names only, and answers any other name with 421', async () => {
    const app = await loadApp(DEVELOPMENT);
    try {
      for (const host of ['localhost:3001', 'LOCALHOST', '127.0.0.1:3001', '[::1]:3001']) {
        const response = await app.inject(login(host));
        expect(response.statusCode, host).toBe(200);
        expect(response.headers['set-cookie'], host).toBeDefined();
      }
      for (const host of [
        'foundry.example:3001',
        '127.0.0.1.foundry.example',
        'localhost.foundry.example',
        '192.0.2.10:3001',
        '[2001:db8::10]:3001',
        'user@localhost',
      ]) {
        const response = await app.inject(login(host));
        expect(response.statusCode, host).toBe(421);
        expect(response.headers['set-cookie'], host).toBeUndefined();
        expect(response.headers['cache-control'], host).toBe('no-store');
        expect(response.body, host).not.toContain('foundry.example');
      }
      // Every route, the unauthenticated and the unknown ones included.
      for (const url of ['/api/health/live', '/api/proxy/backup', '/no-such-page']) {
        const response = await app.inject({ method: 'GET', url, headers: { host: 'foundry.example' } });
        expect(response.statusCode, url).toBe(421);
      }
    } finally {
      await app.close();
    }
  });

  it('answers on the origin VITE_BFF_URL names, and refuses an invalid one at startup', async () => {
    const app = await loadApp({ ...DEVELOPMENT, VITE_BFF_URL: 'http://bff:3001' });
    try {
      expect((await app.inject(login('bff:3001'))).statusCode).toBe(200);
      expect((await app.inject(login('localhost:3001'))).statusCode).toBe(200);
      expect((await app.inject(login('other:3001'))).statusCode).toBe(421);
    } finally {
      await app.close();
    }
    await expect(loadApp({ ...DEVELOPMENT, VITE_BFF_URL: 'http://bff:3001/api' }))
      .rejects.toThrow(/VITE_BFF_URL must be an origin/);
  });

  it('leaves the names of a production start to the identity proxy', async () => {
    const app = await loadApp({ FERRUM_BIND_ADDRESS: '127.0.0.1' });
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/health/live',
        headers: { host: 'foundry.example' },
      });
      expect(response.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('developmentHostCheck', () => {
  it.each<[string, string[], string[]]>([
    ['localhost', ['localhost', '127.0.0.2:3001'], ['192.0.2.10:3001', 'devbox:3001']],
    ['192.0.2.10', ['192.0.2.10:3001', 'localhost:3001'], ['192.0.2.11:3001', 'devbox:3001']],
    ['2001:db8:0::10', ['[2001:db8::10]:3001', '[::1]'], ['[2001:db8::11]:3001', '192.0.2.10']],
    ['0.0.0.0', ['192.0.2.10:3001', '[2001:db8::10]', 'localhost'], ['devbox:3001', '192.0.2.10.example']],
    ['::', ['192.0.2.10:3001', '[2001:db8::10]', 'localhost'], ['devbox:3001']],
  ])('bound to %s, answers for its own addresses', async (bindAddress, answered, refused) => {
    const { developmentHostCheck } = await import('./dev-host.js');
    const answersFor = developmentHostCheck(bindAddress);
    for (const host of answered) expect(answersFor(host), host).toBe(true);
    for (const host of [...refused, '', 'localhost/x', 'localhost:port', undefined]) {
      expect(answersFor(host), String(host)).toBe(false);
    }
  });
});

describe('SPA shell nonce (#594)', () => {
  const P = CSP_NONCE_PLACEHOLDER;
  // The shape Vite's html.cspNonce emits: every tag and a csp-nonce meta.
  const SHELL = `<!doctype html><html><head><meta property="csp-nonce" nonce="${P}">
<script nonce="${P}" src="/theme-bootstrap.js"></script>
<script type="module" crossorigin nonce="${P}" src="/assets/index-AbCdEf12.js"></script>
<link rel="stylesheet" crossorigin nonce="${P}" href="/assets/index-AbCdEf12.css">
</head><body><div id="root"></div></body></html>`;
  let dist: string;

  beforeAll(async () => {
    dist = await mkdtemp(join(tmpdir(), 'foundry-dist-'));
    await mkdir(join(dist, 'assets'));
    await writeFile(join(dist, 'index.html'), SHELL);
    await writeFile(join(dist, 'theme-bootstrap.js'), '/* theme */');
    await writeFile(join(dist, 'assets', 'index-AbCdEf12.js'), 'export {};');
  });

  afterAll(async () => {
    await rm(dist, { recursive: true, force: true });
  });

  function styleSrc(header: string | string[] | number | undefined): string {
    return String(header)
      .split(';')
      .map((directive) => directive.trim())
      .find((directive) => directive.startsWith('style-src '))!;
  }

  it('templates a fresh nonce into the shell and names it in style-src, without unsafe-inline', async () => {
    const app = await loadApp({}, false, { serveStatic: true, distPath: dist });
    try {
      const nonces = new Set<string>();
      for (const url of ['/', '/index.html', '/proxies/some-id', '/settings?tab=x']) {
        const response = await app.inject({ method: 'GET', url });
        expect(response.statusCode, url).toBe(200);
        expect(response.headers['content-type']).toContain('text/html');
        expect(response.headers['cache-control']).toBe('no-cache, no-store, must-revalidate');

        const policy = styleSrc(response.headers['content-security-policy']);
        expect(policy).not.toContain('unsafe-inline');
        const nonce = NONCE_PATTERN.exec(policy)?.[1];
        expect(nonce, url).toMatch(HEX_32_PATTERN);

        expect(response.body).not.toContain(P);
        expect(response.body).toContain(`<meta property="csp-nonce" nonce="${nonce}">`);
        expect(response.body.split(`nonce="${nonce}"`)).toHaveLength(5);
        nonces.add(nonce!);
      }
      expect(nonces.size, 'every response gets its own nonce').toBe(4);
    } finally {
      await app.close();
    }
  });

  it('still serves built files directly and refuses missing chunks and writes', async () => {
    const app = await loadApp({}, false, { serveStatic: true, distPath: dist });
    try {
      const chunk = await app.inject({ method: 'GET', url: '/assets/index-AbCdEf12.js' });
      expect(chunk.statusCode).toBe(200);
      expect(chunk.headers['cache-control']).toBe('public, max-age=31536000, immutable');

      const theme = await app.inject({ method: 'GET', url: '/theme-bootstrap.js' });
      expect(theme.statusCode).toBe(200);
      expect(theme.headers['cache-control']).toBe('no-cache, no-store, must-revalidate');

      const missing = await app.inject({ method: 'GET', url: '/assets/index-Gone1234.js' });
      expect(missing.statusCode).toBe(404);

      const write = await app.inject({ method: 'POST', url: '/proxies' });
      expect(write.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('refuses to start on a shell built without the nonce placeholder', async () => {
    const stale = await mkdtemp(join(tmpdir(), 'foundry-dist-stale-'));
    try {
      await writeFile(join(stale, 'index.html'), '<!doctype html><html><head></head></html>');
      await expect(loadApp({}, false, { serveStatic: true, distPath: stale })).rejects.toThrow(
        NO_CSP_NONCE_PLACEHOLDER_PATTERN,
      );
    } finally {
      await rm(stale, { recursive: true, force: true });
    }
  });
});

describe('graceful close with keep-alive clients (#802)', () => {
  /** A route per name that holds its response until that name is released. */
  async function appWithHeldRoutes(bodies: Record<string, string | Buffer>) {
    const app = await loadApp();
    const entered = new Map<string, () => void>();
    const handlersEntered = new Map<string, Promise<void>>();
    const releases = new Map<string, () => void>();
    for (const [name, body] of Object.entries(bodies)) {
      handlersEntered.set(name, new Promise<void>((resolve) => { entered.set(name, resolve); }));
      const released = new Promise<void>((resolve) => { releases.set(name, resolve); });
      app.get(`/held/${name}`, async (_request, reply) => {
        entered.get(name)!();
        await released;
        return reply.type('application/octet-stream').send(body);
      });
    }
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as AddressInfo;
    const releaseAll = () => { for (const release of releases.values()) release(); };
    return {
      app, port, releaseAll,
      entered: (name: string) => handlersEntered.get(name)!,
      release: (name: string) => releases.get(name)!(),
    };
  }

  /**
   * One GET over a persistent (keep-alive) agent, read to the end. With
   * `paused`, nothing is read until `resume()`, so the response backs up.
   */
  function get(port: number, agent: Agent, name: string, options: { paused?: boolean } = {}) {
    let resumeReading: () => void = () => {};
    const resume = () => resumeReading();
    const response = new Promise<{ status: number; length: number; body: string }>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path: `/held/${name}`, agent }, (res) => {
        const chunks: Buffer[] = [];
        if (options.paused) {
          res.pause();
          resumeReading = () => res.resume();
        }
        res.on('data', (chunk: Buffer) => { chunks.push(chunk); });
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          resolve({ status: res.statusCode ?? 0, length: body.length, body: body.toString('utf8') });
        });
        res.on('aborted', () => reject(new Error(`/held/${name} aborted`)));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end();
    });
    return { response, resume: () => resume() };
  }

  /** How `promise` stands after up to `ms`. */
  function outcomeWithin(promise: Promise<unknown>, ms: number) {
    return Promise.race([
      promise.then(() => 'resolved' as const, () => 'rejected' as const),
      new Promise<'pending'>((resolve) => { setTimeout(() => resolve('pending'), ms).unref(); }),
    ]);
  }

  /** Let close() reach server.close(), which reaps only connections idle then. */
  async function closeStarted(app: Awaited<ReturnType<typeof loadApp>>) {
    await vi.waitFor(() => expect(app.server.listening).toBe(false));
  }

  it('finishes closing once an in-flight response completes, though the client keeps its connection', async () => {
    const held = await appWithHeldRoutes({ a: '{"ok":true}' });
    const agent = new Agent({ keepAlive: true });
    try {
      const { response } = get(held.port, agent, 'a');
      await held.entered('a');

      const closing = held.app.close();
      await closeStarted(held.app);
      held.release('a');
      await expect(response).resolves.toMatchObject({ status: 200, body: '{"ok":true}' });

      // The client never closes its keep-alive socket. Without reaping it,
      // close() waits out Node's 72 s keep-alive timeout and the shutdown
      // deadline reports a failure after a complete response.
      expect(await outcomeWithin(closing, 2_000)).toBe('resolved');
    } finally {
      agent.destroy();
      held.releaseAll();
      await held.app.close();
    }
  });

  it('still waits for a response that is in flight', async () => {
    const held = await appWithHeldRoutes({ a: '{"ok":true}' });
    const agent = new Agent({ keepAlive: true });
    try {
      const { response } = get(held.port, agent, 'a');
      await held.entered('a');

      const closing = held.app.close();
      expect(await outcomeWithin(closing, 300)).toBe('pending');

      held.release('a');
      await expect(response).resolves.toMatchObject({ status: 200, body: '{"ok":true}' });
      expect(await outcomeWithin(closing, 2_000)).toBe('resolved');
    } finally {
      agent.destroy();
      held.releaseAll();
      await held.app.close();
    }
  });

  it('does not cut off a response still being written when another one completes', async () => {
    // Larger than the loopback socket buffers, so it backs up while unread.
    const large = Buffer.alloc(16 * 1024 * 1024, 120);
    const held = await appWithHeldRoutes({ small: '{"ok":true}', large });
    const smallAgent = new Agent({ keepAlive: true });
    const largeAgent = new Agent({ keepAlive: true });
    try {
      const small = get(held.port, smallAgent, 'small');
      const slow = get(held.port, largeAgent, 'large', { paused: true });
      await held.entered('small');
      await held.entered('large');

      const closing = held.app.close();
      await closeStarted(held.app);
      // The large response is ended but stays queued behind a client that
      // is not reading, when the small response completes.
      held.release('large');
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      held.release('small');
      await expect(small.response).resolves.toMatchObject({ status: 200 });
      await new Promise((resolve) => { setTimeout(resolve, 100); });

      slow.resume();
      await expect(slow.response).resolves.toMatchObject({ status: 200, length: large.length });
      expect(await outcomeWithin(closing, 2_000)).toBe('resolved');
    } finally {
      smallAgent.destroy();
      largeAgent.destroy();
      held.releaseAll();
      await held.app.close();
    }
  });

  it('closes a keep-alive connection whose streamed response began before closing', async () => {
    const app = await loadApp();
    const stream = new PassThrough();
    app.get('/stream', async (_request, reply) => reply.type('text/plain').send(stream));
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as AddressInfo;
    const agent = new Agent({ keepAlive: true });
    try {
      let firstChunk!: () => void;
      const headersAndFirstChunk = new Promise<void>((resolve) => { firstChunk = resolve; });
      const response = new Promise<{ connection: string | undefined; body: string }>((resolve, reject) => {
        httpRequest({ host: '127.0.0.1', port, path: '/stream', agent }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => { body += chunk; firstChunk(); });
          res.on('end', () => resolve({ connection: res.headers.connection, body }));
          res.on('error', reject);
        }).on('error', reject).end();
      });
      stream.write('first ');
      await headersAndFirstChunk;

      // The headers (keep-alive) went out before closing began.
      const closing = app.close();
      await closeStarted(app);
      stream.end('last');
      await expect(response).resolves.toEqual({ connection: 'keep-alive', body: 'first last' });
      expect(await outcomeWithin(closing, 2_000)).toBe('resolved');
    } finally {
      agent.destroy();
      stream.destroy();
      await app.close();
    }
  });

  it('answers every pipelined request before closing the connection', async () => {
    const held = await appWithHeldRoutes({ one: 'first', two: 'second' });
    const socket = connect(held.port, '127.0.0.1');
    try {
      let received = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => { received += chunk; });
      const ended = new Promise<void>((resolve) => { socket.once('close', () => resolve()); });
      socket.write(
        'GET /held/one HTTP/1.1\r\nHost: localhost\r\n\r\n'
        + 'GET /held/two HTTP/1.1\r\nHost: localhost\r\n\r\n',
      );
      await held.entered('one');

      const closing = held.app.close();
      await closeStarted(held.app);
      held.release('one');
      await vi.waitFor(() => expect(received).toContain('first'));
      await held.entered('two');
      held.release('two');

      await ended;
      expect(received.match(/HTTP\/1\.1 200/g)).toHaveLength(2);
      expect(received).toContain('second');
      expect(await outcomeWithin(closing, 2_000)).toBe('resolved');
    } finally {
      socket.destroy();
      held.releaseAll();
      await held.app.close();
    }
  });

  it('closes cleanly after a pipelined client disconnects while the first request is in flight', async () => {
    const held = await appWithHeldRoutes({ one: 'first', two: 'second' });
    const socket = connect(held.port, '127.0.0.1');
    try {
      socket.on('error', () => {});
      const closed = new Promise<void>((resolve) => { socket.once('close', () => resolve()); });
      socket.write(
        'GET /held/one HTTP/1.1\r\nHost: localhost\r\n\r\n'
        + 'GET /held/two HTTP/1.1\r\nHost: localhost\r\n\r\n',
      );
      await held.entered('one');
      await held.entered('two');

      // Disconnect while request 1 is awaiting async work: Node destroys the
      // socket and response 1, while response 2 never attaches to the socket
      // or emits 'close' even after its handler completes.
      socket.resetAndDestroy();
      await closed;
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      held.releaseAll();
      await new Promise((resolve) => { setTimeout(resolve, 50); });

      const closing = held.app.close();
      expect(await outcomeWithin(closing, 2_000)).toBe('resolved');
    } finally {
      socket.destroy();
      held.releaseAll();
      await outcomeWithin(held.app.close(), 500);
    }
  });

  it('waits for a response on every address a localhost bind listens on', async () => {
    const app = await loadApp();
    const releases = new Map<string, () => void>();
    const entered = new Map<string, Promise<void>>();
    const enteredBy = new Map<string, () => void>();
    for (const name of ['primary', 'secondary']) {
      entered.set(name, new Promise<void>((resolve) => { enteredBy.set(name, resolve); }));
      const released = new Promise<void>((resolve) => { releases.set(name, resolve); });
      app.get(`/held/${name}`, async () => {
        enteredBy.get(name)!();
        await released;
        return { name };
      });
    }
    await app.listen({ host: 'localhost', port: 0 });
    const addresses = app.addresses() as AddressInfo[];
    const primary = app.server.address() as AddressInfo;
    const secondary = addresses.find((entry) => entry.address !== primary.address);
    const agent = new Agent({ keepAlive: true });
    try {
      if (secondary === undefined) return; // A single-stack host binds one address.
      const read = (address: string, name: string) => new Promise<string>((resolve, reject) => {
        httpRequest({ host: address, port: primary.port, path: `/held/${name}`, agent }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => { body += chunk; });
          res.on('end', () => resolve(body));
          res.on('error', reject);
        }).on('error', reject).end();
      });
      const onPrimary = read(primary.address, 'primary');
      const onSecondary = read(secondary.address, 'secondary');
      await entered.get('primary');
      await entered.get('secondary');

      const closing = app.close();
      await closeStarted(app);
      releases.get('primary')!();
      await expect(onPrimary).resolves.toBe('{"name":"primary"}');
      // Fastify closes its secondary server without waiting for it.
      expect(await outcomeWithin(closing, 300)).toBe('pending');

      releases.get('secondary')!();
      await expect(onSecondary).resolves.toBe('{"name":"secondary"}');
      expect(await outcomeWithin(closing, 2_000)).toBe('resolved');
    } finally {
      agent.destroy();
      for (const release of releases.values()) release();
      await app.close();
    }
  });
});
