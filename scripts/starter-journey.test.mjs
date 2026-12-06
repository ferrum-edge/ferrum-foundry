import assert from "node:assert/strict";
import { test } from "node:test";
import {
  auditBaseline,
  checkAuditTrail,
  confirmTarget,
  runIdentityBoundary,
  status,
} from "./starter-journey.mjs";

const REFUSING_TO_SEND_THE_PROOF_PATTERN = /Refusing to send the proof secret/;

test("status refuses to send the proof header to a remote plaintext URL", async () => {
  let requests = 0;

  await assert.rejects(
    status(
      "/api/proxy/proxies",
      { headers: { "X-Ferrum-Auth-Secret": "proof" } },
      async () => {
        requests += 1;
        return new Response("", { status: 200 });
      },
      "http://foundry.example.com",
    ),
    REFUSING_TO_SEND_THE_PROOF_PATTERN,
  );

  assert.equal(requests, 0, "status must refuse before making a request");
});

test("the journey rejects a confirmed 127-prefixed DNS target before its first request", async () => {
  let requests = 0;

  await assert.rejects(
    runIdentityBoundary({
      foundry: "http://127.0.0.1.gateway.example",
      namespace: "production",
      confirmation: "http://127.0.0.1.gateway.example#production",
      fetchImpl: async () => {
        requests += 1;
        return new Response("", { status: 401 });
      },
    }),
    REFUSING_TO_SEND_THE_PROOF_PATTERN,
  );

  assert.equal(requests, 0, "the identity checks must not start for a rejected target");
});

test("the journey accepts confirmed HTTPS and genuine loopback targets", () => {
  for (const foundry of [
    "https://foundry.example.com",
    "http://127.0.0.1:8088",
    "http://[::1]:8088",
    "http://localhost:8088",
  ]) {
    confirmTarget(foundry, "production", `${foundry}#production`);
  }
});

test("the audit check waits for this run's successful route create and ignores other events", async () => {
  const started = Date.parse("2026-12-06T04:00:00Z");
  const at = (offsetMs) => new Date(started + offsetMs).toISOString();
  const event = (id, fields = {}) => ({
    id,
    ts: at(1_500),
    action: "create",
    resource_type: "proxy",
    resource_id: "starter-route",
    namespace: "ferrum-foundry-demo",
    outcome: "success",
    ...fields,
  });
  const pages = [
    [event("old", { ts: at(-60_000) })],
    [
      event("old", { ts: at(-60_000) }),
      event("other-namespace", { namespace: "elsewhere" }),
      event("failed", { outcome: "failure" }),
      event("backup", { action: "backup", resource_id: "starter-route" }),
      // An earlier run's create, delivered late from the gateway's spool.
      event("earlier-run", { ts: at(-20_000) }),
    ],
    [event("old", { ts: at(-60_000) }), event("earlier-run", { ts: at(-20_000) }), event("new")],
  ];
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return Response.json(
      { items: pages[Math.min(urls.length - 1, pages.length - 1)] },
      { headers: { date: new Date(started).toUTCString() } },
    );
  };
  const options = { fetchImpl, foundry: "http://127.0.0.1:8088", timeoutMs: 5_000, intervalMs: 1 };
  const baseline = await auditBaseline({}, options);
  assert.deepEqual([...baseline.before], ["old"]);
  assert.equal(baseline.since, started);
  await checkAuditTrail({}, baseline, options);
  assert.equal(urls.length, 3, "it polled until this run's event appeared, past the late earlier-run event");
  const query = new URL(urls[0]).searchParams;
  assert.equal(query.get("resource_id"), "starter-route");
  assert.equal(query.get("action"), "create");
});

test("the audit check fails when no new successful create appears in time", async () => {
  const baseline = { before: new Set(), since: Date.parse("2026-12-06T04:00:00Z") };
  const fetchImpl = async () => Response.json({ items: [] });
  await assert.rejects(
    checkAuditTrail({}, baseline, { fetchImpl, foundry: "http://127.0.0.1:8088", timeoutMs: 20, intervalMs: 5 }),
    /Audit Log shows no successful create of starter-route by this run/,
  );
  // Only a late event from an earlier run: not this run's.
  const late = async () =>
    Response.json({
      items: [{ id: "earlier-run", ts: "2026-12-06T03:59:40.000Z", action: "create", resource_id: "starter-route",
        namespace: "ferrum-foundry-demo", outcome: "success" }],
    });
  await assert.rejects(
    checkAuditTrail({}, baseline, { fetchImpl: late, foundry: "http://127.0.0.1:8088", timeoutMs: 20, intervalMs: 5 }),
    /by this run/,
  );
  // A matching answer that arrives after the poll budget does not count.
  const slow = async () => {
    await new Promise((resolve) => setTimeout(resolve, 70));
    return Response.json({
      items: [{ id: "new", ts: "2026-12-06T04:00:01.000Z", action: "create", resource_id: "starter-route",
        namespace: "ferrum-foundry-demo", outcome: "success" }],
    });
  };
  await assert.rejects(
    checkAuditTrail({}, baseline, { fetchImpl: slow, foundry: "http://127.0.0.1:8088", timeoutMs: 10, intervalMs: 1 }),
    /by this run within 10 ms/,
  );
  const refused = async () => new Response("", { status: 403 });
  await assert.rejects(
    checkAuditTrail({}, baseline, { fetchImpl: refused, foundry: "http://127.0.0.1:8088", timeoutMs: 20 }),
    /GET \/api\/proxy\/audit returned 403/,
  );
  // The baseline needs the stack's time.
  await assert.rejects(
    auditBaseline({}, { fetchImpl: async () => new Response(JSON.stringify({ items: [] }), { status: 200 }),
      foundry: "http://127.0.0.1:8088" }),
    /no Date header/,
  );
});
