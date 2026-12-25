import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  extractApiErrorData,
  extractApiErrorDetail,
  FLEET_GLOBAL,
  getApiErrorDetail,
  getApiErrorMessage,
  issueRequestTicket,
  latestRequestTicket,
  NAMESPACE_HEADER,
  REQUEST_TICKET,
  scoped,
  setCsrfToken,
  setOnUnauthorized,
  UnboundNamespaceError,
} from "./client";

const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
const NON_EMPTY_NAMESPACE_PATTERN = /non-empty namespace/;

describe("extractApiErrorDetail", () => {
  it("returns empty string for empty body", () => {
    expect(extractApiErrorDetail("")).toBe("");
  });

  it("returns empty string for whitespace-only body", () => {
    expect(extractApiErrorDetail("   \n\t ")).toBe("");
  });

  it("extracts `error` field from JSON body", () => {
    expect(
      extractApiErrorDetail(JSON.stringify({ error: "proxy not found" })),
    ).toBe("proxy not found");
  });

  it("extracts `message` field from JSON body", () => {
    expect(
      extractApiErrorDetail(JSON.stringify({ message: "invalid payload" })),
    ).toBe("invalid payload");
  });

  it("extracts `detail` field from JSON body", () => {
    expect(
      extractApiErrorDetail(JSON.stringify({ detail: "rate limit exceeded" })),
    ).toBe("rate limit exceeded");
  });

  it("prefers `error` over `message` and `detail`", () => {
    expect(
      extractApiErrorDetail(
        JSON.stringify({ error: "e", message: "m", detail: "d" }),
      ),
    ).toBe("e");
  });

  it("prefers `message` over `detail` when `error` is absent", () => {
    expect(
      extractApiErrorDetail(JSON.stringify({ message: "m", detail: "d" })),
    ).toBe("m");
  });

  it("falls back to raw body when JSON has no recognized field", () => {
    const body = JSON.stringify({ status: "fail" });
    expect(extractApiErrorDetail(body)).toBe(body);
  });

  it("falls back to raw body when JSON value of recognized field is not a string", () => {
    const body = JSON.stringify({ error: { code: 42 } });
    expect(extractApiErrorDetail(body)).toBe(body);
  });

  it("returns plain-text bodies unchanged", () => {
    expect(extractApiErrorDetail("Internal Server Error")).toBe(
      "Internal Server Error",
    );
  });

  it("returns body unchanged for malformed JSON", () => {
    expect(extractApiErrorDetail("{not valid json")).toBe("{not valid json");
  });

  it("returns body unchanged when JSON parses to null", () => {
    expect(extractApiErrorDetail("null")).toBe("null");
  });
});

describe("getApiErrorMessage", () => {
  it("returns fallback when input is not an Error", async () => {
    expect(await getApiErrorMessage("oops", "fallback")).toBe("fallback");
    expect(await getApiErrorMessage(undefined, "fallback")).toBe("fallback");
    expect(await getApiErrorMessage(null, "fallback")).toBe("fallback");
    expect(await getApiErrorMessage({ message: "x" }, "fallback")).toBe(
      "fallback",
    );
  });

  it("returns the Error message when there is no `response`", async () => {
    const err = new Error("network down");
    expect(await getApiErrorMessage(err, "fallback")).toBe("network down");
  });

  it("appends server detail when `response` has a JSON error body", async () => {
    const response = new Response(
      JSON.stringify({ error: "duplicate name" }),
      { status: 409 },
    );
    const err = Object.assign(new Error("HTTP 409"), { response });

    expect(await getApiErrorMessage(err, "fallback")).toBe(
      "HTTP 409: duplicate name",
    );
  });

  it("appends server detail when `response` has a plain-text body", async () => {
    const response = new Response("upstream unreachable", { status: 502 });
    const err = Object.assign(new Error("Bad Gateway"), { response });

    expect(await getApiErrorMessage(err, "fallback")).toBe(
      "Bad Gateway: upstream unreachable",
    );
  });

  it("returns just the Error message when `response` body is empty", async () => {
    const response = new Response("", { status: 500 });
    const err = Object.assign(new Error("Server Error"), { response });

    expect(await getApiErrorMessage(err, "fallback")).toBe("Server Error");
  });

  it("does not consume the original response body (uses clone)", async () => {
    const response = new Response(JSON.stringify({ message: "boom" }), {
      status: 400,
    });
    const err = Object.assign(new Error("Bad Request"), { response });

    await getApiErrorMessage(err, "fallback");

    // The caller should still be able to read the body afterwards.
    expect(response.bodyUsed).toBe(false);
    await expect(response.json()).resolves.toEqual({ message: "boom" });
  });
});

