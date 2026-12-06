import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkAuditTrail,
  confirmTarget,
  routeCreateAuditIds,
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
  const event = (id, fields = {}) => ({
    id,
    action: "create",
    resource_type: "proxy",
    resource_id: "starter-route",
    namespace: "ferrum-foundry-demo",
    outcome: "success",
    ...fields,
  });
  const pages = [
    [event("old")],
    [
      event("old"),
      event("other-namespace", { namespace: "elsewhere" }),
      event("failed", { outcome: "failure" }),
      event("backup", { action: "backup", resource_id: "starter-route" }),
    ],
    [event("old"), event("new")],
  ];
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return Response.json({ items: pages[Math.min(urls.length - 1, pages.length - 1)] });
  };
  const options = { fetchImpl, foundry: "http://127.0.0.1:8088", timeoutMs: 5_000, intervalMs: 1 };
  const before = new Set(await routeCreateAuditIds({}, fetchImpl, "http://127.0.0.1:8088"));
  assert.deepEqual([...before], ["old"]);
  await checkAuditTrail({}, before, options);
  assert.equal(urls.length, 3, "it polled until the new event appeared");
  const query = new URL(urls[0]).searchParams;
  assert.equal(query.get("resource_id"), "starter-route");
  assert.equal(query.get("action"), "create");
});

test("the audit check fails when no new successful create appears in time", async () => {
  const fetchImpl = async () => Response.json({ items: [] });
  await assert.rejects(
    checkAuditTrail({}, new Set(), { fetchImpl, foundry: "http://127.0.0.1:8088", timeoutMs: 20, intervalMs: 5 }),
    /Audit Log shows no successful create of starter-route/,
  );
  const refused = async () => new Response("", { status: 403 });
  await assert.rejects(
    checkAuditTrail({}, new Set(), { fetchImpl: refused, foundry: "http://127.0.0.1:8088", timeoutMs: 20 }),
    /GET \/api\/proxy\/audit returned 403/,
  );
});
