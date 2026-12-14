import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GatewayTrustBundle, GatewayTrustBundleCreate, GatewayTrustStatus } from "@/api/trust";
import { inputByLabel } from "@/test/fields";
import { click, createHarness, fill, page, panel, selectTab, settle, stubFetch } from "@/test/__tests__/harness";
import { meshResponses } from "@/test/__tests__/meshFixtures";
import MeshPage from "./index";

vi.mock("@/stores/namespace", () => ({
  useNamespace: () => ({ selectedNamespace: "tenant-a", scope: { namespace: "tenant-a" } }),
}));
let ui: ReturnType<typeof createHarness>;
let bundle: GatewayTrustBundle | undefined;
let conflict: boolean;
let failure: boolean;
let writes: Request[];
/** What the gateway reports as live; `undefined` mirrors the stored bundle. */
let live: Partial<GatewayTrustStatus> | undefined;
let failBundleReads: boolean;
let holdBundleRead: Promise<void> | null;
let holdStatusRead: Promise<void> | null;
const original: GatewayTrustBundle = {
  id: "trust-a", namespace: "tenant-a", trust_domain: "local.example.test", revision: 3,
  bundle: { local: { trust_domain: "local.example.test", x509_authorities: ["YQ=="] } },
};

beforeEach(() => {
  ui = createHarness();
  bundle = undefined;
  conflict = false;
  failure = false;
  writes = [];
  live = undefined;
  failBundleReads = false;
  holdBundleRead = null;
  holdStatusRead = null;
  stubFetch(async (request) => {
    const path = new URL(request.url).pathname.replace("/api/proxy/", "");
    if (request.method !== "GET") {
      writes.push(request);
      if (failure) return Response.json({ error: "trust update rejected" }, { status: 400 });
      if (conflict) return Response.json({ error: "Revision conflict", expected_revision: 3, current_revision: 4 }, { status: 409 });
      if (request.method === "DELETE") {
        bundle = undefined;
        return new Response(null, { status: 204 });
      }
      const body = await request.clone().json() as GatewayTrustBundleCreate;
      bundle = { ...original, ...body, revision: (bundle?.revision ?? 0) + 1 };
      return Response.json(bundle);
    }
    if (path in meshResponses) return Response.json(meshResponses[path]);
    if (path === "health") return Response.json({ status: "ok", ready: true, mode: "mesh" });
    if (path === "gateway-trust-bundles") {
      if (holdBundleRead) await holdBundleRead;
      if (failBundleReads) return Response.json({ error: "unavailable" }, { status: 503 });
      return Response.json(page(bundle ? [bundle] : []));
    }
    if (path === "gateway-trust/status") {
      if (holdStatusRead) await holdStatusRead;
      const status: GatewayTrustStatus = {
        namespace: "tenant-a", configured: Boolean(bundle), authority_unresolved: false, generation: "test-generation",
        process: { published_generations_total: 3, load_rejections_total: 0, ambiguous_authority_total: 0,
          last_published_unix_seconds: 1788220800, last_failure_reason: "none" },
        ...(bundle && { bundle: liveSummary(bundle) }),
        ...live,
      };
      return Response.json(status);
    }
    throw new Error(`Unexpected trust request: ${path}`);
  });
});
afterEach(async () => {
  await ui.dispose();
  vi.unstubAllGlobals();
});

function liveSummary(published: GatewayTrustBundle) {
  return {
    namespace: published.namespace, trust_domain: published.trust_domain, revision: published.revision,
    x509_authority_count: 1, jwt_authority_count: 0, federated_count: 0, updated_at: "2026-09-01T00:00:00Z",
  };
}

function publicationCard() {
  const card = [...panel().querySelectorAll("div")].find((element) =>
    element.firstElementChild?.firstElementChild?.textContent === "Publication status");
  expect(card).toBeTruthy();
  return card!;
}

function publicationText() {
  return publicationCard().textContent ?? "";
}

/** The badge beside the "Publication status" heading. */
function publicationBadge() {
  return publicationCard().firstElementChild?.children[1]?.textContent ?? "";
}

async function mountTrust() {
  await ui.render(<MeshPage />);
  await selectTab("Trust");
  await settle(() => expect(panel().textContent).toContain("Publication status"));
}

function dialog() {
  const element = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(element).not.toBeNull();
  return element!;
}

async function mount() {
  await ui.render(<MeshPage />);
  await selectTab("Trust");
  await settle(() => expect(panel().textContent).toContain(bundle ? "revision 3" : "Create Trust Bundle"));
}

