import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuardVerificationError } from "./conditionalWrite";
import { getApiErrorMessage } from "./client";
import { MutationOutcomeUnknownError } from "./mutationOutcome";
import {
  AcmeCertificateChangedError,
  AcmeCertificateUnverifiableError,
  AcmeFinalizationUnknownError,
  ManagedRecordChangedError,
  ManagedRecordUnverifiableError,
  createAcmeCertificate,
  createAcmeOrder,
  finalizeAcmeOrder,
  getAcmeCertificate,
  renewAcmeCertificate,
  removeAcmeCertificate,
  removeManagedRecord,
  replaceManagedRecord,
  updateAcmeCertificate,
  type AcmeCertificateRecord,
  type AcmeCertificateRequest,
  type ManagedTlsRecord,
  type ManagedTlsRequest,
} from "./tls";

const ADMIN_TLS_ACME_CERTIFICATES_PATTERN = /\/admin\/tls\/acme\/certificates$/;
const ADMIN_TLS_ACME_CERTIFICATES_EDGE_PATTERN = /\/admin\/tls\/acme\/certificates\/edge-cert$/;

interface CapturedRequest {
  url: string;
  method: string;
  namespace: string | null;
  ifMatch: string | null;
  body: unknown;
}

class BasedRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    if (typeof input === "string" && input.startsWith("/")) {
      input = new URL(input, "http://localhost").toString();
    }
    super(input, init);
  }
}

