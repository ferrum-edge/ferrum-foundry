import { describe, expect, it } from "vitest";
import { backendPathError, targetPathsError } from "./backendPath";

describe("backendPathError", () => {
  it.each(["", "/", "/v2", "/v2/", "v2", "/a%20b", "/a%3Fb", "/caf\u00e9;v=1"])(
    "accepts %j",
    (value) => expect(backendPathError(value)).toBeUndefined(),
  );

  it.each([
    "/v2?tenant=a",
    "/v2#part",
    "/v 2",
    " /v2",
    "/v2\t",
    "/v2\n",
    // Edge's char::is_whitespace covers the Unicode White_Space property.
    "/v2\u0085",
    "/v2\u00a0",
    "/v2\u3000",
  ])("refuses %j", (value) =>
    expect(backendPathError(value)).toBe("Use a path prefix without ?, # or spaces"));
});

describe("targetPathsError", () => {
  const target = (host: string, path?: string | null) => ({ host, port: 80, weight: 1, path });

  it("accepts a list whose paths are all prefixes, empty or absent", () => {
    expect(targetPathsError([])).toBeUndefined();
    expect(targetPathsError([target("a"), target("b", null), target("c", ""), target("d", "/v1")]))
      .toBeUndefined();
  });

  it("names every target at fault", () => {
    expect(targetPathsError([target("a", "/v1?x=1"), target("b", "/v2"), target("c", "/v 3")]))
      .toContain("a:80, c:80");
  });
});
