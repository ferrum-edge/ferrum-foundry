import { Agent, createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo, Socket } from 'node:net';
import { gzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const BEARER_PATTERN = /^Bearer /;
// Read independently of server/version.ts, so a release bump needs no edit here
// and a version reported as 'unknown' still fails.
const PACKAGE_VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
).version;

const BFF_TOKEN = 'proxy-test-bff-token-is-long-enough-123';
const JWT_SECRET = 'proxy-test-jwt-secret-is-long-enough-123';
const snapshot: Record<string, string | undefined> = {};
const observed: Array<{
  url: string;
  body: string;
  authorization?: string;
  acceptEncoding?: string;
  provisionedBy?: string | string[];
}> = [];
const GZIP_RESPONSE = JSON.stringify({ ok: true, payload: 'x'.repeat(4096) });
// Upstream requests whose body never finished arriving because the BFF cut them
// off. `complete` is the only reliable signal here: an aborted upload may either
// error the request stream or simply stop, depending on how the peer went away.
const abandonedUploads: string[] = [];

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function gatewayHandler(request: IncomingMessage, response: ServerResponse): void {
  request.once('close', () => {
    if (!request.complete) abandonedUploads.push(request.url ?? '');
  });
  if (request.url?.startsWith('/reject-unread')) {
    // Refuse before reading the body, as an auth, role, or read-only check does.
    response.statusCode = 400;
    response.setHeader('content-type', 'application/json');
    response.end('{"error":"rejected before reading the body"}');
    return;
  }
  void (async () => {
    observed.push({
      url: request.url ?? '',
      body: await readBody(request),
      authorization: request.headers.authorization,
      acceptEncoding: request.headers['accept-encoding'],
      provisionedBy: request.headers['x-ferrum-provisioned-by'],
    });
    if (request.url?.startsWith('/slow-headers')) {
      setTimeout(() => response.end('{"ok":true}'), 250);
      return;
    }
    if (
      request.url?.startsWith('/restore') ||
      request.url?.startsWith('/backup') ||
      request.url?.startsWith('/config/apply-status') ||
      request.url === '/admin/tls/acme/orders/test/finalize'
    ) {
      setTimeout(() => {
        response.setHeader('content-type', 'application/json');
        response.end('{"restored":true}');
      }, 250);
      return;
    }
    if (request.url?.startsWith('/namespace-unserved/')) {
      // The closed marker Edge sets on an accepted mutation to a namespace
      // its data plane does not route, or a malformed value to be dropped.
      response.setHeader('content-type', 'application/json');
      response.setHeader('x-ferrum-namespace-unserved', request.url.slice('/namespace-unserved/'.length));
      response.end('{"ok":true}');
      return;
    }
    if (request.url?.startsWith('/redirect')) {
      // Back at this same gateway, so a followed redirect would be observed.
      // A 307 of a streamed POST body fails even when redirects are followed;
      // a 303 becomes a GET, which would go through.
      response.statusCode = request.method === 'POST' ? 303 : 307;
      response.setHeader('location', '/redirect-target');
      response.end();
      return;
    }
    if (request.url?.startsWith('/created-at')) {
      response.statusCode = 201;
      response.setHeader('content-type', 'application/json');
      response.setHeader('location', new URL(request.url, 'http://gateway').searchParams.get('location') ?? '');
      response.end('{"ok":true}');
      return;
    }
    if (request.url?.startsWith('/truncated')) {
      // A complete-looking prefix of a list whose remainder never arrives.
      response.setHeader('content-type', 'application/json');
      response.write('{"data":["first"]', () => response.destroy());
      return;
    }
    if (request.url?.startsWith('/unauthorized')) {
      response.statusCode = 401;
      response.end('{"error":"bad gateway jwt"}');
      return;
    }
    if (request.url?.startsWith('/active-content')) {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end('<script>alert(1)</script>');
      return;
    }
    if (request.url?.startsWith('/ambiguous-content-type')) {
      // What duplicate upstream Content-Type headers combine into: browser
      // MIME extraction honors the trailing type, not the JSON prefix.
      response.setHeader('content-type', 'application/json; charset=utf-8, text/javascript');
      response.end('alert(1)');
      return;
    }
    if (request.url?.startsWith('/script-content')) {
      response.setHeader('content-type', 'Text/JavaScript; Charset=UTF-8');
      response.end('alert(1)');
      return;
    }
    if (request.url?.startsWith('/error-page')) {
      response.statusCode = 502;
      response.setHeader('content-type', 'text/html');
      response.end('<html><body>Bad Gateway</body></html>');
      return;
    }
    if (request.url?.startsWith('/json-charset')) {
      response.setHeader('content-type', 'Application/JSON; Charset=UTF-8');
      response.end('{"ok":true}');
      return;
    }
    if (request.url?.startsWith('/untyped')) {
      response.end('{"ok":true}');
      return;
    }
    if (request.url?.startsWith('/cacheable')) {
      response.setHeader('content-type', 'application/json');
      response.setHeader('cache-control', 'public, max-age=600');
      response.setHeader('expires', 'Thu, 01 Jan 2099 00:00:00 GMT');
      response.end('{"ok":true}');
      return;
    }
    if (request.url === '/health') {
      // Readiness accepts only a gateway health snapshot.
      response.setHeader('content-type', 'application/json');
      response.end('{"status":"ok","ready":true}');
      return;
    }
    if (request.url?.startsWith('/gzip')) {
      const compressed = gzipSync(GZIP_RESPONSE);
      response.setHeader('content-type', 'application/json');
      response.setHeader('content-encoding', 'gzip');
      response.setHeader('content-length', String(compressed.length));
      response.end(compressed);
      return;
    }
    response.setHeader('content-type', 'application/json');
    response.setHeader('etag', '"fixture"');
    response.setHeader('x-ferrum-config-cursor', '7:42');
    response.setHeader('x-data-source', 'cached');
    response.setHeader('location', '/resources/fixture');
    response.setHeader('set-cookie', 'upstream-secret=must-not-pass');
    response.end('{"ok":true}');
  })().catch(() => response.destroy());
}

const gateway = createServer(gatewayHandler);
let app: FastifyInstance;
let sessionHeaders: Record<string, string>;

