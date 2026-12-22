import { readFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { CSP_NONCE_PLACEHOLDER } from '../shared/csp-nonce.js';
import { authPlugin } from './auth.js';
import { loadConfig } from './config.js';
import { developmentHostCheck } from './dev-host.js';
import proxyPlugin from './proxy.js';
import { requestIsApiRoute, servesSpaShell } from './proxy-path.js';
import diagnosticsPlugin, { diagnosticsRequestLogging, isDiagnosticsRequest } from './routes/diagnostics.js';
import healthPlugin from './routes/health.js';
import settingsPlugin from './routes/settings.js';
import serviceManifestPlugin, { serviceManifestRequestLogging } from './routes/service-manifest.js';
import { closeDispatchers } from './tls.js';
import { installUploadDrain } from './upload-drain.js';

export interface BuildAppOptions {
  serveStatic?: boolean;
  /** The built SPA directory. Defaults to `dist/` beside the server build. */
  distPath?: string;
  logger?: FastifyServerOptions['logger'];
}

const HASHED_ASSET_PATTERN = /-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;

export function trustDirectlyConnectedProxy(_address: string, hop: number): boolean {
  return hop === 0;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig();
  const isProduction = process.env.NODE_ENV === 'production';
  const serveStatic = options.serveStatic ?? isProduction;
  const fastify = Fastify({
    // Routes whose request targets must never be logged or echoed: the
    // diagnostic lookup's, else the manifest preview's own selection.
    childLoggerFactory(logger, bindings, loggerOptions, rawRequest) {
      return isDiagnosticsRequest(rawRequest.url)
        ? diagnosticsRequestLogging.childLoggerFactory.call(this, logger, bindings, loggerOptions, rawRequest)
        : serviceManifestRequestLogging.childLoggerFactory!.call(this, logger, bindings, loggerOptions, rawRequest);
    },
    frameworkErrors(error, request, reply) {
      return isDiagnosticsRequest(request.raw.url)
        ? diagnosticsRequestLogging.frameworkErrors(error, request, reply)
        : serviceManifestRequestLogging.frameworkErrors!(error, request, reply);
    },
    logger: options.logger ?? {
      level: isProduction ? 'info' : 'debug',
    },
    bodyLimit: 2 * 1024 * 1024,
    // Absolute receive deadline for a whole request, as a backstop underneath
    // the proxy's own upload deadline: a code path that never reaches the
    // guarded upload stream still cannot hold a socket open indefinitely. Node
    // evaluates it on `connectionsCheckingInterval` (30s by default), so it is
    // deliberately looser than the application-level budget it backs up and
    // must never be the bound that fires first.
    requestTimeout: config.uploadTimeout + 5000,
    // Trust exactly the directly connected hop (the identity proxy) for
    // X-Forwarded-* headers. Fastify 5.12.1 stopped honoring the numeric hop
    // count form, so the equivalent predicate is spelled out: hop 0 is the
    // socket peer, and anything a client could append further out is ignored.
    trustProxy: isProduction ? trustDirectlyConnectedProxy : false,
  });
  // Before every other onRequest hook, so a request one of them answers is
  // still tracked for graceful close.
  const drain = trackResponsesForClose(fastify);
  // First, so a body refused by any later onRequest hook is discarded under
  // the BFF's own bounds rather than Node's unbounded one.
  installUploadDrain(fastify);

  await fastify.register(cookie);
  // No CORS grant in any environment (issue #590), so no CORS plugin: the SPA
  // is served same-origin in production, and in development Vite proxies
  // `/api/` to the BFF, so the browser never makes a cross-origin call.
  // Reflecting any Origin outside production let every site a developer
  // visited read a running BFF. `app.test.ts` pins the absent grant.
  await fastify.register(helmet, {
    // A fresh random nonce per response, appended to script-src and
    // style-src. The SPA shell carries the style nonce (issue #594).
    enableCSPNonces: true,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        // No 'unsafe-inline' (issue #594). Radix's scroll lock (Dialog and
        // Select) injects a <style> element with computed widths at
        // runtime and Select's viewport renders another, so no hash can cover
        // them. Both carry the per-response nonce helmet appends here, which
        // the shell hands the app through <meta property="csp-nonce">. React
        // style props use the CSSOM, which CSP does not govern.
        styleSrc: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
    frameguard: { action: 'deny' },
    hsts: config.enableHsts
      ? { maxAge: 31_536_000, includeSubDomains: true, preload: false }
      : false,
    referrerPolicy: { policy: 'no-referrer' },
  });

  // Before authentication and every route. In production the identity proxy in
  // front of the BFF decides which names it serves.
  if (!isProduction) {
    const answersFor = developmentHostCheck(config.bindAddress, process.env.VITE_BFF_URL);
    fastify.addHook('onRequest', async (request, reply) => {
      if (answersFor(request.headers.host)) return;
      return reply.status(421).header('cache-control', 'no-store').send({
        error: 'The development BFF does not answer for this Host. Open it on localhost, '
          + 'or set VITE_BFF_URL to the origin it is reached on',
      });
    });
  }

  fastify.addHook('onSend', async (request, reply, payload) => {
    reply.header(
      'permissions-policy',
      'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
    );
    // Every API answer is per-session admin data. A gateway's own caching
    // headers do not apply once the BFF has signed the read for one principal,
    // so they are replaced rather than forwarded (#607).
    if (requestIsApiRoute(request) || isDiagnosticsRequest(request.raw.url ?? request.url)) {
      reply.header('cache-control', 'no-store');
      reply.removeHeader('expires');
    }
    return payload;
  });

  await fastify.register(authPlugin);
  await fastify.register(healthPlugin);
  await fastify.register(settingsPlugin);
  await fastify.register(serviceManifestPlugin);
  await fastify.register(diagnosticsPlugin);
  await fastify.register(proxyPlugin);

  if (serveStatic) {
    const here = dirname(fileURLToPath(import.meta.url));
    const distPath = options.distPath ?? join(here, '..', 'dist');
    // The shell is templated per response, so it is read once here and never
    // served as a file: a static `index.html` would carry the placeholder,
    // not the nonce the response's policy names.
    const shell = await readFile(join(distPath, 'index.html'), 'utf8');
    if (!shell.includes(CSP_NONCE_PLACEHOLDER)) {
      throw new Error(
        `${join(distPath, 'index.html')} carries no CSP nonce placeholder; build the SPA with html.cspNonce set`,
      );
    }
    const fastifyStatic = (await import('@fastify/static')).default;
    await fastify.register(fastifyStatic, {
      root: distPath,
      prefix: '/',
      wildcard: false,
      // No route for `/index.html` or its `/` index: both fall through to the
      // templated shell below.
      globIgnore: ['index.html'],
      setHeaders(response, pathName) {
        const filename = pathName.slice(distPath.length + 1);
        if (filename === 'theme-bootstrap.js') {
          response.header('cache-control', 'no-cache, no-store, must-revalidate');
        } else if (HASHED_ASSET_PATTERN.test(filename) && extname(filename)) {
          response.header('cache-control', 'public, max-age=31536000, immutable');
        } else {
          response.header('cache-control', 'public, max-age=3600');
        }
      },
    });

    fastify.setNotFoundHandler(async (request, reply) => {
      if (isDiagnosticsRequest(request.raw.url ?? request.url) || !servesSpaShell(request)) {
        return reply.status(404).header('cache-control', 'no-store').send({ error: 'Not Found' });
      }
      reply.header('cache-control', 'no-cache, no-store, must-revalidate');
      return reply
        .code(200)
        .type('text/html; charset=utf-8')
        .send(shell.replaceAll(CSP_NONCE_PLACEHOLDER, reply.cspNonce.style));
    });
  } else {
    // Fixed 404 body outside static mode too, so Fastify's default not-found
    // handler never echoes an unmatched request target (such as a mistaken
    // `/api/diagnostics/...` path) back in the response body.
    fastify.setNotFoundHandler(async (_request, reply) => {
      return reply.status(404).header('cache-control', 'no-store').send({ error: 'Not Found' });
    });
  }

  fastify.addHook('onClose', async () => closeDispatchers());
  // onClose hooks run in reverse order: this one runs before the gateway
  // connection pool closes, and after Fastify has closed its servers.
  fastify.addHook('onClose', async () => drain.settled());
  return fastify;
}

/**
 * Graceful close (#802). `server.close()` reaps only the connections idle at
 * that moment. A response still in flight then finishes on a keep-alive
 * connection, and a client that keeps it open holds `close()` until Node's
 * keep-alive timeout (72 s), past the shutdown deadline, so a drained process
 * exits 1. While closing, each connection is closed once its last response
 * (pipelined ones included) has been handed to the OS:
 * - only that connection: Node's `closeIdleConnections()` also destroys one
 *   whose response is ended but still queued behind a slow reader;
 * - without adding `Connection: close` to in-flight responses, which would
 *   make Node end the socket after the first of two pipelined responses.
 * Tracking runs in an onRequest hook, so it covers every server Fastify binds
 * (`localhost` binds 127.0.0.1 and ::1). Fastify does not wait for its
 * secondary servers, so `settled()` holds close until every tracked response
 * has finished. Connections still serving a request are not touched, and the
 * shutdown deadline still bounds work that is actually in flight.
 */
function trackResponsesForClose(fastify: FastifyInstance): { settled: () => Promise<void> } {
  let draining = false;
  let inFlight = 0;
  let onSettled: (() => void) | undefined;
  const perSocket = new WeakMap<Socket, number>();
  fastify.addHook('onRequest', async (request, reply) => {
    const { socket } = request.raw;
    // Skip synthetic requests (e.g. fastify.inject) and responses whose socket
    // or stream is already closed, so `inFlight` can never leak past teardown.
    if (reply.raw.closed || !(socket instanceof Socket) || socket.destroyed || socket.closed) {
      return;
    }
    perSocket.set(socket, (perSocket.get(socket) ?? 0) + 1);
    inFlight += 1;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      reply.raw.off('close', settle);
      socket.off('close', settle);
      inFlight -= 1;
      const remaining = (perSocket.get(socket) ?? 1) - 1;
      perSocket.set(socket, remaining);
      if (draining && remaining === 0 && !socket.destroyed) {
        setImmediate(() => {
          if ((perSocket.get(socket) ?? 0) === 0 && !socket.destroyed) socket.destroy();
        });
      }
      if (inFlight === 0) {
        onSettled?.();
        onSettled = undefined;
      }
    };
    // `close` follows `finish` (the response was handed to the OS) or an
    // abort. A pipelined request was counted when Node parsed it: if the
    // client disconnects while an earlier response owns the socket, the queued
    // response never attaches to the socket or emits `close`, so listen on the
    // socket too and detach both listeners once either fires.
    reply.raw.once('close', settle);
    socket.once('close', settle);
  });
  fastify.addHook('preClose', async () => {
    draining = true;
  });
  return {
    settled: () => (inFlight === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => { onSettled = resolve; })),
  };
}