/* ================================================================== */
/*  ky v2 error shape                                                  */
/* ================================================================== */

/**
 * ky v2 pre-parses a failing response body into `error.data` and consumes
 * the response doing it, so `error.response.clone()` throws from then on.
 * These cover the real error shape — the hand-built errors above carry a
 * fresh, unconsumed response and so never exercised it.
 */
function consumedResponse(body: string, status: number): Response {
  const response = new Response(body, {
    status,
    headers: { "content-type": "application/json" },
  });
  // Mirror ky: the body has already been read to populate `data`.
  void response.text();
  return response;
}

describe("batch and restore validation details", () => {
  const data = {
    error: "Backup validation failed",
    validation_errors: ["proxy 'dns' is udp", "consumer 'a' is invalid"],
  };
  const detail = "Backup validation failed\nproxy 'dns' is udp\nconsumer 'a' is invalid";

  it("lists every validation error in both raw JSON and pre-parsed ky data", () => {
    expect(extractApiErrorDetail(JSON.stringify(data))).toBe(detail);
    expect(extractApiErrorData(data)).toBe(detail);
  });

  it("cuts a long list and says how many errors it left out", () => {
    const validation_errors = Array.from({ length: 12 }, (_, index) => `error ${index + 1}`);
    const lines = extractApiErrorData({ error: "refused", validation_errors }).split("\n");
    expect(lines).toHaveLength(12);
    expect(lines[10]).toBe("error 10");
    expect(lines[11]).toBe("and 2 more");
  });

  it("ignores malformed entries", () => {
    expect(extractApiErrorData({ error: "refused", validation_errors: [null, "", {}, 1] })).toBe("refused");
    expect(extractApiErrorData({ error: "refused", validation_errors: "text" })).toBe("refused");
  });
});

describe("API spec validation details", () => {
  const data = {
    error: "validation failed",
    failures: [
      { resource_type: "proxy", errors: ["listen_path required"] },
      { resource_type: "upstream", id: "upstream-1", errors: ["target required", "invalid port"] },
    ],
  };
  const detail = "validation failed\nproxy: listen_path required\nupstream (upstream-1): target required\nupstream (upstream-1): invalid port";

  it("preserves failures in both raw JSON and pre-parsed ky data", () => {
    expect(extractApiErrorDetail(JSON.stringify(data))).toBe(detail);
    expect(extractApiErrorData(data)).toBe(detail);
  });

  it("carries the resource details into the import/replace toast message", async () => {
    const error = Object.assign(new Error("HTTP 422"), {
      response: consumedResponse(JSON.stringify(data), 422),
      data,
    });
    await expect(getApiErrorMessage(error, "Spec import failed")).resolves.toBe(`HTTP 422: ${detail}`);
  });

  it("ignores malformed failure entries and preserves ordinary errors", () => {
    expect(extractApiErrorData({
      error: "validation failed",
      failures: [null, "bad", {}, { resource_type: "proxy", errors: [null, {}, ""] }],
    })).toBe("validation failed");
    expect(extractApiErrorData({ error: "not found" })).toBe("not found");
    expect(extractApiErrorData({ error: "not found", failures: [] })).toBe("not found");
  });
});

/**
 * `ApiSpecParseError` — the sibling schema of `ApiSpecValidationError`. Its
 * `error` is by contract always the literal "Spec parse failed"; `code` (a
 * 16-value discriminator) and `details` carry every bit of diagnostic content.
 * Bodies below are shaped as the gateway emits them.
 */