it("creates, rotates and revokes namespace trust with complete public material", async () => {
  await mount();
  expect(panel().textContent).toContain("Create one to establish mesh identity");
  await click("Create Trust Bundle", panel());
  await click("Create bundle", dialog());
  await settle(() => expect(document.body.textContent).toContain("Trust domain is required"));
  expect(writes).toHaveLength(0);
  await fill(inputByLabel(dialog(), "Resource ID"), "trust-a");
  await fill(inputByLabel(dialog(), "Trust domain"), "local.example.test");
  await fill(inputByLabel(dialog(), "Refresh hint (seconds)"), "60");
  const areas = dialog().querySelectorAll("textarea");
  await fill(areas[0], "YQ==");
  const authorities = [{ key_id: "public-fixture", public_key_pem: '{"kty":"RSA","n":"AQ","e":"AQAB"}' }];
  await fill(areas[1], JSON.stringify(authorities));
  const federated = [{ trust_domain: "remote.example.test", x509_authorities: ["Yg=="] }];
  await fill(areas[2], JSON.stringify(federated));
  await click("Create bundle", dialog());
  await settle(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  await settle(() => expect(panel().textContent).toContain("revision 1"));
  const expected: GatewayTrustBundleCreate = {
    id: "trust-a", trust_domain: "local.example.test",
    bundle: { local: { trust_domain: "local.example.test", x509_authorities: ["YQ=="],
      jwt_authorities: authorities, refresh_hint_seconds: 60 }, federated },
  };
  expect(await writes[0].json()).toEqual(expected);
  expect(panel().textContent).toContain("1 X.509 · 1 JWT · 1 federated");
  await click("Edit / Rotate", panel());
  expect(inputByLabel(dialog(), "Resource ID").disabled).toBe(true);
  expect(dialog().textContent).toContain("exact revision you loaded: 1");
  await fill(inputByLabel(dialog(), "Refresh hint (seconds)"), "120");
  await click("Save rotation", dialog());
  await settle(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  await settle(() => expect(panel().textContent).toContain("revision 2"));
  expect(await writes[1].json()).toEqual({ ...expected, revision: 1,
    bundle: { ...expected.bundle, local: { ...expected.bundle.local, refresh_hint_seconds: 120 } } });
  await click("Delete", panel());
  expect(dialog().textContent).toContain('revokes namespace "tenant-a"');
  await click("Cancel", dialog());
  expect(writes).toHaveLength(2);
  await click("Delete", panel());
  await click("Revoke Trust Bundle", dialog());
  await settle(() => expect(panel().textContent).toContain("Create Trust Bundle"));
  expect(writes.map((request) => request.method)).toEqual(["POST", "PUT", "DELETE"]);
  expect(new URL(writes[2].url).pathname).toBe("/api/proxy/gateway-trust-bundles/trust-a");
  expect(writes.every((request) => request.headers.get("X-Ferrum-Namespace") === "tenant-a")).toBe(true);
});

it("keeps stale rotation edits on conflict, then reloads without an unchecked overwrite", async () => {
  bundle = original;
  conflict = true;
  await mount();
  await click("Edit / Rotate", panel());
  await fill(inputByLabel(dialog(), "Refresh hint (seconds)"), "90");
  await click("Save rotation", dialog());
  await settle(() => expect(dialog().textContent).toContain("Trust bundle changed concurrently"));
  expect(dialog().textContent).toContain("expected revision 3");
  await click("Keep unsaved edits", dialog());
  expect(inputByLabel(dialog(), "Refresh hint (seconds)").value).toBe("90");
  await click("Save rotation", dialog());
  await settle(() => expect(dialog().textContent).toContain("Trust bundle changed concurrently"));
  bundle = { ...original, revision: 4 };
  await click("Reload current bundle", dialog());
  await settle(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  expect(panel().textContent).toContain("revision 4");
  expect(writes).toHaveLength(2);
  for (const request of writes) expect(await request.json()).toMatchObject({ revision: 3 });
});

it("keeps an editor and the published bundle on ordinary save and revoke failures", async () => {
  bundle = original;
  failure = true;
  await mount();
  await click("Edit / Rotate", panel());
  await click("Save rotation", dialog());
  await settle(() => expect(document.body.textContent).toContain("trust update rejected"));
  expect(dialog().textContent).toContain("Edit / rotate trust bundle");
  await click("Cancel", dialog());
  await click("Delete", panel());
  await click("Revoke Trust Bundle", dialog());
  await settle(() => expect(writes).toHaveLength(2));
  expect(panel().textContent).toContain("revision 3");
  await act(async () => { await Promise.resolve(); });
  expect(dialog().textContent).toContain("Delete trust for local.example.test");
});

it("does not call a just-created bundle published before the gateway publishes it (#805)", async () => {
  await mount();
  // The control plane has not polled yet: nothing is live.
  live = { configured: false, bundle: null };
  await click("Create Trust Bundle", panel());
  await fill(inputByLabel(dialog(), "Trust domain"), "local.example.test");
  await fill(dialog().querySelectorAll("textarea")[0], "YQ==");
  await click("Create bundle", dialog());
  await settle(() => expect(panel().textContent).toContain("revision 1"));
  // Status says configured "no" because nothing reached the live swap yet...
  await settle(() => expect(panel().textContent).toContain("Publication status"));
  expect(publicationBadge()).toBe("publication unconfirmed");
  expect(publicationText()).toContain("Stored revision 1");
  expect(publicationText()).toContain("live revision none");

  // ...and the operator can confirm publication once it happens.
  live = undefined;
  await click("Refresh status", panel());
  await settle(() => expect(publicationBadge()).toBe("published"));
  expect(publicationText()).toContain("live revision 1");
});

it("keeps a rotation unconfirmed while the gateway still serves the prior revision (#805)", async () => {
  bundle = { ...original, revision: 3 };
  live = { bundle: liveSummary({ ...original, revision: 2 }) };
  await mountTrust();
  expect(publicationBadge()).toBe("publication unconfirmed");
  expect(publicationText()).toContain("Stored revision 3");
  expect(publicationText()).toContain("live revision 2");
});

it.each([
  ["another trust domain", { trust_domain: "other.example.test" }],
  ["another namespace", { namespace: "tenant-b" }],
])("does not confirm publication of %s at the stored revision (#805)", async (_, change) => {
  bundle = original;
  live = { bundle: { ...liveSummary(original), ...change } };
  await mountTrust();
  expect(publicationBadge()).toBe("publication unconfirmed");
});

it("does not call a revoked bundle published while the gateway still serves it (#805)", async () => {
  bundle = undefined;
  live = { configured: true, bundle: liveSummary(original) };
  await mountTrust();
  expect(publicationBadge()).toBe("publication unconfirmed");
  expect(publicationText()).toContain("Stored revision none");
});

it("still reports an unresolved authority as unresolved (#805)", async () => {
  bundle = original;
  live = { authority_unresolved: true };
  await mountTrust();
  expect(publicationBadge()).toBe("unresolved");
});

it("confirms a bundle the gateway reports live at the stored revision (#805)", async () => {
  bundle = original;
  await mountTrust();
  expect(publicationBadge()).toBe("published");
  expect(publicationText()).toContain("Stored revision 3 · live revision 3");
  expect(publicationText()).not.toContain("does not yet report");
});

it("does not confirm publication from a bundle read that failed to refresh (#805)", async () => {
  bundle = original;
  live = { bundle: liveSummary(original) };
  await mountTrust();
  expect(publicationBadge()).toBe("published");
  // Another administrator rotates to revision 4; the gateway still serves 3,
  // and this tab's bundle refresh fails, keeping the cached revision 3.
  bundle = { ...original, revision: 4 };
  failBundleReads = true;
  await click("Refresh status", panel());
  await settle(() => expect(publicationBadge()).toBe("publication unconfirmed"));
  // Once the refresh fails, the cached revision 3 is not presented as current.
  await settle(() => expect(publicationText()).toContain("Stored revision unknown"));
  expect(publicationBadge()).toBe("publication unconfirmed");
});

it("does not confirm publication while the stored bundle is still being re-read (#805)", async () => {
  bundle = original;
  live = { bundle: liveSummary(original) };
  await mountTrust();
  expect(publicationBadge()).toBe("published");
  // A rotation to revision 4 elsewhere; the status answers (still revision 3)
  // before the bundle list does.
  bundle = { ...original, revision: 4 };
  let release!: () => void;
  holdBundleRead = new Promise<void>((resolve) => { release = resolve; });
  await click("Refresh status", panel());
  await settle(() => expect(publicationBadge()).toBe("publication unconfirmed"));
  release();
  await settle(() => expect(publicationText()).toContain("Stored revision 4"));
  expect(publicationBadge()).toBe("publication unconfirmed");
});

it("does not confirm publication while the status is still being re-read (#805)", async () => {
  bundle = original;
  live = { bundle: liveSummary(original) };
  await mountTrust();
  expect(publicationBadge()).toBe("published");
  // The bundle list answers first (unchanged); the status answer is pending
  // and will report that nothing is live.
  live = { configured: false, bundle: null };
  let release!: () => void;
  holdStatusRead = new Promise<void>((resolve) => { release = resolve; });
  await click("Refresh status", panel());
  await settle(() => expect(publicationBadge()).toBe("publication unconfirmed"));
  release();
  await settle(() => expect(publicationText()).toContain("live revision none"));
  expect(publicationBadge()).toBe("publication unconfirmed");
});
