import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as specs from "./apiSpecs";
import { getApiErrorDetail, setApiErrorHandler, setCsrfToken } from "./client";
import { MutationOutcomeUnknownError } from "./mutationOutcome";
import { RedactedWriteError } from "./secretRedaction";
import { stubFetch } from "@/test/__tests__/harness";

const scope = { namespace: "tenant-a" };
const summary: specs.ApiSpecSummary = {
  id: "orders-spec", proxy_id: "orders", spec_version: "3.1.0",
  spec_format: "yaml", title: "Orders", info_version: "1.0", description: null,
  contact_name: null, contact_email: null, license_name: null, license_identifier: null,
  tags: ["orders"], server_urls: ["https://orders.example.test"], operation_count: 2,
  uncompressed_size: 80, content_hash: "fixture-hash",
  created_at: "2026-09-01T00:00:00Z", updated_at: "2026-09-01T00:00:00Z",
};
let requests: Request[];
const respond = vi.fn<(request: Request) => Response>();
const popup = vi.fn();

beforeEach(() => {
  requests = [];
  respond.mockReset();
  popup.mockClear();
  setApiErrorHandler(popup);
  setCsrfToken("fixture-csrf");
  stubFetch((request) => {
    requests.push(request);
    return respond(request);
  });
});
afterEach(() => {
  setApiErrorHandler(undefined);
  setCsrfToken(null);
  localStorage.clear();
  vi.unstubAllGlobals();
});

function listPage(items = [summary], total = items.length, offset = 0, next: number | null = null) {
  return { items, total, offset, next_offset: next, limit: 250 };
}