beforeAll(async () => {
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const port = (gateway.address() as AddressInfo).port;
  const env = {
    FERRUM_ADMIN_URL: `http://127.0.0.1:${port}`,
    FERRUM_JWT_SECRET: JWT_SECRET,
    FERRUM_BFF_AUTH_TOKEN: BFF_TOKEN,
    FERRUM_JWT_NAMESPACES: '*',
    FERRUM_SECURE_COOKIES: 'false',
    FERRUM_READ_TIMEOUT: '100',
    FERRUM_WRITE_TIMEOUT: '100',
    FERRUM_UPLOAD_TIMEOUT: '1000',
  };
  for (const [key, value] of Object.entries(env)) {
    snapshot[key] = process.env[key];
    process.env[key] = value;
  }
  vi.resetModules();
  const { buildApp } = await import('./app.js');
  app = await buildApp({ serveStatic: false, logger: false });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { token: BFF_TOKEN },
  });
  const { csrfToken } = login.json() as { csrfToken: string };
  sessionHeaders = {
    cookie: login.cookies.map((entry) => `${entry.name}=${entry.value}`).join('; '),
    'x-csrf-token': csrfToken,
  };
});

async function slowStreamingUpload(path: string): Promise<{ statusCode: number; body: string }> {
  const port = (app.server.address() as AddressInfo).port;
  let request: ReturnType<typeof httpRequest>;
  const response = new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    request = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/octet-stream' },
    }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      incoming.on('end', () => resolve({
        statusCode: incoming.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.on('error', reject);
  });

  request!.write('first');
  await new Promise((resolve) => setTimeout(resolve, 70));
  request!.write('second');
  await new Promise((resolve) => setTimeout(resolve, 70));
  request!.end('third');
  return response;
}

// A body that keeps making progress and never ends: exactly the shape the idle
// timer alone cannot bound. `intervalMs` stays below FERRUM_WRITE_TIMEOUT so the
// stream is never idle; a null interval sends one chunk and then goes quiet.
async function trickleUpload(
  path: string,
  intervalMs: number | null,
): Promise<{ statusCode: number; body: string }> {
  const port = (app.server.address() as AddressInfo).port;
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method: 'POST',
      headers: { ...sessionHeaders, 'content-type': 'application/octet-stream' },
    });
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const stopWriting = () => {
      if (timer) clearInterval(timer);
      timer = undefined;
    };
    const finish = (value: { statusCode: number; body: string }) => {
      if (settled) return;
      settled = true;
      stopWriting();
      request.destroy();
      resolve(value);
    };

    request.on('response', (incoming) => {
      // Stop writing as soon as the BFF has answered; further writes on a
      // half-closed socket would only raise noise the assertion does not need.
      stopWriting();
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      const done = () => finish({
        statusCode: incoming.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      incoming.on('end', done);
      incoming.on('close', done);
    });
    request.on('error', (error) => {
      if (settled) return;
      settled = true;
      stopWriting();
      reject(error);
    });

    request.write('x');
    if (intervalMs !== null) {
      timer = setInterval(() => request.write('x'), intervalMs);
      timer.unref();
    }
  });
}

async function rawGet(path: string): Promise<{ statusCode: number; body: string; cacheControl?: string }> {
  const port = (app.server.address() as AddressInfo).port;
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, headers: sessionHeaders }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      incoming.on('end', () => resolve({
        statusCode: incoming.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
        cacheControl: incoming.headers['cache-control'],
      }));
    });
    request.on('error', reject);
    request.end();
  });
}

interface KeepAliveOutcome {
  /** The response status, or 0 if nothing answered in time. */
  status: number;
  /**
   * The connection the agent assigned to this request. `ClientRequest.reusedSocket`
   * is not a witness: a request queued behind an upload that is still finishing
   * is handed the same socket directly and still reports `false` (#604).
   */
  socket?: Socket;
  /** The client-side error code, if the exchange failed before a response. */
  error?: string;
}

interface StalledUploadOutcome {
  status?: number;
  /** A client error seen before any response: the rejection was lost. */
  errorBeforeResponse?: string;
  /** A client error seen after the response: the server closed a stalled sender. */
  errorAfterResponse?: string;
}

/** Send on one keep-alive socket and report exactly what the client saw. */
function keepAliveRequest(
  agent: Agent,
  method: string,
  path: string,
  body?: Buffer,
  target: { port: number; headers: Record<string, string>; timeoutMs?: number } = {
    port: (app.server.address() as AddressInfo).port,
    headers: sessionHeaders,
  },
): Promise<KeepAliveOutcome> {
  return new Promise((resolve) => {
    let socket: Socket | undefined;
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port: target.port,
        path,
        method,
        agent,
        headers: {
          ...target.headers,
          ...(body && { 'content-type': 'application/json', 'content-length': String(body.length) }),
        },
      },
      (incoming) => {
        incoming.resume();
        incoming.on('end', () => resolve({ status: incoming.statusCode ?? 0, socket }));
      },
    );
    const timer = setTimeout(() => {
      request.destroy();
      resolve({ status: 0, socket });
    }, target.timeoutMs ?? 2_000);
    timer.unref();
    request.on('error', (error: NodeJS.ErrnoException) => resolve({
      status: -1,
      socket,
      error: error.code ?? error.message,
    }));
    request.on('socket', (assigned: Socket) => {
      socket = assigned;
    });
    request.on('close', () => clearTimeout(timer));
    request.end(body);
  });
}

/**
 * The follow-up was answered on the upload's own connection. The agent never
 * hands out a socket the server closed, so the same object means the BFF kept
 * the connection open after discarding the unread remainder.
 */
function expectSameConnection(upload: KeepAliveOutcome, followUp: KeepAliveOutcome): void {
  expect(upload.socket).toBeDefined();
  expect(followUp.socket).toBe(upload.socket);
}