const shown: AcmeCertificateRecord = {
  id: "edge-cert",
  domains: ["example.com"],
  directory_url: "https://ca.example/directory",
  status: "issued",
  source_uri: "acme://certificates/edge-cert",
  fingerprint_sha256: "pair-1",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const request: AcmeCertificateRequest = {
  id: "edge-cert",
  domains: ["example.com"],
  directory_url: "https://ca.example/directory",
  cert_pem: "-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----",
  key_pem: "-----BEGIN PRIVATE KEY-----\nAQID\n-----END PRIVATE KEY-----",
};

const rotation: ManagedTlsRequest = {
  id: "edge-cert",
  cert_pem: "-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----",
  key_pem: "-----BEGIN PRIVATE KEY-----\nAQID\n-----END PRIVATE KEY-----",
};

const captured: CapturedRequest[] = [];
/** What the gateway currently stores, and the tag its item read carries. */
let stored: unknown;
let etag: string | null;
let writeStatus: number;
/** Status of the item read; anything but 200 is a failure of the read itself. */
let readStatus: number;

beforeEach(() => {
  captured.length = 0;
  stored = shown;
  etag = '"rev-1"';
  writeStatus = 200;
  readStatus = 200;
  vi.stubGlobal("Request", BasedRequest);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Request | string | URL) => {
      const outgoing = input instanceof Request ? input : new Request(String(input));
      const text = await outgoing.clone().text();
      captured.push({
        url: outgoing.url,
        method: outgoing.method,
        namespace: outgoing.headers.get("x-ferrum-namespace"),
        ifMatch: outgoing.headers.get("if-match"),
        body: text ? JSON.parse(text) : undefined,
      });
      if (outgoing.method === "GET") {
        if (readStatus !== 200) {
          return Response.json({ error: "read failed" }, { status: readStatus });
        }
        if (stored === null) return Response.json({ error: "not found" }, { status: 404 });
        return Response.json(stored, etag ? { headers: { etag } } : undefined);
      }
      if (writeStatus === 412) {
        return Response.json({ error: "has changed since the supplied If-Match" }, { status: 412 });
      }
      if (writeStatus === 404) return Response.json({ error: "not found" }, { status: 404 });
      return outgoing.method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json(stored);
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

const writes = () => captured.filter(({ method }) => method !== "GET");

describe("ACME certificate API wiring", () => {
  it("treats import, read, replace, and delete as fleet-global operations", async () => {
    localStorage.setItem("ferrum:namespace", "production");
    await createAcmeCertificate(request);
    await getAcmeCertificate("edge-cert");
    await updateAcmeCertificate("edge-cert", { ...request, id: "wrong-id" }, shown);
    await removeAcmeCertificate("edge-cert", shown);

    expect(captured.map(({ method }) => method)).toEqual(["POST", "GET", "GET", "PUT", "GET", "DELETE"]);
    expect(captured.every(({ namespace }) => namespace === null)).toBe(true);
    expect(captured[0].url).toMatch(ADMIN_TLS_ACME_CERTIFICATES_PATTERN);
    expect(captured[1].url).toMatch(ADMIN_TLS_ACME_CERTIFICATES_EDGE_PATTERN);
    expect(captured[3].body).toMatchObject({ id: "edge-cert", key_pem: request.key_pem });
    expect(captured[5].url).toMatch(ADMIN_TLS_ACME_CERTIFICATES_EDGE_PATTERN);
    localStorage.clear();
  });
});

describe("stale ACME certificate dialogs (#801)", () => {
  it.each(["replace", "delete"] as const)(
    "%s is conditional on the read that matched the row the operator chose",
    async (operation) => {
      if (operation === "replace") await updateAcmeCertificate("edge-cert", request, shown);
      else await removeAcmeCertificate("edge-cert", shown);

      expect(captured.map(({ method }) => method)).toEqual([
        "GET",
        operation === "replace" ? "PUT" : "DELETE",
      ]);
      expect(writes()[0].ifMatch).toBe('"rev-1"');
    },
  );

  it.each([
    ["replaced material", { fingerprint_sha256: "pair-2", updated_at: "2026-01-02T00:00:00Z" }],
    // Edge stamps every write, so a same-material replacement differs only here.
    ["a same-material replacement", { updated_at: "2026-01-01T00:00:00.000000001Z" }],
    ["a same-id re-creation", { created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-02T00:00:00Z" }],
    ["changed domains", { domains: ["example.com", "www.example.com"] }],
  ])("refuses, sending nothing, after %s", async (_, change) => {
    stored = { ...shown, ...change };
    for (const write of [
      () => updateAcmeCertificate("edge-cert", request, shown),
      () => removeAcmeCertificate("edge-cert", shown),
    ]) {
      await expect(write()).rejects.toBeInstanceOf(AcmeCertificateChangedError);
    }
    expect(writes()).toEqual([]);
  });

  it("refuses a record deleted since it was chosen as changed, sending nothing", async () => {
    stored = null;
    await expect(removeAcmeCertificate("edge-cert", shown)).rejects.toBeInstanceOf(
      AcmeCertificateChangedError,
    );
    expect(writes()).toEqual([]);
  });

  it("reports the gateway's 412 as a changed record", async () => {
    writeStatus = 412;
    await expect(updateAcmeCertificate("edge-cert", request, shown)).rejects.toBeInstanceOf(
      AcmeCertificateChangedError,
    );
    await expect(removeAcmeCertificate("edge-cert", shown)).rejects.toBeInstanceOf(
      AcmeCertificateChangedError,
    );
  });

  it("reports a record deleted between the verification read and the write as changed", async () => {
    writeStatus = 404;
    await expect(updateAcmeCertificate("edge-cert", request, shown)).rejects.toBeInstanceOf(
      AcmeCertificateChangedError,
    );
    await expect(removeAcmeCertificate("edge-cert", shown)).rejects.toBeInstanceOf(
      AcmeCertificateChangedError,
    );
  });

  it("fails closed without a strong ETag", async () => {
    etag = null;
    await expect(removeAcmeCertificate("edge-cert", shown)).rejects.toBeInstanceOf(
      GuardVerificationError,
    );
    await expect(updateAcmeCertificate("edge-cert", request, shown)).rejects.toBeInstanceOf(
      GuardVerificationError,
    );
    expect(writes()).toEqual([]);
  });
});

describe("stale managed TLS delete (#801)", () => {
  const row: ManagedTlsRecord = {
    id: "edge-cert",
    name: "Edge",
    kind: "certificate",
    source_uri: "managed://certificates/edge-cert",
    fingerprint_sha256: "pair-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };

  it("deletes conditionally on the read that matched the row", async () => {
    stored = row;
    await removeManagedRecord("certificates", "edge-cert", row);
    expect(captured.map(({ method }) => method)).toEqual(["GET", "DELETE"]);
    expect(writes()[0].ifMatch).toBe('"rev-1"');
  });

  it.each([
    ["renamed", { name: "Edge (rotated)", updated_at: "2026-01-02T00:00:00Z" }],
    ["rotated", { fingerprint_sha256: "pair-2" }],
    ["rotated with the same material", { updated_at: "2026-01-01T00:00:00.000000001Z" }],
    ["re-created", { created_at: "2026-01-02T00:00:00Z" }],
  ])("refuses a %s record, sending nothing", async (_, change) => {
    stored = { ...row, ...change };
    await expect(removeManagedRecord("certificates", "edge-cert", row)).rejects.toBeInstanceOf(
      ManagedRecordChangedError,
    );
    expect(writes()).toEqual([]);
  });

  it("reports the gateway's 412 as a changed record", async () => {
    stored = row;
    writeStatus = 412;
    await expect(removeManagedRecord("certificates", "edge-cert", row)).rejects.toBeInstanceOf(
      ManagedRecordChangedError,
    );
  });

  it("refuses to rotate or delete a record that is already gone, sending nothing", async () => {
    stored = null;
    for (const write of [
      () => replaceManagedRecord("certificates", "edge-cert", rotation, row),
      () => removeManagedRecord("certificates", "edge-cert", row),
    ]) {
      await expect(write()).rejects.toBeInstanceOf(ManagedRecordChangedError);
    }
    expect(writes()).toEqual([]);
  });
});

describe("a verification read that fails (#801)", () => {
  const row: ManagedTlsRecord = {
    id: "edge-cert",
    name: "Edge",
    kind: "certificate",
    source_uri: "managed://certificates/edge-cert",
    fingerprint_sha256: "pair-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };

  // Neither "changed" (which tells the operator someone else wrote) nor a
  // write that nothing verified: the current content is simply unknown.
  it.each([
    [
      "ACME replace",
      () => updateAcmeCertificate("edge-cert", request, shown),
      AcmeCertificateUnverifiableError,
    ],
    [
      "ACME delete",
      () => removeAcmeCertificate("edge-cert", shown),
      AcmeCertificateUnverifiableError,
    ],
    [
      "managed rotation",
      () => replaceManagedRecord("certificates", "edge-cert", rotation, row),
      ManagedRecordUnverifiableError,
    ],
    [
      "managed delete",
      () => removeManagedRecord("certificates", "edge-cert", row),
      ManagedRecordUnverifiableError,
    ],
  ])("refuses %s as unverifiable, sending no write", async (_, write, expected) => {
    for (const status of [403, 503]) {
      captured.length = 0;
      readStatus = status;
      const refused = await write().then(() => null, (error: unknown) => error);

      expect(refused).toBeInstanceOf(expected);
      expect((refused as Error).cause).toMatchObject({ response: { status } });
      expect(captured.map(({ method }) => method)).toEqual(["GET"]);
    }
  });
});

describe("ACME order writes the gateway refuses before it runs them", () => {
  class BasedRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      if (typeof input === "string" && input.startsWith("/")) {
        input = new URL(input, "http://localhost").toString();
      }
      super(input, init);
    }
  }

  beforeEach(() => vi.stubGlobal("Request", BasedRequest));

  afterEach(() => vi.unstubAllGlobals());

  const attempts: Array<[string, () => Promise<unknown>]> = [
    ["create", () => createAcmeOrder({
      id: "order-1",
      domains: ["a.example.com"],
      directory_url: "https://ca.example/directory",
      terms_of_service_agreed: true,
    })],
    ["finalize", () => finalizeAcmeOrder("order-1")],
    ["renew", () => renewAcmeCertificate("cert-1", { id: "renew-1", terms_of_service_agreed: true })],
  ];

  it.each([
    [501, { error: "ACME order creation requires the 'acme' Cargo feature" }],
    [503, {
      error: "Admin mutations are refused because the audit pipeline cannot durably record events",
      audit_unavailable_reason: "spool_io_error",
    }],
  ])("reports the gateway's %d as a definite refusal with its message, not an unknown outcome", async (status, body) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));
    for (const [what, attempt] of attempts) {
      const error = await attempt().then(
        () => { throw new Error(`${what} unexpectedly succeeded`); },
        (e: unknown) => e,
      );
      expect(error, what).not.toBeInstanceOf(MutationOutcomeUnknownError);
      expect(error, what).not.toBeInstanceOf(AcmeFinalizationUnknownError);
      expect(await getApiErrorMessage(error, "fallback"), what).toContain(body.error);
    }
  });

  it.each([null, 1, ""])("keeps the outcome unknown when a 503 gives %j as the audit reason", async (reason) => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      Response.json({ error: "Unavailable", audit_unavailable_reason: reason }, { status: 503 })));
    for (const [what, attempt] of attempts) {
      await expect(attempt(), what).rejects.toBeInstanceOf(
        what === "finalize" ? AcmeFinalizationUnknownError : MutationOutcomeUnknownError,
      );
    }
  });
});
