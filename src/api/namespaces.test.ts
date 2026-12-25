import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildNamespaceUpdate,
  create,
  get,
  getOccupancy,
  isCascadableDeleteError,
  list,
  remove,
  update,
  validateNamespaceDescription,
  validateNamespaceName,
  NAMESPACE_NAME_MAX_LENGTH,
} from "./namespaces";

const REQUIRED_PATTERN = /required/;
const LENGTH_254_PATTERN = /254/;
const START_WITH_LETTER_PATTERN = /must start with a letter or digit/;
const API_PROXY_NAMESPACES_STAGING_PATTERN = /\/api\/proxy\/namespaces\/staging$/;
const API_PROXY_NAMESPACES_PATTERN = /\/api\/proxy\/namespaces$/;
const API_PROXY_NAMESPACES_QA_PATTERN = /\/api\/proxy\/namespaces\/qa$/;
const API_PROXY_NAMESPACES_QA_CONFIRM_PATTERN = /\/api\/proxy\/namespaces\/qa\?confirm=qa$/;
const API_PROXY_NAMESPACES_A_2FB_PATTERN = /\/api\/proxy\/namespaces\/a%2Fb$/;

/* ================================================================== */
/*  validateNamespaceName (mirrors ^[a-zA-Z0-9][a-zA-Z0-9._-]*$)      */
/* ================================================================== */

describe("validateNamespaceName", () => {
  it("accepts simple names", () => {
    expect(validateNamespaceName("ferrum")).toBeNull();
    expect(validateNamespaceName("staging")).toBeNull();
    expect(validateNamespaceName("Team-A")).toBeNull();
  });

  it("accepts digits, dots, hyphens, and underscores after the first char", () => {
    expect(validateNamespaceName("ns1.prod_eu-west")).toBeNull();
    expect(validateNamespaceName("9lives")).toBeNull();
  });

  it("accepts a name exactly at the 254-character limit", () => {
    expect(validateNamespaceName("a".repeat(NAMESPACE_NAME_MAX_LENGTH))).toBeNull();
  });

  it("rejects the empty string", () => {
    expect(validateNamespaceName("")).toMatch(REQUIRED_PATTERN);
  });

  it("rejects names longer than 254 characters", () => {
    expect(
      validateNamespaceName("a".repeat(NAMESPACE_NAME_MAX_LENGTH + 1)),
    ).toMatch(LENGTH_254_PATTERN);
  });

  it("rejects names starting with a separator", () => {
    expect(validateNamespaceName("-prod")).not.toBeNull();
    expect(validateNamespaceName(".prod")).not.toBeNull();
    expect(validateNamespaceName("_prod")).not.toBeNull();
  });

  it("rejects names with invalid characters", () => {
    expect(validateNamespaceName("my namespace")).not.toBeNull();
    expect(validateNamespaceName("prod/eu")).not.toBeNull();
    expect(validateNamespaceName("tenant@corp")).not.toBeNull();
    expect(validateNamespaceName("émeraude")).not.toBeNull();
  });
});

it("reports the BFF's name refusals with the form's own messages", () => {
  // Length is reported before the grammar, even for a long invalid name.
  expect(validateNamespaceName("-".repeat(NAMESPACE_NAME_MAX_LENGTH + 1))).toMatch(LENGTH_254_PATTERN);
  expect(validateNamespaceName("a\n")).toMatch(START_WITH_LETTER_PATTERN);
});

it("reports the BFF's description refusals with the form's own messages", () => {
  expect(validateNamespaceDescription(`\u0085${"😀".repeat(1024)}\u0085`)).toBeNull();
  expect(validateNamespaceDescription("😀".repeat(1025)))
    .toBe("Namespace description must be at most 1024 characters");
  expect(validateNamespaceDescription("\ud800"))
    .toBe("Namespace description must contain valid Unicode characters");
});

it("compares descriptions using Edge whitespace rules without losing omission or BOM", () => {
  expect(buildNamespaceUpdate(
    { name: "staging", description: "\u0085kept\u2003" },
    { name: "staging", description: "kept" },
  )).toBeNull();
  expect(buildNamespaceUpdate(
    { name: "staging", description: "\ufeff" },
    { name: "staging", description: "" },
  )).toEqual({ description: null });
  expect(buildNamespaceUpdate(
    { name: "staging", description: "" },
    { name: "staging", description: "\ufeff" },
  )).toEqual({ description: "\ufeff" });
});