describe("API spec request contracts", () => {
  it("serializes filters, preserves zero offsets, and omits empty or undefined filters", async () => {
    respond.mockReturnValue(Response.json(listPage()));
    expect(await specs.list(scope, {
      offset: 0, limit: 25, proxy_id: "orders", title_contains: "order & stock",
      has_tag: "", spec_version: undefined, updated_since: "2026-09-01T00:00:00Z",
      sort_by: "updated_at", order: "desc",
    })).toEqual(listPage());
    const url = new URL(requests[0].url);
    expect(url.pathname).toBe("/api/proxy/api-specs");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      offset: "0", limit: "25", proxy_id: "orders", title_contains: "order & stock",
      updated_since: "2026-09-01T00:00:00Z", sort_by: "updated_at", order: "desc",
    });
    expect(requests[0].headers.get("X-Ferrum-Namespace")).toBe("tenant-a");
  });

  it("accepts default filters and a truly empty inventory", async () => {
    respond.mockImplementation(() => Response.json(listPage([])));
    expect(await specs.list(scope)).toEqual(listPage([]));
    expect(new URL(requests[0].url).search).toBe("");
    expect(await specs.listAll(scope)).toEqual([]);
  });

  it("collects the items/next_offset envelope under the captured namespace", async () => {
    respond.mockImplementationOnce(() => {
      localStorage.setItem("ferrum:namespace", "tenant-b");
      return Response.json(listPage([summary], 2, 0, 1));
    }).mockImplementationOnce(() => Response.json(listPage([{ ...summary, id: "stock" }], 2, 1)));
    expect((await specs.listAll(scope)).map((item) => item.id)).toEqual(["orders-spec", "stock"]);
    expect(requests.map((request) => new URL(request.url).searchParams.get("offset"))).toEqual(["0", "1"]);
    expect(requests.every((request) => request.headers.get("X-Ferrum-Namespace") === "tenant-a")).toBe(true);
  });

  it.each([
    ["negative total", { total: -1 }, "inconsistent"],
    ["fractional total", { total: 1.5 }, "inconsistent"],
    ["wrong offset", { offset: 2 }, "inconsistent"],
    ["too many records", { total: 0 }, "more API specs"],
    ["missing cursor", { total: 2 }, "stopped advancing"],
    ["empty intermediate page", { total: 2, items: [], next_offset: 1 }, "stopped advancing"],
    ["repeated cursor", { total: 2, next_offset: 0 }, "non-advancing"],
    ["fractional cursor", { total: 2, next_offset: 0.5 }, "non-advancing"],
  ] as const)("rejects %s instead of silently truncating the inventory", async (_label, changes, message) => {
    respond.mockImplementation(() => Response.json({ ...listPage(), ...changes }));
    await expect(specs.listAll(scope)).rejects.toThrow(message);
    expect(requests).toHaveLength(1);
  });

  it("stops collecting when its signal aborts between pages", async () => {
    const controller = new AbortController();
    respond.mockImplementationOnce(() => {
      controller.abort();
      return Response.json(listPage([summary], 2, 0, 1));
    });
    await expect(specs.listAll(scope, controller.signal)).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it("rejects a total that changes between pages", async () => {
    respond.mockImplementationOnce(() => Response.json(listPage([summary], 2, 0, 1)))
      .mockImplementationOnce(() => Response.json(listPage([summary], 3, 1, 2)));
    await expect(specs.listAll(scope)).rejects.toThrow("changed API spec pagination total");
    expect(requests).toHaveLength(2);
  });

  it("rejects a spec repeated across pages under an unchanged total (#577)", async () => {
    // Page 1 is [orders-spec, stock]; a delete plus an earlier-sorting insert
    // shifts page 2 back one row, repeating stock and skipping another spec.
    const stock = { ...summary, id: "stock" };
    respond.mockImplementationOnce(() => Response.json(listPage([summary, stock], 4, 0, 2)))
      .mockImplementationOnce(() => Response.json(listPage([stock, { ...summary, id: "zeta" }], 4, 2)));
    await expect(specs.listAll(scope)).rejects.toThrow("repeated API spec");
    expect(requests).toHaveLength(2);
  });

  it("requests YAML document text without converting it to a JSON envelope", async () => {
    const document = "openapi: 3.1.0\ninfo:\n  title: Orders\n";
    respond.mockReturnValue(new Response(document, { headers: { "content-type": "application/yaml" } }));
    expect(await specs.getDocument(scope, "orders-spec")).toBe(document);
    expect(requests[0].headers.get("accept")).toBe("application/yaml");
    expect(new URL(requests[0].url).pathname).toBe("/api/proxy/api-specs/orders-spec");
  });

  it.each([
    ["create", "  {\"openapi\":\"3.1.0\"}", "POST", "application/json"],
    ["update", "openapi: 3.1.0\n", "PUT", "application/yaml"],
  ] as const)("sends raw %s material with its detected content type", async (action, document, method, contentType) => {
    const accepted: specs.ApiSpecCreateResponse = {
      id: "orders-spec", proxy_id: "orders", spec_version: "3.1.0", content_hash: "hash",
    };
    respond.mockReturnValue(Response.json(accepted));
    const result = action === "create"
      ? await specs.create(scope, document)
      : await specs.update(scope, "orders-spec", document);
    expect(result).toEqual(accepted);
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe(method);
    expect(new URL(requests[0].url).pathname).toBe(
      `/api/proxy/api-specs${action === "update" ? "/orders-spec" : ""}`,
    );
    expect(requests[0].headers.get("content-type")).toBe(contentType);
    expect(requests[0].headers.get("X-CSRF-Token")).toBe("fixture-csrf");
    expect(requests[0].headers.get("X-Ferrum-Namespace")).toBe("tenant-a");
    expect(await requests[0].text()).toBe(document);
  });

  it("deletes only the named spec in the bound namespace", async () => {
    respond.mockReturnValue(new Response(null, { status: 204 }));
    await specs.remove(scope, "orders-spec");
    expect(requests[0].method).toBe("DELETE");
    expect(new URL(requests[0].url).pathname).toBe("/api/proxy/api-specs/orders-spec");
    expect(requests[0].headers.get("X-Ferrum-Namespace")).toBe("tenant-a");
  });

  it("reports a refused local path segment without an unknown-outcome warning", async () => {
    const error = await specs
      .update(scope, ".", "openapi: 3.1.0")
      .catch((failure: unknown) => failure);

    expect(error).toMatchObject({ name: "PathSegmentError" });
    expect(requests).toHaveLength(0);
    expect(popup).not.toHaveBeenCalled();
  });

  it.each([
    [{ error: "Spec parse failed", code: "invalid_yaml", details: "line 3: expected mapping" },
      "invalid_yaml: line 3: expected mapping"],
    [{ error: "Validation failed", failures: [{ resource_type: "proxy", id: "orders", errors: ["hosts required"] }] },
      "Validation failed\nproxy (orders): hosts required"],
  ])("retains actionable error data, without the request", async (body, detail) => {
    respond.mockReturnValue(Response.json(body, { status: 400 }));
    const error = await specs.create(scope, "invalid").catch((failure: unknown) => failure);
    // The document can carry plugin secrets, so the failure is redacted (#485).
    expect(error).toBeInstanceOf(RedactedWriteError);
    if (!(error instanceof RedactedWriteError)) throw new Error("Expected a redacted write error");
    expect(error.response?.status).toBe(400);
    expect(error).not.toHaveProperty("request");
    expect(await getApiErrorDetail(error)).toBe(detail);
    expect(popup).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["import", () => specs.create(scope, "openapi: 3.1.0")],
    ["replacement", () => specs.update(scope, "orders-spec", "openapi: 3.1.0")],
  ])("reports the gateway's own message when its audit policy refuses the %s", async (_write, attempt) => {
    const refusal = "Admin mutations are refused because the audit pipeline cannot durably record events";
    respond.mockImplementation(() =>
      Response.json({ error: refusal, audit_unavailable_reason: "spool_io_error" }, { status: 503 }));
    const error = await attempt().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(RedactedWriteError);
    expect(await getApiErrorDetail(error)).toBe(refusal);
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["import", (document: string) => specs.create(scope, document)],
    ["replacement", (document: string) => specs.update(scope, "orders-spec", document)],
  ])("still recognizes the refusal when the %s holds a value that its field name contains", async (_write, attempt) => {
    respond.mockImplementation(() =>
      Response.json({ error: "Admin mutations are refused", audit_unavailable_reason: "spool_io_error" }, { status: 503 }));
    const error = await attempt("info:\n  description: unavailable\n").catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(RedactedWriteError);
    if (!(error instanceof RedactedWriteError)) throw new Error("Expected a redacted write error");
    // The submitted value is still removed from the body, field names included.
    expect(JSON.stringify(error.data)).not.toContain("unavailable");
    expect(await getApiErrorDetail(error)).toBe("Admin mutations are refused");
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["import", (document: string) => specs.create(scope, document)],
    ["replacement", (document: string) => specs.update(scope, "orders-spec", document)],
  ])("keeps the outcome of the %s unknown when redaction turns a numeric audit reason into text", async (_write, attempt) => {
    respond.mockImplementation(() =>
      Response.json({ error: "Unavailable", audit_unavailable_reason: 1 }, { status: 503 }));
    // A number submitted as a trigger operand is redacted where the body repeats it.
    const error = await attempt(JSON.stringify({
      openapi: "3.1.0",
      "x-ferrum-plugins": [{
        plugin_name: "waf",
        config: {},
        trigger: { when: { match: { header: { name: "x-skip", value: { exact: [1] } } } } },
      }],
    })).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(MutationOutcomeUnknownError);
    if (!(error instanceof MutationOutcomeUnknownError)) throw new Error("Expected an unknown outcome");
    expect(error.cause).toMatchObject({ data: { audit_unavailable_reason: "[REDACTED]" } });
    expect(requests).toHaveLength(1);
  });

  it("reports an uncertain import once without replaying the write", async () => {
    respond.mockImplementation(() => Response.json({ error: "Unavailable" }, { status: 503 }));
    await expect(specs.create(scope, "openapi: 3.1.0")).rejects.toBeInstanceOf(MutationOutcomeUnknownError);
    expect(requests).toHaveLength(1);
    expect(popup).not.toHaveBeenCalled();
  });
});

