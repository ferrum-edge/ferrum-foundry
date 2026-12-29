/* ------------------------------------------------------------------ */
/*  The health cache keeps one snapshot per namespace, all of them of   */
/*  the same gateway: only the one whose read started last may decide   */
/*  what is read-only.                                                  */
/* ------------------------------------------------------------------ */

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthResponse } from "@/api/types";
import { useHealth } from "@/hooks/useMetrics";
import { auditPipeline, detailedHealth } from "@/test/__tests__/healthFixtures";
import { createHarness, settle, stubFetch } from "@/test/__tests__/harness";
import { CapabilityProvider, useCapabilities } from "./capabilities";
import { NamespaceProvider, NAMESPACE_STORAGE_KEY, useNamespace } from "./namespace";

vi.mock("@/stores/auth", () => ({
  useAuth: () => ({ principal: { subject: "ops", displayName: "Ops", role: "admin", authMode: "static" } }),
}));

// `timestamp` is any text here: it names the snapshot on the page.
const readOnly: HealthResponse = { ...detailedHealth, timestamp: "read-only", admin_writes_enabled: false };
const writable: HealthResponse = { ...detailedHealth, timestamp: "writable" };
const auditOutage: HealthResponse = {
  ...detailedHealth,
  timestamp: "audit outage",
  status: "degraded",
  admin_writes_enabled: false,
  audit_pipeline: { ...auditPipeline, available: false },
};

let harness: ReturnType<typeof createHarness>;
/** What the gateway answers to the next read for each namespace. */
let answers: Record<string, HealthResponse | Promise<HealthResponse>>;
let clock: number;
/** How far the browser's clock moves with each answer. */
let clockStep: number;
let selectNamespace: (namespace: string) => void;

function Probe() {
  const { capabilities, facts } = useCapabilities();
  const { data } = useHealth();
  const { setNamespace } = useNamespace();
  selectNamespace = setNamespace;
  return (
    <output>
      {`shown: ${data?.timestamp}; ` +
        `observed: ${facts.status} ${facts.adminWritesEnabled} ${facts.auditAloneBlocksWrites}; ` +
        `forms: ${capabilities.proxies.allowed ? "editable" : "read-only"}`}
    </output>
  );
}

/**
 * Wait until the page holds the `shown` snapshot, and check that the facts are
 * those of the `observed` one.
 */
async function expectForms(
  forms: "editable" | "read-only",
  { shown, observed }: { shown: HealthResponse; observed: HealthResponse },
) {
  await settle(() => expect(harness.host.querySelector("output")?.textContent).toBe(
    `shown: ${shown.timestamp}; ` +
      `observed: ${observed.status} ${observed.admin_writes_enabled} ${observed === auditOutage}; ` +
      `forms: ${forms}`,
  ));
}

async function open(namespace: string) {
  await act(async () => selectNamespace(namespace));
}

/** Read health again for `namespace`, whose answer is now `health`. */
async function refresh(namespace: string, health: HealthResponse) {
  answers[namespace] = health;
  await act(async () => { await harness.client.refetchQueries({ queryKey: ["health", namespace] }); });
}

async function render() {
  await harness.render(
    <NamespaceProvider>
      <CapabilityProvider><Probe /></CapabilityProvider>
    </NamespaceProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(NAMESPACE_STORAGE_KEY, "tenant-a");
  clock = Date.now();
  clockStep = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  stubFetch(async (request) => {
    const health = await answers[request.headers.get("X-Ferrum-Namespace")!];
    clock += clockStep;
    return Response.json(health);
  });
  harness = createHarness();
});

afterEach(async () => {
  await harness.dispose();
  localStorage.removeItem(NAMESPACE_STORAGE_KEY);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  ["advances", 1_000],
  ["does not move", 0],
  ["goes back", -1_000],
])("health snapshots of two namespaces while the clock %s", (_clock, step) => {
  beforeEach(() => { clockStep = step; });

  it("does not restore a read-only proof from an older snapshot", async () => {
    answers = { "tenant-a": readOnly, "tenant-b": writable };
    await render();
    await expectForms("read-only", { shown: readOnly, observed: readOnly });

    await open("tenant-b");
    await expectForms("editable", { shown: writable, observed: writable });

    await open("tenant-a");
    await expectForms("editable", { shown: readOnly, observed: writable });

    await refresh("tenant-a", auditOutage);
    await expectForms("editable", { shown: auditOutage, observed: auditOutage });
  });

  it("does not clear a read-only proof with an older snapshot", async () => {
    answers = { "tenant-a": writable, "tenant-b": readOnly };
    await render();
    await expectForms("editable", { shown: writable, observed: writable });

    await open("tenant-b");
    await expectForms("read-only", { shown: readOnly, observed: readOnly });

    await open("tenant-a");
    await expectForms("read-only", { shown: writable, observed: readOnly });

    await refresh("tenant-a", auditOutage);
    await expectForms("read-only", { shown: auditOutage, observed: auditOutage });

    await refresh("tenant-a", writable);
    await expectForms("editable", { shown: writable, observed: writable });
  });
});

describe("a health read that ends after one that started later", () => {
  it.each([
    ["clear", writable, readOnly, "read-only"],
    ["restore", readOnly, writable, "editable"],
  ] as const)("does not %s a read-only proof", async (_effect, older, newer, forms) => {
    let finishOlder: (health: HealthResponse) => void = () => {};
    answers = {
      "tenant-a": new Promise<HealthResponse>((resolve) => { finishOlder = resolve; }),
      "tenant-b": newer,
    };
    await render();
    await open("tenant-b");
    await expectForms(forms, { shown: newer, observed: newer });

    await act(async () => finishOlder(older));
    await settle(() => expect(harness.client.getQueryData(["health", "tenant-a"])).toBeDefined());
    await open("tenant-a");
    await expectForms(forms, { shown: older, observed: newer });
  });
});