/* ================================================================== */
/*  buildNamespaceUpdate                                              */
/* ================================================================== */

describe("buildNamespaceUpdate", () => {
  it("returns null when nothing changed", () => {
    expect(
      buildNamespaceUpdate(
        { name: "staging", description: "QA tenant" },
        { name: "staging", description: "QA tenant" },
      ),
    ).toBeNull();
  });

  it("treats a missing current description as empty", () => {
    expect(
      buildNamespaceUpdate({ name: "staging" }, { name: "staging", description: "" }),
    ).toBeNull();
    expect(
      buildNamespaceUpdate(
        { name: "staging", description: null },
        { name: "staging", description: "  " },
      ),
    ).toBeNull();
  });

  it("emits only the name on a pure rename", () => {
    expect(
      buildNamespaceUpdate(
        { name: "staging", description: "QA tenant" },
        { name: "qa", description: "QA tenant" },
      ),
    ).toEqual({ name: "qa" });
  });

  it("trims the new name and ignores a whitespace-only rename", () => {
    expect(
      buildNamespaceUpdate({ name: "staging" }, { name: "  qa  ", description: "" }),
    ).toEqual({ name: "qa" });
    expect(
      buildNamespaceUpdate({ name: "staging" }, { name: "   ", description: "" }),
    ).toBeNull();
  });

  it("emits only the description when it changes", () => {
    expect(
      buildNamespaceUpdate(
        { name: "staging", description: "old" },
        { name: "staging", description: "new" },
      ),
    ).toEqual({ description: "new" });
  });

  it("clears the description with null (never an empty string)", () => {
    expect(
      buildNamespaceUpdate(
        { name: "staging", description: "old" },
        { name: "staging", description: "" },
      ),
    ).toEqual({ description: null });
    expect(
      buildNamespaceUpdate(
        { name: "staging", description: "old" },
        { name: "staging", description: "   " },
      ),
    ).toEqual({ description: null });
  });

  it("emits both fields when both change", () => {
    expect(
      buildNamespaceUpdate(
        { name: "staging", description: "old" },
        { name: "qa", description: "new" },
      ),
    ).toEqual({ name: "qa", description: "new" });
  });

  it("never emits name: null (rejected by the gateway with 400)", () => {
    const payload = buildNamespaceUpdate(
      { name: "staging" },
      { name: "", description: "described" },
    );
    expect(payload).toEqual({ description: "described" });
    expect(payload && "name" in payload).toBe(false);
  });
});

/* ================================================================== */
/*  HTTP wiring (mocked fetch)                                        */
/* ================================================================== */

interface CapturedRequest {
  url: string;
  method: string;
  body: unknown;
}

