/* ------------------------------------------------------------------ */
/*  The first-success walkthrough, executed (issue #384)               */
/* ------------------------------------------------------------------ */

/**
 * Runs `docs/getting-started.md` end to end against a running starter stack
 * and asserts the outcomes the documentation claims, so the docs and the
 * runnable configuration cannot drift apart.
 *
 * It exercises the names the demo answers on first, then the identity
 * boundary — an anonymous caller, an authenticated caller in no Ferrum group,
 * a forged identity header, and each mapped role — and then the route itself,
 * finishing with the two data-plane requests that are the actual proof:
 * anonymous refused, authenticated served.
 *
 * It is destructive **only** inside the namespace it is pointed at, and only
 * for the four `starter-*` resources it creates and then deletes. It refuses
 * to run without `FERRUM_STARTER_CONFIRM_TARGET` naming that exact target, so
 * it cannot be aimed at a namespace someone cares about by accident.
 *
 *   FERRUM_STARTER_CONFIRM_TARGET='http://127.0.0.1:8088#ferrum-foundry-demo' \
 *   node scripts/starter-journey.mjs
 */

import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { pathToFileURL } from "node:url";
import { mayCarrySecret } from "../shared/admin-origin.js";

const FOUNDRY = process.env.FOUNDRY_URL ?? "http://127.0.0.1:8088";
const DATA_PLANE = process.env.FERRUM_DATA_PLANE_URL ?? "http://127.0.0.1:8000";
const NAMESPACE = process.env.FERRUM_NAMESPACE ?? "ferrum-foundry-demo";
const BACKEND_HOST = process.env.FERRUM_STARTER_BACKEND_HOST ?? "demo-backend";
const BACKEND_PORT = Number(process.env.FERRUM_STARTER_BACKEND_PORT ?? "8081");
const IDENTITY_HEADER = "X-Demo-Identity";
const SECURE_ATTRIBUTE_PATTERN = /;\s*secure\s*(?:;|$)/i;
const API_KEY = process.env.FERRUM_STARTER_API_KEY ?? "starter-demo-key-do-not-reuse";

const RESOURCES = {
  upstream: "starter-upstream",
  proxy: "starter-route",
  plugin: "starter-keyauth",
  consumer: "starter-consumer",
};

export function confirmTarget(
  foundry = FOUNDRY,
  namespace = NAMESPACE,
  confirmation = process.env.FERRUM_STARTER_CONFIRM_TARGET,
) {
  // The boundary check sends the real proof secret (see
  // shared/admin-origin.js → mayCarrySecret); never in the clear to another host.
  if (!mayCarrySecret(foundry)) {
    throw new Error(
      `Refusing to send the proof secret to ${foundry}: use https or a loopback address.`,
    );
  }
  const expected = `${foundry}#${namespace}`;
  if (confirmation !== expected) {
    throw new Error(
      `Refusing to write to ${JSON.stringify(namespace)}. ` +
        `FERRUM_STARTER_CONFIRM_TARGET must exactly equal ${JSON.stringify(expected)}.`,
    );
  }
}

/* ------------------------------------------------------------------ */

const checks = [];
function record(name, detail) {
  checks.push({ name, detail });
  console.log(`  ok  ${name}${detail ? ` — ${detail}` : ""}`);
}

export async function status(path, init = {}, fetchImpl = fetch, foundry = FOUNDRY) {
  const url = new URL(path, foundry);
  if (
    init.headers &&
    Object.hasOwn(init.headers, "X-Ferrum-Auth-Secret") &&
    !mayCarrySecret(url)
  ) {
    throw new Error(
      `Refusing to send the proof secret to ${url}: use https or a loopback address.`,
    );
  }
  const response = await fetchImpl(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
    ...init,
  });
  return response.status;
}

/** The status of a GET sent to `foundry` with the given `Host`, which fetch cannot set. */
function statusForHost(foundry, host) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL("/api/auth/session", foundry),
      { headers: { host, [IDENTITY_HEADER]: "admin" }, signal: AbortSignal.timeout(20_000) },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    );
    request.on("error", reject);
    request.end();
  });
}

