import assert from "node:assert/strict";
import { test } from "node:test";
import {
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

const FOUNDRY_URL = "http://127.0.0.1:8088";
// This run's route was created at 04:00:00.900Z; an earlier run created the
// same route ID earlier in the same second.
const CREATED_AT = "2026-12-06T04:00:00.900123456Z";
const EARLIER_CREATED_AT = "2026-12-06T04:00:00.100Z";

const auditEvent = (id, fields = {}, createdAt = CREATED_AT) => ({
  id,
  ts: "2026-12-06T04:00:01.000Z",
  action: "create",
  resource_type: "proxy",
  resource_id: "starter-route",
  namespace: "ferrum-foundry-demo",
  outcome: "success",
  diff: { after: { id: "starter-route", name: "Starter route", created_at: createdAt } },
  ...fields,
});

test("the audit check waits for this run's successful route create and ignores other events", async () => {
  const pages = [
    [],
    [
      auditEvent("other-namespace", { namespace: "elsewhere" }),
      auditEvent("failed", { outcome: "failure" }),
      auditEvent("backup", { action: "backup" }),
      auditEvent("no-diff", { diff: {} }),
      auditEvent("other-route", { diff: { after: { id: "other", created_at: CREATED_AT } } }),
      // An earlier run's create, delivered late from the gateway's spool, in
      // the same second as this run's create and with a later event time.
      auditEvent("earlier-run", { ts: "2026-12-06T04:00:01.500Z" }, EARLIER_CREATED_AT),
    ],
    // The database kept the creation time to the microsecond.
    [auditEvent("earlier-run", {}, EARLIER_CREATED_AT), auditEvent("new", {}, "2026-12-06T04:00:00.900123Z")],
  ];
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return Response.json({ items: pages[Math.min(urls.length - 1, pages.length - 1)] });
  };
  await checkAuditTrail({}, CREATED_AT, { fetchImpl, foundry: FOUNDRY_URL, timeoutMs: 5_000, intervalMs: 1 });
  assert.equal(urls.length, 3, "it polled until this run's event appeared, past the late earlier-run event");
  const query = new URL(urls[0]).searchParams;
  assert.equal(query.get("resource_id"), "starter-route");
  assert.equal(query.get("action"), "create");
});

test("the audit check fails when no successful create of this run appears in time", async () => {
  const options = { foundry: FOUNDRY_URL, timeoutMs: 20, intervalMs: 5 };
  await assert.rejects(
    checkAuditTrail({}, CREATED_AT, { ...options, fetchImpl: async () => Response.json({ items: [] }) }),
    /Audit Log shows no successful create of starter-route by this run/,
  );
  // Only an earlier run's create, delivered late within the same second.
  const late = async () => Response.json({ items: [auditEvent("earlier-run", {}, EARLIER_CREATED_AT)] });
  await assert.rejects(checkAuditTrail({}, CREATED_AT, { ...options, fetchImpl: late }), /by this run/);
  // A create recorded 2 ms off is another create.
  const near = async () => Response.json({ items: [auditEvent("near", {}, "2026-12-06T04:00:00.902Z")] });
  await assert.rejects(checkAuditTrail({}, CREATED_AT, { ...options, fetchImpl: near }), /by this run/);
  // A matching answer that arrives after the poll budget does not count.
  const slow = async () => {
    await new Promise((resolve) => setTimeout(resolve, 70));
    return Response.json({ items: [auditEvent("new")] });
  };
  await assert.rejects(
    checkAuditTrail({}, CREATED_AT, { fetchImpl: slow, foundry: FOUNDRY_URL, timeoutMs: 10, intervalMs: 1 }),
    /by this run within 10 ms/,
  );
  const refused = async () => new Response("", { status: 403 });
  await assert.rejects(
    checkAuditTrail({}, CREATED_AT, { fetchImpl: refused, foundry: FOUNDRY_URL, timeoutMs: 20 }),
    /GET \/api\/proxy\/audit returned 403/,
  );
  // Without the route's creation time there is nothing to tie an event to.
  await assert.rejects(
    checkAuditTrail({}, undefined, { fetchImpl: async () => Response.json({ items: [auditEvent("new")] }), ...options }),
    /no created_at to match/,
  );
});