afterAll(async () => {
  await app.close();
  gateway.close();
  await once(gateway, 'close');
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('streaming gateway proxy', () => {
  it.each([60_000, 30_000])(
    'reuses the same dispatcher across waiting and ordinary requests at %s ms',
    async (readTimeout) => {
      const configModule = await import('./config.js');
      const transport = await import('./tls.js');
      const config = { ...configModule.loadConfig(), readTimeout };
      const configSpy = vi.spyOn(configModule, 'loadConfig').mockReturnValue(config);
      const dispatcher = transport.getDispatcher(config);
      const spy = vi.spyOn(transport, 'getDispatcher');
      try {
        for (const [method, path] of [
          ['POST', '/admin/tls/acme/orders/fixture/finalize'],
          ['GET', '/proxies'],
          ['GET', '/config/apply-status'],
          ['GET', '/proxies'],
        ] as const) {
          const response = await app.inject({
            method,
            url: `/api/proxy${path}`,
            headers: sessionHeaders,
          });
          expect(response.statusCode).toBe(200);
        }
        expect(spy).toHaveBeenCalledTimes(4);
        for (const result of spy.mock.results) expect(result.value).toBe(dispatcher);
        expect(dispatcher.closed).toBe(false);
      } finally {
        spy.mockRestore();
        configSpy.mockRestore();
      }
    },
  );

  it('separates liveness from authenticated downstream readiness', async () => {
    const live = await app.inject({ method: 'GET', url: '/api/health/live', headers: sessionHeaders });
    expect(live.statusCode).toBe(200);
    expect(live.json()).toMatchObject({ status: 'ok', version: PACKAGE_VERSION });

    const ready = await app.inject({ method: 'GET', url: '/api/health/ready', headers: sessionHeaders });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({
      ready: true,
      version: PACKAGE_VERSION,
      components: { bff: { status: 'ok' }, gateway: { status: 'ok', httpStatus: 200 } },
    });
    expect(observed.some(({ url }) => url === '/namespaces?offset=0&limit=1')).toBe(true);
  });

  it('tells an unauthenticated probe only the verdict (#592)', async () => {
    for (const url of ['/api/health', '/api/health/live']) {
      const live = await app.inject({ method: 'GET', url });
      expect(live.statusCode).toBe(200);
      expect(live.json()).toEqual({ status: 'ok' });
    }

    const ready = await app.inject({ method: 'GET', url: '/api/health/ready' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: 'ready', ready: true });
  });

  it('answers no cross-origin request outside production (#590)', async () => {
    const simple = await app.inject({
      method: 'GET',
      url: '/api/health/live',
      headers: { origin: 'https://attacker.example' },
    });
    expect(simple.statusCode).toBe(200);
    expect(simple.headers['access-control-allow-origin']).toBeUndefined();

    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/auth/session',
      headers: {
        origin: 'https://attacker.example',
        'access-control-request-method': 'GET',
      },
    });
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('applies baseline browser hardening headers to API responses', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health/live' });
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['permissions-policy']).toContain('camera=()');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['strict-transport-security']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('authenticates before parsing malformed JSON', async () => {
    const before = observed.length;
    const response = await app.inject({
      method: 'POST',
      url: '/api/proxy/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{ malformed',
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'Unauthorized' });
    expect(observed).toHaveLength(before);
  });

  it('rejects encoded and unencoded dot segments before contacting the gateway', async () => {
    const before = observed.length;
    for (const path of [
      '/api/proxy/admin/tls/../../echo',
      '/api/proxy/admin/tls/%2e%2e/%2e%2e/echo',
      '/api/proxy/admin/tls/%252e%252e/%252e%252e/echo',
    ]) {
      const response = await rawGet(path);
      expect(response.statusCode).toBe(400);
      expect(JSON.parse(response.body)).toEqual({
        error: 'Bad Request',
        code: 'FERRUM_BFF_UNSAFE_PATH',
      });
    }
    expect(observed).toHaveLength(before);
  });

  it('replaces a gateway caching header with no-store on proxied reads', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/proxy/cacheable',
      headers: sessionHeaders,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers.expires).toBeUndefined();
  });

  it('classifies an encoded API prefix from the matched route', async () => {
    const response = await rawGet('/%61pi/proxy/echo');
    expect(response.statusCode).toBe(200);
    expect(response.cacheControl).toBe('no-store');
    expect(observed.at(-1)?.url).toBe('/echo');
  });

  it('closes a sender that stalls after its upload was rejected unread', async () => {
    const port = (app.server.address() as AddressInfo).port;
    const started = Date.now();
    const outcome = await new Promise<StalledUploadOutcome>((resolve) => {
      const request = httpRequest({
        host: '127.0.0.1',
        port,
        path: '/api/proxy/reject-unread',
        method: 'PUT',
        headers: {
          ...sessionHeaders,
          'content-type': 'application/json',
          'content-length': '1900000',
        },
      });
      const seen: StalledUploadOutcome = {};
      request.on('response', (incoming) => {
        seen.status = incoming.statusCode;
        incoming.resume();
      });
      request.on('error', (error: NodeJS.ErrnoException) => {
        const code = error.code ?? error.message;
        if (seen.status === undefined) seen.errorBeforeResponse = code;
        else seen.errorAfterResponse = code;
      });
      request.on('close', () => resolve(seen));
      // Promise far more than is sent, then go quiet: the drain must give up
      // on this sender rather than hold its connection open indefinitely.
      request.write(Buffer.alloc(64 * 1024, 'a'));
    });
    // The rejection is delivered before the connection goes away. On a loaded
    // runner the 100ms upload bound can fire before the gateway's refusal is
    // relayed, so either answer counts; what matters is that one arrived.
    expect(outcome.errorBeforeResponse).toBeUndefined();
    expect([400, 504]).toContain(outcome.status);
    // Only once that response was observed is a reset of the unfinished write
    // an expected consequence of the server closing a stalled sender.
    if (outcome.errorAfterResponse !== undefined) {
      expect(['ECONNRESET', 'EPIPE']).toContain(outcome.errorAfterResponse);
    }
    // The drain's idle bound closes this sender within the remaining route budget.
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('delivers the 401 to a slow unauthenticated upload before closing it', async () => {
    // A legitimate 3 MB upload arriving slowly, refused because the session
    // expired. FERRUM_WRITE_TIMEOUT is 100ms here, so the drain gives up long
    // before the body ends; the 401 must reach the client before it does.
    const port = (app.server.address() as AddressInfo).port;
    const total = 3 * 1024 * 1024;
    const outcome = await new Promise<StalledUploadOutcome>((resolve) => {
      const request = httpRequest({
        host: '127.0.0.1',
        port,
        path: '/api/proxy/echo',
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'content-length': String(total) },
      });
      const seen: StalledUploadOutcome = {};
      const chunk = Buffer.alloc(64 * 1024, 'a');
      let sent = 0;
      const send = () => {
        if (request.destroyed || sent >= total) return;
        sent += chunk.length;
        if (sent >= total) request.end(chunk);
        else request.write(chunk);
      };
      const timer = setInterval(send, 50);
      timer.unref();
      request.on('response', (incoming) => {
        seen.status = incoming.statusCode;
        incoming.resume();
      });
      request.on('error', (error: NodeJS.ErrnoException) => {
        const code = error.code ?? error.message;
        if (seen.status === undefined) seen.errorBeforeResponse = code;
        else seen.errorAfterResponse = code;
      });
      request.on('close', () => {
        clearInterval(timer);
        resolve(seen);
      });
      send();
    });
    expect(outcome.errorBeforeResponse).toBeUndefined();
    expect(outcome.status).toBe(401);
    // The remainder outlasts the drain, so the connection is then closed under
    // the unfinished write.
    if (outcome.errorAfterResponse !== undefined) {
      expect(['ECONNRESET', 'EPIPE']).toContain(outcome.errorAfterResponse);
    }
  });

  it('closes the connection after an upload-timeout response without draining the remainder', async () => {
    const before = abandonedUploads.length;
    const port = (app.server.address() as AddressInfo).port;
    // An API-spec upload, because its whole-body deadline (FERRUM_UPLOAD_TIMEOUT,
    // 1000ms here) sits well beyond the 100ms idle bound. On an ordinary route
    // both bounds equal FERRUM_WRITE_TIMEOUT and are armed together, so which
    // one fires first would be a race rather than the idle path under test.
    const outcome = await new Promise<{ status: number; body: string; closed: boolean }>(
      (resolve, reject) => {
        const request = httpRequest({
          host: '127.0.0.1',
          port,
          path: '/api/proxy/api-specs',
          method: 'POST',
          headers: {
            ...sessionHeaders,
            'content-type': 'application/octet-stream',
            'content-length': '1900000',
          },
        });
        let status = 0;
        let body = '';
        let responseEnded = false;
        let requestClosed = false;
        const finish = () => {
          if (responseEnded && requestClosed) resolve({ status, body, closed: true });
        };
        request.on('response', (incoming) => {
          status = incoming.statusCode ?? 0;
          incoming.setEncoding('utf8');
          incoming.on('data', (chunk: string) => {
            body += chunk;
          });
          incoming.on('end', () => {
            responseEnded = true;
            finish();
          });
        });
        request.on('close', () => {
          requestClosed = true;
          finish();
        });
        request.on('error', (error) => {
          if (status === 0) reject(error);
        });
        // Leave most of the declared body unsent. The idle upload timeout
        // should answer and close this connection instead of draining it.
        request.write(Buffer.alloc(64 * 1024, 'a'));
      },
    );

    expect(outcome.status).toBe(504);
    expect(JSON.parse(outcome.body)).toMatchObject({ phase: 'upload', reason: 'idle' });
    expect(outcome.closed).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(abandonedUploads.slice(before)).toContain('/api-specs');
  });

  it('enforces a small default streaming body limit without buffering the request', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/proxy/echo',
      headers: { ...sessionHeaders, 'content-type': 'text/plain' },
      payload: 'x'.repeat(2 * 1024 * 1024 + 1),
    });
    expect(response.statusCode).toBe(413);
    expect(response.json().code).toBe('FERRUM_BFF_BODY_LIMIT');
  });

  it('forwards exact request bytes with attributable contract-compliant JWT claims', async () => {
    const raw = '{"name":"unchanged formatting","count":2}';
    const response = await app.inject({
      method: 'POST',
      url: '/api/proxy/echo?apply=async',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      payload: raw,
    });
    expect(response.statusCode).toBe(200);
    const request = observed.at(-1);
    expect(request?.url).toBe('/echo?apply=async');
    expect(request?.body).toBe(raw);
    const token = request?.authorization?.replace(BEARER_PATTERN, '');
    expect(token).toBeTruthy();
    expect(decodeJwt(token as string)).toMatchObject({
      sub: 'ferrum-foundry-static',
      role: 'admin',
    });
  });

  it.each([
    ['POST', '/proxies', '{"labels":{"team":"platform"}}'],
    ['POST', '/batch', '{"proxies":[]}'],
    ['POST', '/restore?confirm=true', '{"version":"1"}'],
    ['POST', '/api-specs', 'openapi: 3.1.0\n'],
    ['PUT', '/api-specs/spec-id', 'openapi: 3.1.0\n'],
  ] as const)(
    'attributes %s %s without changing upload bytes or accepting a spoofed header',
    async (method, path, payload) => {
      const response = await app.inject({
        method,
        url: `/api/proxy${path}`,
        headers: {
          ...sessionHeaders,
          'content-type': 'application/yaml',
          'x-ferrum-provisioned-by': 'spoofed-client',
        },
        payload,
      });
      expect(response.statusCode).toBe(200);
      expect(observed.at(-1)).toMatchObject({ body: payload, provisionedBy: 'ferrum-foundry' });
    },
  );

  it('preserves reviewed response metadata while stripping upstream cookies', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/proxy/echo',
      headers: sessionHeaders,
    });
    expect(response.headers.etag).toBe('"fixture"');
    expect(response.headers['x-ferrum-config-cursor']).toBe('7:42');
    expect(response.headers['x-data-source']).toBe('cached');
    expect(response.headers.location).toBe('/api/proxy/resources/fixture');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it.each(['GET', 'POST'] as const)('refuses a gateway redirect of a %s instead of resending its token', async (method) => {
    const arrived = observed.length;
    const response = await app.inject({
      method,
      url: '/api/proxy/redirect',
      headers: { ...sessionHeaders, ...(method === 'POST' && { 'content-type': 'application/json' }) },
      ...(method === 'POST' && { payload: '{"secret":"value"}' }),
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({ error: 'Bad Gateway', code: 'FERRUM_BFF_UPSTREAM_FAILURE' });
    expect(response.headers.location).toBeUndefined();
    expect(observed.slice(arrived).map(({ url }) => url)).toEqual(['/redirect']);
  });

  it('rewrites a Location only when it stays on the gateway origin', async () => {
    const gatewayOrigin = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    const locationFor = async (location: string) => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/proxy/created-at?location=${encodeURIComponent(location)}`,
        headers: sessionHeaders,
      });
      expect(response.statusCode, location).toBe(201);
      return response.headers.location;
    };
    expect(await locationFor(`${gatewayOrigin}/proxies/p1?view=full`)).toBe('/api/proxy/proxies/p1?view=full');
    for (const location of [
      'https://evil.example/phish',
      '//evil.example/phish',
      'http://127.0.0.1:1/proxies/p1',
      'javascript:alert(1)',
      'http://[',
    ]) {
      expect(await locationFor(location), location).toBeUndefined();
    }
  });

  it('breaks the download when the gateway drops mid-body, never ending it as complete', async () => {
    const port = (app.server.address() as AddressInfo).port;
    const outcome = await new Promise<{ complete: boolean; body: string }>((resolve, reject) => {
      const request = httpRequest(
        { host: '127.0.0.1', port, path: '/api/proxy/truncated', headers: sessionHeaders },
        (incoming) => {
          let body = '';
          incoming.setEncoding('utf8');
          incoming.on('data', (chunk: string) => { body += chunk; });
          incoming.on('error', () => undefined);
          incoming.on('close', () => resolve({ complete: incoming.complete, body }));
        },
      );
      request.on('error', reject);
      request.end();
    });
    expect(outcome).toEqual({ complete: false, body: '{"data":["first"]' });
  });

  it('forwards the unserved-namespace marker only with its closed value (#708)', async () => {
    const send = (value: string) => app.inject({
      method: 'POST',
      url: `/api/proxy/namespace-unserved/${value}`,
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      payload: '{}',
    });
    const marked = await send('true');
    expect(marked.statusCode).toBe(200);
    expect(marked.headers['x-ferrum-namespace-unserved']).toBe('true');

    for (const value of ['false', 'TRUE', 'yes', '1']) {
      const response = await send(value);
      expect(response.statusCode).toBe(200);
      expect(response.headers['x-ferrum-namespace-unserved']).toBeUndefined();
    }
  });

  it('cannot serve upstream active content in the console origin', async () => {
    // A document-capable upstream type is relabeled and sandboxed, so a
    // direct navigation or sniffing can never execute it (#601).
    const active = await app.inject({
      method: 'GET',
      url: '/api/proxy/active-content',
      headers: sessionHeaders,
    });
    expect(active.statusCode).toBe(200);
    expect(active.headers['content-type']).toBe('application/octet-stream');
    expect(active.headers['x-content-type-options']).toBe('nosniff');
    expect(active.headers['content-security-policy']).toBe('sandbox');
    expect(active.body).toBe('<script>alert(1)</script>');

    // A body with no upstream content type gets an explicit safe type
    // instead of being left to browser sniffing.
    const untyped = await app.inject({
      method: 'GET',
      url: '/api/proxy/untyped',
      headers: sessionHeaders,
    });
    expect(untyped.statusCode).toBe(200);
    expect(untyped.headers['content-type']).toBe('application/octet-stream');
    expect(untyped.headers['x-content-type-options']).toBe('nosniff');
    expect(untyped.headers['content-security-policy']).toBe('sandbox');

    // Genuine API media types pass through unchanged.
    const json = await app.inject({
      method: 'GET',
      url: '/api/proxy/echo',
      headers: sessionHeaders,
    });
    expect(json.headers['content-type']).toBe('application/json');
    expect(json.headers['x-content-type-options']).toBe('nosniff');
    expect(json.headers['content-security-policy']).toBe('sandbox');
  });

  it('canonicalizes ambiguous upstream content types instead of forwarding them', async () => {
    // A combined value whose JSON prefix validates but whose trailing type
    // a browser would extract must not pass through verbatim (#601).
    const ambiguous = await app.inject({
      method: 'GET',
      url: '/api/proxy/ambiguous-content-type',
      headers: sessionHeaders,
    });
    expect(ambiguous.headers['content-type']).toBe('application/octet-stream');
    expect(ambiguous.headers['x-content-type-options']).toBe('nosniff');
    expect(ambiguous.headers['content-security-policy']).toBe('sandbox');

    const script = await app.inject({
      method: 'GET',
      url: '/api/proxy/script-content',
      headers: sessionHeaders,
    });
    expect(script.headers['content-type']).toBe('application/octet-stream');

    // An upstream error page is relabeled on error statuses too.
    const errorPage = await app.inject({
      method: 'GET',
      url: '/api/proxy/error-page',
      headers: sessionHeaders,
    });
    expect(errorPage.statusCode).toBe(502);
    expect(errorPage.headers['content-type']).toBe('application/octet-stream');
    expect(errorPage.headers['content-security-policy']).toBe('sandbox');

    // Case and a well-formed charset canonicalize to a single media type.
    const charset = await app.inject({
      method: 'GET',
      url: '/api/proxy/json-charset',
      headers: sessionHeaders,
    });
    expect(charset.headers['content-type']).toBe('application/json; charset=utf-8');
  });

  it('streams a decoded upstream response without forwarding its compressed length', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/proxy/gzip',
      headers: sessionHeaders,
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(GZIP_RESPONSE);
    expect(observed.at(-1)?.acceptEncoding).toBe('identity');
  });

  it('distinguishes an upstream gateway 401 from a BFF session failure', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/proxy/unauthorized',
      headers: sessionHeaders,
    });
    expect(response.statusCode).toBe(401);
    expect(response.headers['x-ferrum-auth-layer']).toBe('gateway');
  });

  it('returns a stable timeout code when response headers exceed the normal deadline', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/proxy/slow-headers',
      headers: sessionHeaders,
    });
    expect(response.statusCode).toBe(504);
    expect(response.json()).toMatchObject({ code: 'FERRUM_BFF_TIMEOUT', phase: 'response' });
  });

  it('lets backup generation outlast the normal read timeout', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/proxy/backup',
      headers: sessionHeaders,
    });
    expect(response.statusCode).toBe(200);
  });

  it('uses the explicit long-running restore policy instead of the normal read timeout', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/proxy/restore',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      payload: '{"version":1}',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ restored: true });
  });

  it.each([
    ['GET', '/config/apply-status?epoch=1&sequence=9&wait_ms=25000'],
    ['POST', '/admin/tls/acme/orders/test/finalize'],
  ] as const)('lets %s %s outlast a lower deployment read timeout', async (method, path) => {
    const response = await app.inject({
      method,
      url: `/api/proxy${path}`,
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      ...(method === 'POST' && { payload: '{"poll_timeout_seconds":600}' }),
    });
    expect(response.statusCode).toBe(200);
  });

  it('lets a progressing upload outlast the idle timeout but not the absolute budget', async () => {
    // Chunks 70ms apart never leave the stream idle for the 100ms write
    // timeout, and the whole body still lands well inside the 1000ms absolute
    // upload budget, so progress is rewarded only up to that budget.
    const response = await slowStreamingUpload('/api/proxy/api-specs');
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    expect(observed.at(-1)?.body).toBe('firstsecondthird');
  });

  it('aborts a large upload that keeps progressing past the absolute deadline', async () => {
    const before = abandonedUploads.length;
    const started = Date.now();
    const response = await trickleUpload('/api/proxy/restore', 50);
    const elapsed = Date.now() - started;

    expect(response.statusCode).toBe(504);
    expect(JSON.parse(response.body)).toEqual({
      error: 'Gateway Timeout',
      code: 'FERRUM_BFF_TIMEOUT',
      phase: 'upload',
      reason: 'deadline',
    });
    // Bounded by FERRUM_UPLOAD_TIMEOUT, not by the idle timer the trickle keeps
    // resetting, and not by anything the client can extend.
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(3000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(abandonedUploads.slice(before)).toContain('/restore');

    // The permit came back, so the capped restore pool is not pinned.
    const next = await app.inject({
      method: 'POST',
      url: '/api/proxy/restore',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      payload: '{"version":1}',
    });
    expect(next.statusCode).toBe(200);
  });

  it('bounds an ordinary route body by the write timeout even while it progresses', async () => {
    const started = Date.now();
    const response = await trickleUpload('/api/proxy/echo', 40);
    const elapsed = Date.now() - started;

    expect(response.statusCode).toBe(504);
    expect(JSON.parse(response.body)).toMatchObject({ phase: 'upload', reason: 'deadline' });
    expect(elapsed).toBeLessThan(1000);
  });

  it('still reports a stalled upload as an idle timeout', async () => {
    const response = await trickleUpload('/api/proxy/api-specs', null);
    expect(response.statusCode).toBe(504);
    expect(JSON.parse(response.body)).toMatchObject({ phase: 'upload', reason: 'idle' });
  });

  it('bounds concurrent large uploads and provides retry guidance', async () => {
    const request = () => app.inject({
      method: 'POST',
      url: '/api/proxy/restore',
      headers: { ...sessionHeaders, 'content-type': 'application/json' },
      payload: '{"version":1}',
    });
    const responses = await Promise.all([request(), request(), request()]);
    // One subject may hold only its per-principal large share (default 1 of
    // the global 2), so the second large permit stays available to others.
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 429, 429]);
    const rejected = responses.find((response) => response.statusCode === 429);
    expect(rejected?.headers['retry-after']).toBe('1');
    expect(rejected?.json()).toEqual({
      error: 'Too Many Requests',
      code: 'FERRUM_BFF_UPLOAD_CAPACITY',
      scope: 'principal_large',
    });
  });
});

describe('global in-flight upload capacity', () => {
  const capSnapshot: Record<string, string | undefined> = {};
  let capped: FastifyInstance;
  let cappedHeaders: Record<string, string>;

  beforeAll(async () => {
    // A separate instance, because the interesting case is a deployment
    // configured with a small global pool rather than the launch default.
    const overrides = { FERRUM_MAX_ACTIVE_UPLOADS: '2', FERRUM_READ_TIMEOUT: '5000' };
    for (const [key, value] of Object.entries(overrides)) {
      capSnapshot[key] = process.env[key];
      process.env[key] = value;
    }
    vi.resetModules();
    const { buildApp } = await import('./app.js');
    capped = await buildApp({ serveStatic: false, logger: false });
    const login = await capped.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token: BFF_TOKEN },
    });
    const { csrfToken } = login.json() as { csrfToken: string };
    cappedHeaders = {
      cookie: login.cookies.map((entry) => `${entry.name}=${entry.value}`).join('; '),
      'x-csrf-token': csrfToken,
    };
  });

  afterAll(async () => {
    await capped.close();
    for (const [key, value] of Object.entries(capSnapshot)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('bounds every body-bearing proxied request, not only the large-upload routes', async () => {
    const post = () => capped.inject({
      method: 'POST',
      url: '/api/proxy/slow-headers',
      headers: { ...cappedHeaders, 'content-type': 'application/json' },
      payload: '{"version":1}',
    });

    const first = post();
    const second = post();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const third = await post();
    expect(third.statusCode).toBe(429);
    expect(third.headers['retry-after']).toBe('1');
    expect(third.json()).toEqual({
      error: 'Too Many Requests',
      code: 'FERRUM_BFF_UPLOAD_CAPACITY',
      scope: 'all',
    });

    // A read carries no body, so it never occupies the upload pool.
    const read = await capped.inject({ method: 'GET', url: '/api/proxy/echo', headers: cappedHeaders });
    expect(read.statusCode).toBe(200);

    const inflight = await Promise.all([first, second]);
    expect(inflight.map((response) => response.statusCode)).toEqual([200, 200]);

    const after = await post();
    expect(after.statusCode).toBe(200);
  });
});

interface DrainedUploadOutcome {
  status?: number;
  errorBeforeResponse?: string;
  /** Milliseconds from the response arriving to the connection closing. */
  closedAfterResponseMs?: number;
}

describe('unread upload drains', () => {
  const drainSnapshot: Record<string, string | undefined> = {};
  let lingering: FastifyInstance;
  let lingeringHeaders: Record<string, string>;
  let lingeringClosed = false;

  beforeAll(async () => {
    // Generous upload bounds, so only the drain's own linger and byte cap, or
    // shutdown, can end a drain within these tests' timings.
    const overrides = { FERRUM_WRITE_TIMEOUT: '30000', FERRUM_UPLOAD_TIMEOUT: '60000' };
    for (const [key, value] of Object.entries(overrides)) {
      drainSnapshot[key] = process.env[key];
      process.env[key] = value;
    }
    vi.resetModules();
    const { buildApp } = await import('./app.js');
    lingering = await buildApp({ serveStatic: false, logger: false });
    await lingering.listen({ host: '127.0.0.1', port: 0 });
    const login = await lingering.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token: BFF_TOKEN },
    });
    const { csrfToken } = login.json() as { csrfToken: string };
    lingeringHeaders = {
      cookie: login.cookies.map((entry) => `${entry.name}=${entry.value}`).join('; '),
      'x-csrf-token': csrfToken,
    };
  });

  afterAll(async () => {
    if (!lingeringClosed) await lingering.close();
    for (const [key, value] of Object.entries(drainSnapshot)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  /**
   * Declare `declaredLength` bytes (or none, sending chunked, when it is
   * `null`), send one chunk, then either keep sending (`keepSending`) or go
   * quiet. `onResponse` runs once the status arrives. `headers` defaults to the
   * signed-in session's.
   */
  function unreadUpload(
    path: string,
    declaredLength: number | null,
    keepSending: boolean,
    onResponse?: () => void,
    headers: Record<string, string> = lingeringHeaders,
  ): Promise<DrainedUploadOutcome> {
    const port = (lingering.server.address() as AddressInfo).port;
    return new Promise((resolve) => {
      const request = httpRequest({
        host: '127.0.0.1',
        port,
        path,
        method: 'PUT',
        headers: {
          ...headers,
          'content-type': 'application/json',
          ...(declaredLength !== null && { 'content-length': String(declaredLength) }),
        },
      });
      const seen: DrainedUploadOutcome = {};
      let respondedAt: number | undefined;
      let timer: NodeJS.Timeout | undefined;
      request.on('response', (incoming) => {
        respondedAt = performance.now();
        seen.status = incoming.statusCode;
        incoming.resume();
        onResponse?.();
      });
      request.on('error', (error: NodeJS.ErrnoException) => {
        if (seen.status === undefined) seen.errorBeforeResponse = error.code ?? error.message;
      });
      request.on('close', () => {
        if (timer) clearInterval(timer);
        if (respondedAt !== undefined) seen.closedAfterResponseMs = performance.now() - respondedAt;
        resolve(seen);
      });
      const chunk = Buffer.alloc(64 * 1024, 'a');
      request.write(chunk);
      if (keepSending) {
        timer = setInterval(() => {
          if (!request.destroyed) request.write(chunk);
        }, 5);
        timer.unref();
      }
    });
  }

  it('lingers only briefly over a declared remainder beyond the drain byte cap', async () => {
    // 64 MiB against the 2 MiB route limit: refused before a byte is read.
    // The sender never stops, so only the oversize linger can end the drain;
    // without the cap it would run for the full drain linger instead.
    const outcome = await unreadUpload('/api/proxy/echo', 64 * 1024 * 1024, true);
    expect(outcome.errorBeforeResponse).toBeUndefined();
    expect(outcome.status).toBe(413);
    expect(outcome.closedAfterResponseMs).toBeLessThan(3_000);
  });

  it('does not strand a keep-alive connection when the gateway rejects an unread upload', async () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const target = {
      port: (lingering.server.address() as AddressInfo).port,
      headers: lingeringHeaders,
      timeoutMs: 30_000,
    };
    try {
      // The rejection must reach the client in full, and discarding the
      // remainder must leave the connection reusable for the next request.
      const upload = await keepAliveRequest(
        agent,
        'PUT',
        '/api/proxy/reject-unread',
        Buffer.alloc(1_900_000, 'a'),
        target,
      );
      expect(upload.status).toBe(400);
      const followUp = await keepAliveRequest(agent, 'GET', '/api/auth/session', undefined, target);
      expect(followUp.status).toBe(200);
      expectSameConnection(upload, followUp);
    } finally {
      agent.destroy();
    }
  });

  // Under the 100 ms FERRUM_WRITE_TIMEOUT of the suite above, the drain's
  // budget (the request's remaining write budget) could run out before a
  // loaded runner had read the 1.9 MB remainder, closing the connection the
  // follow-up is asserted to reuse. Here only the drain's own bounds apply.
  it('does not strand a keep-alive connection when the gateway is unreachable', async () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const target = {
      port: (lingering.server.address() as AddressInfo).port,
      headers: lingeringHeaders,
      timeoutMs: 30_000,
    };
    try {
      const configModule = await import('./config.js');
      const configSpy = vi.spyOn(configModule, 'loadConfig').mockReturnValue({
        ...configModule.loadConfig(),
        adminUrl: 'http://127.0.0.1:1',
      });
      let upload: KeepAliveOutcome;
      try {
        upload = await keepAliveRequest(
          agent,
          'PUT',
          '/api/proxy/proxies/unreachable',
          Buffer.alloc(1_900_000, 'a'),
          target,
        );
        expect(upload.status).toBe(502);
      } finally {
        configSpy.mockRestore();
      }
      // The next request on the same agent must be answered, not queued
      // behind an unread upload until the server's request timeout, and on
      // the same connection, because the BFF discarded the unread remainder.
      const followUp = await keepAliveRequest(agent, 'GET', '/api/auth/session', undefined, target);
      expect(followUp.status).toBe(200);
      expectSameConnection(upload, followUp);
    } finally {
      agent.destroy();
    }
  });

  // Refusals from an onRequest hook never reach the proxy handler. Without a
  // bound of the BFF's own, Node discards their bodies until the server's
  // request timeout, and the 401 is reachable without signing in (#468).
  it('bounds the drain of an upload refused before authentication', async () => {
    const outcome = await unreadUpload('/api/proxy/echo', 64 * 1024 * 1024, true, undefined, {});
    expect(outcome.errorBeforeResponse).toBeUndefined();
    expect(outcome.status).toBe(401);
    expect(outcome.closedAfterResponseMs).toBeLessThan(3_000);
  });

  // Undeclared, so only the bytes the drain counts can end it early. Node's own
  // discard, once started, hides those bytes from the drain.
  it('bounds the drain of a chunked upload refused before authentication', async () => {
    const outcome = await unreadUpload('/api/proxy/echo', null, true, undefined, {});
    expect(outcome.errorBeforeResponse).toBeUndefined();
    expect(outcome.status).toBe(401);
    expect(outcome.closedAfterResponseMs).toBeLessThan(3_000);
  });

  it('bounds the drain of an upload refused before authentication outside the proxy', async () => {
    const outcome = await unreadUpload('/api/settings', 64 * 1024 * 1024, true, undefined, {});
    expect(outcome.errorBeforeResponse).toBeUndefined();
    expect(outcome.status).toBe(401);
    expect(outcome.closedAfterResponseMs).toBeLessThan(3_000);
  });

  it('bounds the drain of an upload refused for upload capacity', async () => {
    const configModule = await import('./config.js');
    const configSpy = vi.spyOn(configModule, 'loadConfig').mockReturnValue({
      ...configModule.loadConfig(),
      maxLargeUploads: 0,
    });
    try {
      const outcome = await unreadUpload('/api/proxy/api-specs', 64 * 1024 * 1024, true);
      expect(outcome.errorBeforeResponse).toBeUndefined();
      expect(outcome.status).toBe(429);
      expect(outcome.closedAfterResponseMs).toBeLessThan(3_000);
    } finally {
      configSpy.mockRestore();
    }
  });

  it('counts the bytes it discards from a chunked upload refused before the handler', async () => {
    // Signed in, so the drain may linger its full 5 seconds; a sender that
    // never stops is cut short only by the byte cap, which needs the drain to
    // see what it discards.
    const configModule = await import('./config.js');
    const configSpy = vi.spyOn(configModule, 'loadConfig').mockReturnValue({
      ...configModule.loadConfig(),
      maxLargeUploads: 0,
    });
    try {
      const outcome = await unreadUpload('/api/proxy/api-specs', null, true);
      expect(outcome.errorBeforeResponse).toBeUndefined();
      expect(outcome.status).toBe(429);
      expect(outcome.closedAfterResponseMs).toBeLessThan(3_000);
    } finally {
      configSpy.mockRestore();
    }
  });

  it('keeps a keep-alive connection reusable after refusing an upload before authentication', async () => {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const target = {
      port: (lingering.server.address() as AddressInfo).port,
      headers: {},
      timeoutMs: 30_000,
    };
    try {
      const upload = await keepAliveRequest(
        agent,
        'PUT',
        '/api/proxy/echo',
        Buffer.alloc(1_900_000, 'a'),
        target,
      );
      expect(upload.status).toBe(401);
      const followUp = await keepAliveRequest(agent, 'GET', '/api/auth/session', undefined, target);
      expect(followUp.status).toBe(401);
      expectSameConnection(upload, followUp);
    } finally {
      agent.destroy();
    }
  });

  it('abandons a stalled drain when the server shuts down', async () => {
    let closedIn: number | undefined;
    let closing: Promise<void> | undefined;
    const outcome = await unreadUpload('/api/proxy/reject-unread', 1_900_000, false, () => {
      // Shut down while the drain waits on a sender that has gone quiet. A
      // draining connection is not idle, so this must not wait for the
      // drain's own bounds, or shutdown overruns FERRUM_SHUTDOWN_TIMEOUT.
      const started = performance.now();
      lingeringClosed = true;
      closing = lingering.close().then(() => {
        closedIn = performance.now() - started;
      });
    });
    await closing;
    expect(outcome.errorBeforeResponse).toBeUndefined();
    expect(outcome.status).toBe(400);
    expect(outcome.closedAfterResponseMs).toBeLessThan(1_000);
    expect(closedIn).toBeLessThan(1_000);
  });
});

describe('signed-out drain pool', () => {
  const poolSnapshot: Record<string, string | undefined> = {};
  let pooled: FastifyInstance;
  let pooledHeaders: Record<string, string>;

  beforeAll(async () => {
    // Two drain slots, so two signed-out senders fill the signed-out pool
    // (min(8, FERRUM_MAX_ACTIVE_UPLOADS)) and, were the pools shared, every
    // drain slot the instance has.
    const overrides = {
      FERRUM_MAX_ACTIVE_UPLOADS: '2',
      FERRUM_WRITE_TIMEOUT: '30000',
      FERRUM_UPLOAD_TIMEOUT: '60000',
    };
    for (const [key, value] of Object.entries(overrides)) {
      poolSnapshot[key] = process.env[key];
      process.env[key] = value;
    }
    vi.resetModules();
    const { buildApp } = await import('./app.js');
    pooled = await buildApp({ serveStatic: false, logger: false });
    await pooled.listen({ host: '127.0.0.1', port: 0 });
    const login = await pooled.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { token: BFF_TOKEN },
    });
    const { csrfToken } = login.json() as { csrfToken: string };
    pooledHeaders = {
      cookie: login.cookies.map((entry) => `${entry.name}=${entry.value}`).join('; '),
      'x-csrf-token': csrfToken,
    };
  });

  afterAll(async () => {
    await pooled.close();
    for (const [key, value] of Object.entries(poolSnapshot)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('keeps signed-in drains available while signed-out senders fill their pool', async () => {
    const port = (pooled.server.address() as AddressInfo).port;
    const stalled: Array<ReturnType<typeof httpRequest>> = [];
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      // Each refused sender promises far more than it sends, then goes quiet,
      // so it holds its drain slot for the signed-out linger.
      const statuses = await Promise.all([0, 1].map(() => new Promise<number>((resolve, reject) => {
        const request = httpRequest({
          host: '127.0.0.1',
          port,
          path: '/api/proxy/echo',
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'content-length': '1900000' },
        });
        stalled.push(request);
        request.on('response', (incoming) => {
          incoming.resume();
          resolve(incoming.statusCode ?? 0);
        });
        request.on('error', reject);
        request.write(Buffer.alloc(64 * 1024, 'a'));
      })));
      expect(statuses).toEqual([401, 401]);
      // A signed-in rejection still drains rather than closing its connection.
      const target = { port, headers: pooledHeaders, timeoutMs: 30_000 };
      const upload = await keepAliveRequest(
        agent,
        'PUT',
        '/api/proxy/reject-unread',
        Buffer.alloc(1_900_000, 'a'),
        target,
      );
      expect(upload.status).toBe(400);
      const followUp = await keepAliveRequest(agent, 'GET', '/api/auth/session', undefined, target);
      expect(followUp.status).toBe(200);
      expectSameConnection(upload, followUp);
    } finally {
      agent.destroy();
      for (const request of stalled) request.destroy();
    }
  });
});