describe('proxy binding contracts', () => {
  it('reads summary UUIDs via the filtered list and raw content via by-proxy', async () => {
    respond.mockImplementation(request => {
      const url = new URL(request.url);
      if (url.pathname.includes('/by-proxy/')) return new Response('openapi: 3.1.0\n', { headers: { 'content-type': 'application/yaml' } });
      expect(url.searchParams.get('proxy_id')).toBe('orders');
      return Response.json(listPage());
    });
    expect((await specs.listByProxy(scope, 'orders'))[0].id).toBe('orders-spec');
    expect(await specs.getDocumentByProxy(scope, 'orders')).toBe('openapi: 3.1.0\n');
    expect(new URL(requests[1].url).pathname).toBe('/api/proxy/api-specs/by-proxy/orders');
    expect(requests[1].headers.get('accept')).toBe('application/yaml');
    expect(requests.every(r => r.headers.get('X-Ferrum-Namespace') === 'tenant-a')).toBe(true);
  });

  it('does not conflate a documented missing binding and arbitrary failures', async () => {
    respond.mockReturnValue(Response.json({ error: 'API spec not found' }, { status: 404 }));
    expect(await specs.getDocumentByProxy(scope, 'orders')).toBeNull();
    respond.mockReturnValue(Response.json({ error: 'route not found' }, { status: 404 }));
    await expect(specs.getDocumentByProxy(scope, 'orders')).rejects.toThrow();
    expect(popup).not.toHaveBeenCalled();
  });

  it.each([401, 403, 503])('preserves HTTP %s as a failed binding read', async status => {
    respond.mockReturnValue(Response.json({ error: 'unavailable' }, { status }));
    await expect(specs.getDocumentByProxy(scope, 'orders')).rejects.toThrow();
  });

  it('accepts an empty metadata collection but rejects mismatched IDs and invalid envelopes', async () => {
    respond.mockReturnValue(Response.json(listPage([])));
    expect(await specs.listByProxy(scope, 'orders')).toEqual([]);
    respond.mockReturnValue(Response.json(listPage([{ ...summary, proxy_id: 'other' }])));
    await expect(specs.listByProxy(scope, 'orders')).rejects.toThrow('inconsistent');
    respond.mockReturnValue(Response.json({ openapi: '3.1.0', info: {} }));
    await expect(specs.listByProxy(scope, 'orders')).rejects.toThrow('inconsistent');
  });
});

it('does not accept an empty or non-document successful by-proxy response', async () => {
  respond.mockReturnValue(new Response('', { headers: { 'content-type': 'application/yaml' } }));
  await expect(specs.getDocumentByProxy(scope, 'orders')).rejects.toThrow('invalid bound spec document');
  respond.mockReturnValue(Response.json({ items: [] }));
  await expect(specs.getDocumentByProxy(scope, 'orders')).rejects.toThrow('invalid bound spec document');
});