describe("API spec parse rejection details", () => {
  const structural = {
    error: "Spec parse failed",
    code: "MalformedExtension",
    details:
      "x-ferrum-proxy: unknown field `backend_protocol`, expected one of `backend_scheme`, " +
      "`hosts`, `listen_path` at line 6 column 3",
  };
  const semantic = {
    error: "Spec parse failed",
    code: "PluginContainsCredentials",
    details: "plugin `rate-limit-1`: config contains forbidden key `consumer_id`",
  };

  it("surfaces the code and details of a 400 structural rejection", () => {
    const detail = `MalformedExtension: ${structural.details}`;
    expect(extractApiErrorDetail(JSON.stringify(structural))).toBe(detail);
    expect(extractApiErrorData(structural)).toBe(detail);
  });

  it("surfaces the code and details of a 422 semantic rejection", () => {
    const detail = `PluginContainsCredentials: ${semantic.details}`;
    expect(extractApiErrorDetail(JSON.stringify(semantic))).toBe(detail);
    expect(extractApiErrorData(semantic)).toBe(detail);
  });

  it("carries the parse detail into the import/replace toast message", async () => {
    const error = Object.assign(new Error("Request failed with status code 400"), {
      response: consumedResponse(JSON.stringify(structural), 400),
      data: structural,
    });
    await expect(getApiErrorMessage(error, "Spec import failed")).resolves.toBe(
      `Request failed with status code 400: MalformedExtension: ${structural.details}`,
    );
  });

  it("drops the content-free summary only when a code supersedes it", () => {
    expect(extractApiErrorData({ error: "Spec parse failed" })).toBe("Spec parse failed");
    expect(extractApiErrorData({ error: "Spec parse failed", code: "InvalidYaml" })).toBe(
      "InvalidYaml",
    );
    // An informative summary is kept alongside its code.
    expect(extractApiErrorData({ error: "still has resources", code: "Occupied" })).toBe(
      "still has resources\nOccupied",
    );
  });

  it("reports details even when the body omits a summary or a code", () => {
    expect(extractApiErrorData({ code: "UnknownVersion", details: "no openapi root key" })).toBe(
      "UnknownVersion: no openapi root key",
    );
    expect(extractApiErrorData({ details: "no openapi root key" })).toBe("no openapi root key");
  });

  it("bounds a runaway details string", () => {
    const detail = extractApiErrorData({
      error: "Spec parse failed",
      code: "SchemaTooLarge",
      details: "x".repeat(5000),
    });
    expect(detail.startsWith("SchemaTooLarge: xxx")).toBe(true);
    expect(detail.endsWith("\u2026")).toBe(true);
    expect(detail.length).toBeLessThan(700);
  });

  it("strips control characters a rejected document could smuggle in", () => {
    expect(
      extractApiErrorData({
        error: "Spec parse failed",
        code: "InvalidTagName",
        details: "tag \u001b[31m<img src=x onerror=alert(1)>\u0000 rejected",
      }),
    ).toBe("InvalidTagName: tag  [31m<img src=x onerror=alert(1)>  rejected");
  });

  it("ignores non-string code and details", () => {
    expect(extractApiErrorData({ error: "Spec parse failed", code: 400, details: null })).toBe(
      "Spec parse failed",
    );
  });
});

describe("extractApiErrorData", () => {
  it("reads `error` from a parsed JSON object", () => {
    expect(extractApiErrorData({ error: "namespace not empty" })).toBe(
      "namespace not empty",
    );
  });

  it("falls back through message and detail", () => {
    expect(extractApiErrorData({ message: "m" })).toBe("m");
    expect(extractApiErrorData({ detail: "d" })).toBe("d");
  });

  it("handles a plain-text body", () => {
    expect(extractApiErrorData("upstream unreachable")).toBe(
      "upstream unreachable",
    );
  });

  it("returns empty string when there is no body", () => {
    expect(extractApiErrorData(undefined)).toBe("");
    expect(extractApiErrorData(null)).toBe("");
  });

  it("serializes an object with no recognized field", () => {
    expect(extractApiErrorData({ status: "fail" })).toBe('{"status":"fail"}');
  });
});

describe("getApiErrorDetail on a ky-shaped error", () => {
  it("reads the detail from `data` when the response is consumed", async () => {
    const error = Object.assign(new Error("HTTP 409"), {
      response: consumedResponse('{"error":"still has resources"}', 409),
      data: { error: "still has resources" },
    });

    await expect(getApiErrorDetail(error)).resolves.toBe("still has resources");
  });

  it("does not throw when the response body is already consumed", async () => {
    // Regression: cloning a consumed Response throws synchronously, which
    // escaped the old `.catch()` and killed the caller's error handling.
    const error = Object.assign(new Error("HTTP 409"), {
      response: consumedResponse('{"error":"gone"}', 409),
    });

    await expect(getApiErrorDetail(error)).resolves.toBe("");
  });

  it("still appends the detail to the message", async () => {
    const error = Object.assign(new Error("HTTP 409"), {
      response: consumedResponse('{"error":"still has resources"}', 409),
      data: { error: "still has resources" },
    });

    await expect(getApiErrorMessage(error, "fallback")).resolves.toBe(
      "HTTP 409: still has resources",
    );
  });

  it("prefers `data` over an unconsumed response body", async () => {
    const error = Object.assign(new Error("HTTP 500"), {
      response: new Response(JSON.stringify({ error: "from body" }), {
        status: 500,
      }),
      data: { error: "from data" },
    });

    await expect(getApiErrorDetail(error)).resolves.toBe("from data");
  });
});