/** The demo answers on the loopback names and refuses every other Host. */
async function checkHostNames(foundry = FOUNDRY) {
  const { port, protocol } = new URL(foundry);
  // The demo itself is plain HTTP; whatever terminates TLS picks the Host.
  if (protocol !== "http:") return;
  const suffix = port ? `:${port}` : "";
  for (const name of ["localhost", "127.0.0.1", "[::1]"]) {
    assert.equal(await statusForHost(foundry, `${name}${suffix}`), 200, `the demo did not answer on ${name}`);
  }
  for (const name of ["foundry.example", "127.0.0.1.foundry.example"]) {
    assert.equal(await statusForHost(foundry, `${name}${suffix}`), 421, `the demo answered for ${name}`);
  }
  record("only the loopback names are answered");
}

/** The identity boundary, before anything is created. */
async function checkIdentityBoundary(
  fetchImpl = fetch,
  foundry = FOUNDRY,
  namespace = NAMESPACE,
) {
  const admin = `/api/proxy/proxies?offset=0&limit=1`;
  const scoped = { "X-Ferrum-Namespace": namespace };

  assert.equal(
    await status(admin, { headers: scoped }, fetchImpl, foundry),
    401,
    "an anonymous caller reached an admin route",
  );
  record("anonymous is refused");

  assert.equal(
    await status(
      admin,
      { headers: { ...scoped, [IDENTITY_HEADER]: "unmapped" } },
      fetchImpl,
      foundry,
    ),
    401,
    "an identity in no Ferrum group was admitted",
  );
  record("an authenticated user in no Ferrum group is refused");

  assert.equal(
    await status(
      admin,
      {
        headers: {
          ...scoped,
          "X-Ferrum-Auth-Secret": process.env.FERRUM_TRUSTED_PROXY_SECRET ?? "forged",
          "X-Forwarded-User": "mallory",
          "X-Ferrum-Role": "admin",
          "X-Ferrum-Namespaces": namespace,
        },
      },
      fetchImpl,
      foundry,
    ),
    401,
    "a forged identity header was served; the proxy is not replacing it",
  );
  record("client identity headers are stripped");

  for (const role of ["viewer", "operator", "admin"]) {
    assert.equal(
      await status(
        admin,
        { headers: { ...scoped, [IDENTITY_HEADER]: role } },
        fetchImpl,
        foundry,
      ),
      200,
      `${role} could not read`,
    );
  }
  record("viewer, operator, and admin can read the granted namespace");

  assert.equal(
    await status(
      admin,
      {
        headers: {
          "X-Ferrum-Namespace": "a-namespace-nobody-granted",
          [IDENTITY_HEADER]: "admin",
        },
      },
      fetchImpl,
      foundry,
    ),
    403,
    "a namespace outside the grant was served",
  );
  record("a namespace outside the grant is refused");

  assert.equal(
    await status(
      "/api/proxy/upstreams",
      {
        method: "POST",
        headers: { ...scoped, [IDENTITY_HEADER]: "viewer", "content-type": "application/json" },
        body: JSON.stringify({ id: "should-not-exist", algorithm: "round_robin", targets: [] }),
      },
      fetchImpl,
      foundry,
    ),
    403,
    "a write without a CSRF grant was accepted",
  );
  record("a write without a session and CSRF grant is refused");
}

/* ------------------------------------------------------------------ */

