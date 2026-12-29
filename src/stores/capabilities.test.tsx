/* ------------------------------------------------------------------ */
/*  The health cache keeps one snapshot per namespace, all of them of   */
/*  the same gateway: only the newest may decide what is read-only.     */
/* ------------------------------------------------------------------ */

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthResponse } from "@/api/types";
import { auditPipeline, detailedHealth } from "@/test/__tests__/healthFixtures";
import { createHarness, stubFetch } from "@/test/__tests__/harness";
import { CapabilityProvider, useCapabilities } from "./capabilities";
import { NamespaceProvider, NAMESPACE_STORAGE_KEY, useNamespace } from "./namespace";

vi.mock("@/stores/auth", () => ({
  useAuth: () => ({ principal: { subject: "ops", displayName: "Ops", role: "admin", authMode: "static" } }),
}));

const readOnly: HealthResponse = { ...detailedHealth, status: "ok", admin_writes_enabled: false };
const writable: HealthResponse = { ...detailedHealth, status: "ok", admin_writes_enabled: true };
const auditOutage: HealthResponse = {
  ...detailedHealth,
  status: "degraded",
  admin_writes_enabled: false,
  audit_pipeline: { ...auditPipeline, available: false },
};

let harness: ReturnType<typeof createHarness>;
let start: number;
let selectNamespace: (namespace: string) => void;

function Probe() {
  const { capabilities } = useCapabilities();
  const { setNamespace } = useNamespace();
  selectNamespace = setNamespace;
  return <output>{capabilities.proxies.allowed ? "editable" : capabilities.proxies.explanation}</output>;
}

/** Cache a health answer for `namespace`, received `at` milliseconds into the test. */
async function receive(namespace: string, health: HealthResponse, at: number) {
  await act(async () => {
    harness.client.setQueryData(["health", namespace], health, { updatedAt: start + at });
  });
}

async function open(namespace: string) {
  await act(async () => selectNamespace(namespace));
}

const verdict = () => harness.host.querySelector("output")?.textContent;

beforeEach(async () => {
  localStorage.setItem(NAMESPACE_STORAGE_KEY, "tenant-a");
  stubFetch(() => { throw new Error("every snapshot here is fresh, so none is fetched"); });
  harness = createHarness();
  start = Date.now();
});

afterEach(async () => {
  await harness.dispose();
  localStorage.removeItem(NAMESPACE_STORAGE_KEY);
  vi.unstubAllGlobals();
});

async function render() {
  await harness.render(
    <NamespaceProvider>
      <CapabilityProvider><Probe /></CapabilityProvider>
    </NamespaceProvider>,
  );
}

describe("health snapshots of several namespaces", () => {
  it("does not restore a read-only proof from an older snapshot", async () => {
    await receive("tenant-a", readOnly, 1);
    await receive("tenant-b", writable, 2);
    await render();
    expect(verdict()).toContain("FERRUM_ADMIN_READ_ONLY");

    await open("tenant-b");
    expect(verdict()).toBe("editable");

    await open("tenant-a");
    expect(verdict()).toBe("editable");

    await receive("tenant-a", auditOutage, 3);
    expect(verdict()).toBe("editable");
  });

  it("does not clear a read-only proof with an older snapshot", async () => {
    await receive("tenant-a", writable, 1);
    await receive("tenant-b", readOnly, 2);
    await render();
    expect(verdict()).toBe("editable");

    await open("tenant-b");
    expect(verdict()).toContain("FERRUM_ADMIN_READ_ONLY");

    await open("tenant-a");
    expect(verdict()).toContain("FERRUM_ADMIN_READ_ONLY");

    await receive("tenant-a", auditOutage, 3);
    expect(verdict()).toContain("FERRUM_ADMIN_READ_ONLY");

    await receive("tenant-a", writable, 4);
    expect(verdict()).toBe("editable");
  });
});