describe("session request hooks", () => {
  const captured: Request[] = [];
  let nextResponse: () => Response;

  class BasedRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      if (typeof input === "string" && !URL_SCHEME_PATTERN.test(input)) {
        input = new URL(input, "http://localhost").toString();
      }
      super(input, init);
    }
  }

  beforeEach(() => {
    captured.length = 0;
    setCsrfToken(null);
    setOnUnauthorized(undefined);
    nextResponse = () => new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    vi.stubGlobal("Request", BasedRequest);
    vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
      captured.push(request.clone());
      return nextResponse();
    }));
  });

  afterEach(() => {
    setCsrfToken(null);
    setOnUnauthorized(undefined);
    vi.unstubAllGlobals();
  });

  it("uses cookies and an in-memory CSRF value without a bearer credential", async () => {
    setCsrfToken("csrf-fixture");
    await api.post("api/settings", { json: { readTimeout: 1000 } });
    expect(captured[0].credentials).toBe("same-origin");
    expect(captured[0].headers.get("x-csrf-token")).toBe("csrf-fixture");
    expect(captured[0].headers.has("authorization")).toBe(false);
  });

  it("sends the namespace the operation was scoped to", async () => {
    await api.get("api/auth/session");
    await api.get("api/proxy/proxies", scoped({ namespace: "tenant-a" }));
    expect(captured[0].headers.has("x-ferrum-namespace")).toBe(false);
    expect(captured[1].headers.get("x-ferrum-namespace")).toBe("tenant-a");
  });

  it("never reads the namespace from localStorage", async () => {
    // Regression for issue #202: the client used to look the namespace up
    // per request, so another tab's switch (which lands in shared storage)
    // silently retargeted this tab's next write.
    localStorage.setItem("ferrum:namespace", "tenant-b");
    try {
      await api.post("api/proxy/consumers", scoped({ namespace: "tenant-a" }, {
        json: { username: "alice" },
      }));
    } finally {
      localStorage.removeItem("ferrum:namespace");
    }
    expect(captured[0].headers.get("x-ferrum-namespace")).toBe("tenant-a");
  });

  it("fails closed on a gateway request with no namespace binding", async () => {
    localStorage.setItem("ferrum:namespace", "tenant-a");
    try {
      await expect(api.get("api/proxy/proxies")).rejects.toBeInstanceOf(
        UnboundNamespaceError,
      );
    } finally {
      localStorage.removeItem("ferrum:namespace");
    }
    // Nothing reached the wire: inventing a namespace is the bug, not a
    // fallback.
    expect(captured).toHaveLength(0);
  });

  it("still lets BFF (non-gateway) requests through unscoped", async () => {
    await api.get("api/settings");
    expect(captured).toHaveLength(1);
    expect(captured[0].headers.has("x-ferrum-namespace")).toBe(false);
  });

  it("root-anchors BFF paths so a nested route does not change the request target", async () => {
    // A deep link or refresh on /proxies/<id> used to resolve `api/auth/session`
    // against the document URL and request /proxies/api/auth/session.
    window.history.pushState({}, "", "/proxies/proxy-orders-api");
    try {
      await api.get("api/auth/session");
      await api.get("api/proxy/proxies", scoped({ namespace: "ferrum" }));
      expect(new URL(captured[0].url).pathname).toBe("/api/auth/session");
      expect(new URL(captured[1].url).pathname).toBe("/api/proxy/proxies");
    } finally {
      window.history.pushState({}, "", "/");
    }
  });

  it("does not imply tenant scoping for documented fleet-global requests", async () => {
    await api.get("api/proxy/admin/tls/inventory", {
      context: { [FLEET_GLOBAL]: true },
    });
    expect(captured[0].headers.has("x-ferrum-namespace")).toBe(false);
  });

  it("clears auth only for a BFF-layer 401, not a gateway JWT failure", async () => {
    const unauthorized = vi.fn();
    setOnUnauthorized(unauthorized);
    nextResponse = () => new Response("{}", {
      status: 401,
      headers: { "content-type": "application/json", "x-ferrum-auth-layer": "gateway" },
    });
    await api.get(
      "api/proxy/proxies",
      scoped({ namespace: "ferrum" }, { throwHttpErrors: false }),
    );
    expect(unauthorized).not.toHaveBeenCalled();

    nextResponse = () => new Response("{}", {
      status: 401,
      headers: { "content-type": "application/json", "x-ferrum-auth-layer": "bff" },
    });
    await api.get("api/settings", { throwHttpErrors: false });
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  it("reports a BFF 401 with the ticket of the request it answered (#435)", async () => {
    const unauthorized = vi.fn();
    setOnUnauthorized(unauthorized);
    nextResponse = () => new Response("{}", {
      status: 401,
      headers: { "content-type": "application/json", "x-ferrum-auth-layer": "bff" },
    });
    const before = latestRequestTicket();
    await api.get("api/settings", { throwHttpErrors: false });
    const [ticket] = unauthorized.mock.calls[0] as [number];
    expect(ticket).toBeGreaterThan(before);
    expect(issueRequestTicket()).toBeGreaterThan(ticket);

    // A session read orders itself before it is sent and keeps that ticket.
    const read = issueRequestTicket();
    issueRequestTicket();
    await api.get("api/auth/session", {
      throwHttpErrors: false,
      context: { [REQUEST_TICKET]: read },
    });
    expect(unauthorized).toHaveBeenLastCalledWith(read);
  });

  it("lets an unmounted handler unregister without removing its replacement", async () => {
    const retired = vi.fn();
    const replacement = vi.fn();
    const unregisterRetired = setOnUnauthorized(retired);
    setOnUnauthorized(replacement);
    unregisterRetired();
    nextResponse = () => new Response("{}", {
      status: 401,
      headers: { "content-type": "application/json", "x-ferrum-auth-layer": "bff" },
    });
    await api.get("api/settings", { throwHttpErrors: false });
    expect(retired).not.toHaveBeenCalled();
    expect(replacement).toHaveBeenCalledTimes(1);
  });

  describe("CSRF value shared with other tabs (#436)", () => {
    const COOKIE = "ferrum-foundry-csrf";

    function setSharedCookie(value: string | null): void {
      document.cookie = value === null
        ? `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
        : `${COOKIE}=${value}; path=/`;
    }

    afterEach(() => setSharedCookie(null));

    it("sends the cookie's current value after another tab renewed it", async () => {
      // This tab accepted T1; a refresh in another tab of the same browser
      // then replaced the shared cookie with T2.
      setSharedCookie("token-t1");
      setCsrfToken("token-t1", COOKIE);
      setSharedCookie("token-t2");
      await api.post("api/settings", { json: { readTimeout: 1000 } });
      await api.post("api/auth/logout");
      expect(captured.map((request) => request.headers.get("x-csrf-token")))
        .toEqual(["token-t2", "token-t2"]);
    });

    it("never pairs the page with a different cookie after concurrent session responses", async () => {
      setSharedCookie("token-b");
      // The older of two responses is accepted last.
      setCsrfToken("token-b", COOKIE);
      setCsrfToken("token-a", COOKIE);
      await api.post("api/settings", { json: {} });
      expect(captured[0].headers.get("x-csrf-token")).toBe("token-b");
    });

    it("falls back to the accepted token when the cookie cannot be read", async () => {
      setCsrfToken("token-t1", COOKIE);
      await api.post("api/settings", { json: {} });
      expect(captured[0].headers.get("x-csrf-token")).toBe("token-t1");
    });

    it("sends no CSRF value while signed out, even if a cookie remains", async () => {
      setSharedCookie("token-t2");
      setCsrfToken(null, COOKIE);
      await api.post("api/settings", { json: {} });
      expect(captured[0].headers.has("x-csrf-token")).toBe(false);
    });

    it("keeps safe methods free of the CSRF header", async () => {
      setSharedCookie("token-t2");
      setCsrfToken("token-t1", COOKIE);
      await api.get("api/settings");
      expect(captured[0].headers.has("x-csrf-token")).toBe(false);
    });
  });
});

describe("scoped", () => {
  it("stamps the namespace header and keeps the other options", () => {
    const options = scoped(
      { namespace: "tenant-a" },
      { searchParams: { limit: "1" }, headers: { accept: "application/yaml" } },
    );
    expect(options.searchParams).toEqual({ limit: "1" });
    expect(options.headers).toEqual({
      accept: "application/yaml",
      [NAMESPACE_HEADER]: "tenant-a",
    });
  });

  it("does not let a caller-supplied header override the scope", () => {
    const options = scoped(
      { namespace: "tenant-a" },
      { headers: { [NAMESPACE_HEADER]: "tenant-b" } },
    );
    expect(options.headers).toEqual({ [NAMESPACE_HEADER]: "tenant-a" });
  });

  it("rejects an empty scope before any request is built", () => {
    expect(() => scoped({ namespace: "" })).toThrow(NON_EMPTY_NAMESPACE_PATTERN);
  });
});