/** An administrator session, as the SPA establishes one. */
async function openSession() {
  const response = await fetch(new URL("/api/auth/session", FOUNDRY), {
    headers: { [IDENTITY_HEADER]: "admin" },
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200, "could not open an administrator session");
  const issued = response.headers.getSetCookie?.() ?? [];
  // The demo is plain HTTP on loopback, where WebKit drops Secure cookies:
  // its BFF (`foundry-demo`) issues its one cookie, the CSRF token (the
  // identity proxy owns the session), plain (#759 review F1).
  const csrfCookie = issued.find((entry) => entry.startsWith("ferrum-foundry-csrf="));
  assert.ok(csrfCookie, `the demo BFF issued no ferrum-foundry-csrf cookie (${issued.map((entry) => entry.split("=")[0]).join(", ")})`);
  assert.ok(!SECURE_ATTRIBUTE_PATTERN.test(csrfCookie), "the demo BFF issued its CSRF cookie as Secure");
  const cookies = issued.map((cookie) => cookie.split(";")[0]).join("; ");
  const { csrfToken } = await response.json();
  assert.ok(csrfToken, "the session carried no CSRF token");
  return {
    headers: {
      [IDENTITY_HEADER]: "admin",
      "X-Ferrum-Namespace": NAMESPACE,
      "X-CSRF-Token": csrfToken,
      cookie: cookies,
      "content-type": "application/json",
    },
  };
}

async function write(session, method, path, body) {
  const response = await fetch(new URL(path, FOUNDRY), {
    method,
    headers: session.headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

async function read(session, path) {
  const response = await fetch(new URL(path, FOUNDRY), {
    headers: session.headers,
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200, `GET ${path} returned ${response.status}`);
  return response.json();
}

async function dataPlane(headers = {}) {
  const response = await fetch(new URL("/starter/hello", DATA_PLANE), {
    headers,
    signal: AbortSignal.timeout(20_000),
  });
  return { status: response.status, body: await response.text() };
}

/** The proxy's associations that name `pluginId`, one entry per association. */
function associationsTo(proxy, pluginId) {
  return (proxy.plugins ?? [])
    .map((association) => association.plugin_config_id)
    .filter((id) => id === pluginId);
}

/* ------------------------------------------------------------------ */

async function removeResources(session) {
  for (const path of [
    `/api/proxy/plugins/config/${RESOURCES.plugin}?apply=sync&expected_proxy_ids=${RESOURCES.proxy}`,
    `/api/proxy/proxies/${RESOURCES.proxy}?apply=sync&cleanup_orphaned_upstream=false`,
    `/api/proxy/consumers/${RESOURCES.consumer}?apply=sync`,
    `/api/proxy/upstreams/${RESOURCES.upstream}?apply=sync`,
  ]) {
    await write(session, "DELETE", path).catch(() => undefined);
  }
}

/** Runs the walkthrough; returns the created route's `created_at`. */
async function runWalkthrough(session) {
  const upstream = await write(session, "POST", "/api/proxy/upstreams?apply=sync", {
    id: RESOURCES.upstream,
    name: "Starter backend",
    algorithm: "round_robin",
    targets: [{ host: BACKEND_HOST, port: BACKEND_PORT, weight: 1 }],
  });
  assert.ok([200, 201].includes(upstream.status), `upstream create: ${upstream.status}`);

  const proxy = await write(session, "POST", "/api/proxy/proxies?apply=sync", {
    id: RESOURCES.proxy,
    name: "Starter route",
    listen_path: "/starter",
    backend_scheme: "http",
    backend_host: BACKEND_HOST,
    backend_port: BACKEND_PORT,
    upstream_id: RESOURCES.upstream,
    strip_listen_path: true,
    hosts: [],
  });
  assert.ok([200, 201].includes(proxy.status), `proxy create: ${proxy.status}`);
  record("upstream and route created");

  const open = await dataPlane();
  assert.equal(open.status, 200, "the new route did not serve traffic");
  record("the route serves traffic through the real data plane");

  const plugin = await write(session, "POST", "/api/proxy/plugins/config?apply=sync", {
    id: RESOURCES.plugin,
    plugin_name: "key_auth",
    scope: "proxy",
    proxy_id: RESOURCES.proxy,
    enabled: true,
    config: { key_location: "header:X-API-Key" },
  });
  assert.ok([200, 201].includes(plugin.status), `plugin create: ${plugin.status}`);

  // Edge 0.9.x attaches a proxy-scoped plugin configuration to its proxy in
  // the same transaction as the create (ferrum-edge#4611), so the route is
  // protected from here on, before any consumer exists. The walkthrough says
  // so; if the gateway ever stops attaching, the route would stay open while
  // everything looks configured, and this is where that shows.
  const created = await read(session, `/api/proxy/proxies/${RESOURCES.proxy}`);
  assert.deepEqual(
    associationsTo(created, RESOURCES.plugin),
    [RESOURCES.plugin],
    "the gateway did not attach the proxy-scoped plugin on create; re-check the walkthrough",
  );
  const protectedOnCreate = await dataPlane();
  assert.equal(
    protectedOnCreate.status,
    401,
    `the route returned ${protectedOnCreate.status} once the plugin existed; it is not protected`,
  );
  record("the gateway attaches the plugin on create, and it protects the route at once");

  // The walkthrough still shows the explicit attach, as its raw-API step for a
  // gateway that does not write the association: a full-replacement PUT that
  // keeps the proxy's associations and adds this one if it is missing.
  // Sending it here must change nothing: one association, route still
  // protected.
  const current = structuredClone(created);
  for (const field of ["created_at", "updated_at", "namespace", "api_spec_id"]) {
    delete current[field];
  }
  const plugins = current.plugins ?? [];
  if (associationsTo(current, RESOURCES.plugin).length === 0) {
    plugins.push({ plugin_config_id: RESOURCES.plugin });
  }
  const attached = await write(
    session,
    "PUT",
    `/api/proxy/proxies/${RESOURCES.proxy}?apply=sync`,
    { ...current, plugins },
  );
  assert.equal(attached.status, 200, `attach: ${attached.status}`);
  const reattached = await read(session, `/api/proxy/proxies/${RESOURCES.proxy}`);
  assert.deepEqual(
    associationsTo(reattached, RESOURCES.plugin),
    [RESOURCES.plugin],
    "attaching an already-attached plugin changed the association",
  );
  const stillProtected = await dataPlane();
  assert.equal(
    stillProtected.status,
    401,
    `the route returned ${stillProtected.status} after the explicit attach`,
  );
  record("attaching it again by hand is idempotent");

  const consumer = await write(session, "POST", "/api/proxy/consumers?apply=sync", {
    id: RESOURCES.consumer,
    username: "starter-client",
    credentials: { keyauth: [{ key: API_KEY }] },
  });
  assert.ok([200, 201].includes(consumer.status), `consumer create: ${consumer.status}`);
  record("a consumer and its credential are created");

  // Ordinary reads redact the credential; the UI shows it once at creation.
  const stored = await read(session, `/api/proxy/consumers/${RESOURCES.consumer}`);
  const storedKey = stored.credentials?.keyauth?.[0]?.key;
  assert.notEqual(storedKey, API_KEY, "a stored credential was returned in the clear");
  record("the stored credential is redacted on read");

  const anonymous = await dataPlane();
  assert.equal(
    anonymous.status,
    401,
    `anonymous data-plane request returned ${anonymous.status}; the route is not protected`,
  );
  record("anonymous is refused at the data plane");

  const authenticated = await dataPlane({ "X-API-Key": API_KEY });
  assert.equal(
    authenticated.status,
    200,
    `authenticated data-plane request returned ${authenticated.status}`,
  );
  const payload = JSON.parse(authenticated.body);
  assert.equal(
    payload.saw_api_key,
    false,
    "the backend received the API key; key_auth should hide credentials by default",
  );
  record("authenticated succeeds, and the credential is hidden from the backend");

  // A wrong key is refused, so the 200 above was the credential, not an open route.
  const wrong = await dataPlane({ "X-API-Key": "not-the-issued-key" });
  assert.equal(wrong.status, 401, `a wrong API key returned ${wrong.status}`);
  record("a wrong key is refused");

  // The route's creation time, as the gateway recorded it: what ties the
  // Audit Log's create event to this run.
  return created.created_at;
}

/* ------------------------------------------------------------------ */

/**
 * The gateway's successful audit events for creating the starter route in the
 * namespace, as the scoped administrator reads them through Foundry
 * (`GET /api/proxy/audit`, Edge's `GET /audit`): each event's `id` and the
 * `created_at` of the route it records (its diff's `after`), or null.
 */
export async function routeCreateAuditEvents(
  headers,
  { fetchImpl = fetch, foundry = FOUNDRY, namespace = NAMESPACE, timeoutMs = 20_000 } = {},
) {
  const query = new URLSearchParams({
    resource_type: "proxy",
    resource_id: RESOURCES.proxy,
    action: "create",
    limit: "100",
  });
  const response = await fetchImpl(new URL(`/api/proxy/audit?${query}`, foundry), {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  assert.equal(response.status, 200, `GET /api/proxy/audit returned ${response.status}`);
  const { items = [] } = await response.json();
  return items
    .filter(
      (event) =>
        event.action === "create" &&
        event.resource_id === RESOURCES.proxy &&
        event.namespace === namespace &&
        event.outcome === "success" &&
        event.diff?.after?.id === RESOURCES.proxy,
    )
    .map((event) => ({ id: event.id, createdAt: event.diff.after.created_at ?? null }));
}

/** Whether two RFC 3339 timestamps name the same instant to the millisecond. */
function sameInstant(recorded, created) {
  const a = Date.parse(recorded);
  const b = Date.parse(created);
  // The gateway stores the route's timestamp through its database, which can
  // round below the millisecond; a 1 ms tolerance absorbs that and still
  // tells apart two creates of the route, which are whole requests apart.
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1;
}

/**
 * Waits for the gateway's successful audit event for this run's route create:
 * its diff records the route with the `created_at` this run's create got
 * (`createdAt`, read back from the gateway). Every run creates the same route
 * ID, and Edge can deliver an earlier run's event late (from its spool), so
 * only the route's own creation time ties an event to this run. Edge writes
 * audit rows asynchronously, so the Audit Log is polled within `timeoutMs`,
 * which bounds each read and each pause too; an event of any other mutation
 * (a backup, say), or an earlier run's create, does not count.
 */
export async function checkAuditTrail(
  headers,
  createdAt,
  { fetchImpl = fetch, foundry = FOUNDRY, namespace = NAMESPACE, timeoutMs = 30_000, intervalMs = 500 } = {},
) {
  assert.ok(Number.isFinite(Date.parse(createdAt)), `the created route has no created_at to match: ${createdAt}`);
  const deadline = Date.now() + timeoutMs;
  const missing = () =>
    `the Audit Log shows no successful create of ${RESOURCES.proxy} by this run within ${timeoutMs} ms; ` +
    "is mutation audit enabled on the demo gateway?";
  for (;;) {
    const remaining = deadline - Date.now();
    assert.ok(remaining > 0, missing());
    let events;
    try {
      events = await routeCreateAuditEvents(headers, { fetchImpl, foundry, namespace, timeoutMs: remaining });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") assert.fail(missing());
      throw error;
    }
    assert.ok(Date.now() <= deadline, missing());
    if (events.some((event) => sameInstant(event.createdAt, createdAt))) return;
    await new Promise((resolve) => setTimeout(resolve, Math.min(intervalMs, Math.max(0, deadline - Date.now()))));
  }
}

export async function runIdentityBoundary({
  foundry = FOUNDRY,
  namespace = NAMESPACE,
  confirmation = process.env.FERRUM_STARTER_CONFIRM_TARGET,
  fetchImpl = fetch,
} = {}) {
  confirmTarget(foundry, namespace, confirmation);
  await checkIdentityBoundary(fetchImpl, foundry, namespace);
}

async function main() {
  console.log(`Starter journey against ${FOUNDRY} (namespace ${NAMESPACE})\n`);

  confirmTarget();
  console.log("Host names:");
  await checkHostNames();

  console.log("\nIdentity boundary:");
  await runIdentityBoundary();

  console.log("\nFirst route:");
  const session = await openSession();
  await removeResources(session);
  try {
    const createdAt = await runWalkthrough(session);
    await checkAuditTrail(session.headers, createdAt);
    record("the Audit Log records the route's creation by the scoped admin");
  } finally {
    await removeResources(session);
  }

  console.log(`\n${checks.length} checks passed.`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  await main();
}