describe("namespace API requests", () => {
  const captured: CapturedRequest[] = [];
  const scope = { namespace: "ferrum" };
  let nextResponse: () => Response;

  // Node's Request rejects relative URLs; in the browser they resolve
  // against the page origin. Emulate that so the ky client's origin-relative
  // `/api/proxy` prefix works under vitest.
  class BasedRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      if (typeof input === "string" && input.startsWith("/")) {
        input = new URL(input, "http://localhost").toString();
      }
      super(input, init);
    }
  }

  beforeEach(() => {
    captured.length = 0;
    nextResponse = () => new Response(JSON.stringify({}), { status: 200 });
    vi.stubGlobal("Request", BasedRequest);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request | string | URL) => {
        const request =
          input instanceof Request ? input : new Request(String(input));
        const text = await request.clone().text();
        captured.push({
          url: request.url,
          method: request.method,
          body: text ? JSON.parse(text) : undefined,
        });
        return nextResponse();
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("list() unwraps the paginated envelope of name strings", async () => {
    nextResponse = () =>
      new Response(
        JSON.stringify({
          data: ["ferrum", "production", "staging"],
          pagination: { offset: 0, limit: 1000, total: 3 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    await expect(list(scope)).resolves.toEqual(["ferrum", "production", "staging"]);
    expect(captured[0].method).toBe("GET");
    expect(captured[0].url).toContain(
      "/api/proxy/namespaces?offset=0&limit=1000",
    );
  });

  it("list() follows every paginated namespace page", async () => {
    let call = 0;
    nextResponse = () => {
      call += 1;
      return new Response(
        JSON.stringify(
          call === 1
            ? {
                data: ["ferrum", "production"],
                pagination: { offset: 0, limit: 1000, total: 3 },
              }
            : {
                data: ["staging"],
                pagination: { offset: 2, limit: 1000, total: 3 },
              },
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    await expect(list(scope)).resolves.toEqual(["ferrum", "production", "staging"]);
    expect(captured).toHaveLength(2);
    expect(captured[1].url).toContain("offset=2&limit=1000");
  });

  it("list() rejects a namespace repeated across pages under an unchanged total", async () => {
    let call = 0;
    nextResponse = () => {
      call += 1;
      return new Response(
        JSON.stringify(
          call === 1
            ? { data: ["ferrum", "production"], pagination: { offset: 0, limit: 1000, total: 3 } }
            : { data: ["production"], pagination: { offset: 2, limit: 1000, total: 3 } },
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    await expect(list(scope)).rejects.toThrow("repeated resource");
  });

  it.each([
    [251, 1],
    [600, 1],
    [1_000, 1],
    [1_001, 2],
  ])("list() reads %i names in %i request(s)", async (total, requests) => {
    const names = Array.from({ length: total }, (_, i) => `ns-${String(i).padStart(4, "0")}`);
    nextResponse = () => {
      const query = new URL(captured.at(-1)!.url).searchParams;
      const offset = Number(query.get("offset"));
      const limit = Number(query.get("limit"));
      return Response.json({
        data: names.slice(offset, offset + limit),
        pagination: { offset, limit, total },
      });
    };

    await expect(list(scope)).resolves.toEqual(names);
    expect(captured).toHaveLength(requests);
  });

  it("list() rejects a total that changes between pages", async () => {
    nextResponse = () =>
      Response.json(
        captured.length === 1
          ? { data: ["ferrum"], pagination: { offset: 0, limit: 1000, total: 2 } }
          : { data: ["production"], pagination: { offset: 1, limit: 1000, total: 3 } },
      );

    await expect(list(scope)).rejects.toThrow("changed pagination total");
  });

  it("list() requests no further page once its signal aborts", async () => {
    const controller = new AbortController();
    nextResponse = () => {
      controller.abort();
      return Response.json({
        data: ["ferrum"],
        pagination: { offset: 0, limit: 1000, total: 2 },
      });
    };

    await expect(list(scope, controller.signal)).rejects.toThrow();
    expect(captured).toHaveLength(1);
  });

  it("list() refuses a bare array response as malformed", async () => {
    nextResponse = () =>
      new Response(JSON.stringify(["ferrum"]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    await expect(list(scope)).rejects.toThrow(
      "Gateway returned inconsistent pagination metadata",
    );
  });

  it("get() targets /namespaces/{name}", async () => {
    nextResponse = () =>
      new Response(
        JSON.stringify({
          name: "staging",
          created_at: "2026-08-24T00:00:00Z",
          updated_at: "2026-08-24T00:00:00Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const namespace = await get(scope, "staging");
    expect(namespace.name).toBe("staging");
    expect(captured[0].method).toBe("GET");
    expect(captured[0].url).toMatch(API_PROXY_NAMESPACES_STAGING_PATTERN);
  });

  it("create() POSTs the CreateNamespaceRequest body", async () => {
    nextResponse = () =>
      new Response(
        JSON.stringify({
          name: "qa",
          description: "QA tenant",
          created_at: "2026-08-24T00:00:00Z",
          updated_at: "2026-08-24T00:00:00Z",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );

    await create(scope, { name: "qa", description: "QA tenant" });
    expect(captured[0].method).toBe("POST");
    expect(captured[0].url).toMatch(API_PROXY_NAMESPACES_PATTERN);
    expect(captured[0].body).toEqual({ name: "qa", description: "QA tenant" });
  });

  it("update() PUTs the partial UpdateNamespaceRequest body", async () => {
    nextResponse = () =>
      new Response(
        JSON.stringify({
          name: "quality",
          created_at: "2026-08-24T00:00:00Z",
          updated_at: "2026-08-24T00:00:00Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    await update(scope, "qa", { name: "quality" });
    expect(captured[0].method).toBe("PUT");
    expect(captured[0].url).toMatch(API_PROXY_NAMESPACES_QA_PATTERN);
    expect(captured[0].body).toEqual({ name: "quality" });
  });

  it("remove() without confirm sends no query parameter", async () => {
    nextResponse = () => new Response(null, { status: 204 });

    await remove(scope, "qa");
    expect(captured[0].method).toBe("DELETE");
    expect(captured[0].url).toMatch(API_PROXY_NAMESPACES_QA_PATTERN);
    expect(captured[0].url).not.toContain("confirm");
  });

  it("remove() with confirm sends the exact namespace name for the cascade", async () => {
    nextResponse = () => new Response(null, { status: 204 });

    await remove(scope, "qa", { confirm: "qa" });
    expect(captured[0].url).toMatch(API_PROXY_NAMESPACES_QA_CONFIRM_PATTERN);
  });

  it("URL-encodes namespace names in paths", async () => {
    nextResponse = () => new Response(null, { status: 204 });

    // Not producible via the create form (validation rejects it), but the
    // API layer must never build a broken path from a hostile name.
    await remove(scope, "a/b");
    expect(captured[0].url).toMatch(API_PROXY_NAMESPACES_A_2FB_PATTERN);
  });

  it("a description-only update never sends a name key", async () => {
    nextResponse = () =>
      new Response(
        JSON.stringify({
          name: "qa",
          created_at: "2026-08-24T00:00:00Z",
          updated_at: "2026-08-24T00:00:00Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const payload = buildNamespaceUpdate(
      { name: "qa", description: "old" },
      { name: "qa", description: "" },
    );
    await update(scope, "qa", payload!);
    expect(captured[0].body).toEqual({ description: null });
  });

  it("propagates HTTP errors (409 conflict) to the caller", async () => {
    nextResponse = () =>
      new Response(JSON.stringify({ error: "namespace already exists" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      });

    await expect(create(scope, { name: "ferrum" })).rejects.toThrow();
  });
});

/* ================================================================== */
/*  isCascadableDeleteError                                           */
/* ================================================================== */

describe("isCascadableDeleteError", () => {
  const occupancy = JSON.stringify({
    error: 'namespace "qa" still has resources; pass confirm=true to cascade-delete',
  });
  const protectedNs = JSON.stringify({
    error:
      "cannot delete a namespace this gateway is configured to serve (FERRUM_NAMESPACE / FERRUM_CP_NAMESPACES)",
  });
  const lastRow = JSON.stringify({
    error: "cannot delete the last remaining namespace registry row",
  });

  it("treats an occupancy 409 as cascadable", () => {
    expect(isCascadableDeleteError(409, occupancy)).toBe(true);
  });

  it("does not offer a cascade for a protected namespace", () => {
    // A cascade cannot fix this — offering it walks the user into a 2nd 409.
    expect(isCascadableDeleteError(409, protectedNs)).toBe(false);
  });

  it("does not offer a cascade for the last remaining registry row", () => {
    expect(isCascadableDeleteError(409, lastRow)).toBe(false);
  });

  it("matches the protected reason regardless of case", () => {
    expect(
      isCascadableDeleteError(409, "blocked by ferrum_cp_namespaces"),
    ).toBe(false);
  });

  it("ignores non-409 statuses", () => {
    expect(isCascadableDeleteError(404, occupancy)).toBe(false);
    expect(isCascadableDeleteError(403, occupancy)).toBe(false);
    expect(isCascadableDeleteError(503, occupancy)).toBe(false);
  });
});

/* ================================================================== */
/*  getOccupancy                                                      */
/* ================================================================== */

describe("getOccupancy", () => {
  const captured: CapturedRequest[] = [];

  class BasedRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      if (typeof input === "string" && input.startsWith("/")) {
        input = new URL(input, "http://localhost").toString();
      }
      super(input, init);
    }
  }

  const stub = (responder: (url: string) => Response) => {
    vi.stubGlobal("Request", BasedRequest);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request | string | URL) => {
        const request =
          input instanceof Request ? input : new Request(String(input));
        captured.push({
          url: request.url,
          method: request.method,
          body: request.headers.get("X-Ferrum-Namespace"),
        });
        return responder(request.url);
      }),
    );
  };

  const paginated = (total: number) =>
    new Response(
      JSON.stringify({ data: [], pagination: { offset: 0, limit: 1, total } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  const apiSpecs = (total: number) => Response.json({
    items: [], total, offset: 0, limit: 1, next_offset: null,
  });
  const empty = (url: string) => url.includes("/api-specs") ? apiSpecs(0) : paginated(0);

  beforeEach(() => {
    captured.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sums totals and reports only non-empty kinds", async () => {
    stub((url) => {
      if (url.includes("/proxies")) return paginated(12);
      if (url.includes("/consumers")) return paginated(4);
      return empty(url);
    });

    const result = await getOccupancy("qa");

    expect(result.total).toBe(16);
    expect(result.partial).toBe(false);
    expect(result.entries).toEqual([
      { label: "proxies", count: 12 },
      { label: "consumers", count: 4 },
    ]);
  });

  it("pins every count to the target namespace, not the active one", async () => {
    stub(empty);

    await getOccupancy("other-tenant");

    expect(captured).toHaveLength(6);
    // `body` carries the X-Ferrum-Namespace header for this suite.
    expect(captured.map((r) => r.body)).toEqual(
      Array(6).fill("other-tenant"),
    );
  });

  it("requests only one row per kind — totals come from pagination", async () => {
    stub((url) => url.includes("/api-specs") ? apiSpecs(9999) : paginated(9999));

    await getOccupancy("qa");

    expect(captured.every((r) => r.url.includes("limit=1"))).toBe(true);
  });

  it("marks the result partial when a kind cannot be counted", async () => {
    stub((url) =>
      url.includes("/api-specs")
        ? new Response(JSON.stringify({ error: "not found" }), { status: 404 })
        : paginated(2),
    );

    const result = await getOccupancy("qa");

    // api-specs legitimately 404s on gateways without the feature; it must
    // count as uncountable rather than as zero, so the UI can say so.
    expect(result.partial).toBe(true);
    expect(result.total).toBe(10);
  });

  it("counts the API-spec envelope and gateway trust bundles", async () => {
    stub((url) => {
      if (url.includes("/api-specs")) return apiSpecs(3);
      if (url.includes("/gateway-trust-bundles")) return paginated(1);
      return empty(url);
    });
    expect(await getOccupancy("qa")).toEqual({
      entries: [{ label: "API specs", count: 3 }, { label: "gateway trust bundles", count: 1 }],
      total: 4, partial: false,
    });
  });

  it.each([404, 503])("marks unavailable trust bundles partial (%s)", async (status) => {
    stub((url) => url.includes("/gateway-trust-bundles")
      ? new Response("unavailable", { status }) : empty(url));
    expect(await getOccupancy("qa")).toEqual({ entries: [], total: 0, partial: true });
  });

  it.each([null, {}, { total: "2" }, { total: -1 }, { total: 1.5 }, { total: 1e20 }])(
    "marks malformed totals partial: %j", async (body) => {
      stub((url) => url.includes("/api-specs") ? Response.json(body) : empty(url));
      expect(await getOccupancy("qa")).toEqual({ entries: [], total: 0, partial: true });
      stub((url) => url.includes("/gateway-trust-bundles")
        ? Response.json({ pagination: body }) : empty(url));
      expect(await getOccupancy("qa")).toEqual({ entries: [], total: 0, partial: true });
    },
  );

  it("reports valid zero totals as complete", async () => {
    stub(empty);
    expect(await getOccupancy("qa")).toEqual({ entries: [], total: 0, partial: false });
  });

  it("does not treat an uncountable kind as empty", async () => {
    stub(() =>
      new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }),
    );

    const result = await getOccupancy("qa");

    expect(result.partial).toBe(true);
    expect(result.entries).toEqual([]);
    expect(result.total).toBe(0);
  });
});
