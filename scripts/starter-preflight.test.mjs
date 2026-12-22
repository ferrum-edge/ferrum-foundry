import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { mayCarrySecret as e2eMayCarrySecret } from "../e2e/support/may-carry-secret.mjs";
import { isLoopbackAdminOrigin, mayCarrySecret } from "../shared/admin-origin.js";
import {
  FAIL,
  PASS,
  UNKNOWN,
  WARN,
  checkAdminCredentials,
  checkAdminUrl,
  checkGatewayReachable,
  checkIdentityProviderLogout,
  checkSecrets,
  checkTlsTrust,
  checkTrustBoundary,
  composeEnvValue,
  createGatewayFetch,
  oauth2ProxyLogoutUrl,
  parseEnvFile,
  runPreflight,
  verdictForForgedProbe,
} from "./starter-preflight.mjs";

const PLACEHOLDER_PATTERN = /placeholder/;
const DEVELOPMENT_EXAMPLE_PATTERN = /published development example/;
const SIXTEEN_CHARACTERS = /^16 characters;/;
const THIRTY_ONE_BYTES = /^31 bytes;/;
const DISPOSABLE_LOCAL_STACK_PATTERN = /disposable local stack/;
const HTTPS_PATTERN = /https/;
const FERRUM_ALLOW_INSECURE_ADMIN_HTTP_PATTERN = /FERRUM_ALLOW_INSECURE_ADMIN_HTTP=true/;
const EACCES_PATTERN = /EACCES/;
const HAS_NOT_VERIFIED_PATTERN = /has not verified/;
const CANNOT_TELL_FROM_HERE_PATTERN = /cannot tell from here/;
const ECONNREFUSED_PATTERN = /ECONNREFUSED/;
const FERRUM_TLS_CA_PATH_PATTERN = /FERRUM_TLS_CA_PATH/;
const DISABLE_PATTERN = /disable/i;
const FERRUM_ADMIN_JWT_SECRET_PATTERN = /FERRUM_ADMIN_JWT_SECRET/;
const NAMESPACE_GRANT_PATTERN = /namespace grant/;
const PROXIES_OFFSET_0_LIMIT_1_PATTERN = /\/proxies\?offset=0&limit=1$/;
const BEARER_EY_PATTERN = /^Bearer ey/;
const NEITHER_HTTPS_NOR_LOOPBACK_PATTERN = /neither https nor loopback/;
const LOOPBACK_PROXIES_URL_PATTERN = /^http:\/\/127\.0\.0\.1:9000\/proxies/;
const PROXY_SET_HEADER_PATTERN = /proxy_set_header/;
const AUTH_REQUEST_PATTERN = /auth_request/;
const FERRUM_ALLOW_INSECURE_ADMIN_HTTP_DEFAULT_PATTERN =
  /FERRUM_ALLOW_INSECURE_ADMIN_HTTP: \$\{FERRUM_ALLOW_INSECURE_ADMIN_HTTP:-false\}/;
const FERRUM_ADMIN_URL_DEMO_GATEWAY_PATTERN = /^FERRUM_ADMIN_URL=http:\/\/demo-gateway:9000$/m;
const FERRUM_ALLOW_INSECURE_ADMIN_HTTP_TRUE_PATTERN = /^FERRUM_ALLOW_INSECURE_ADMIN_HTTP=true$/m;
const INCLUDE_ETC_NGINX_IDENTITY_POLICY_PATTERN = /include \/etc\/nginx\/identity\/policy\.conf;/;
const INCLUDE_ETC_NGINX_IDENTITY_INJECT_PATTERN = /include \/etc\/nginx\/identity\/inject\.conf;/;
const MAP_AUTH_GROUPS_PATTERN = /map \$auth_groups/;
const X_FERRUM_AUTH_SECRET_PATTERN = /X-Ferrum-Auth-Secret/;
const MAP_AUTH_GROUPS_FERRUM_ROLE_DEFAULT_PATTERN =
  /map \$auth_groups \$ferrum_role \{\s*\n\s*default\s+"";/;
const MAP_AUTH_GROUPS_FERRUM_NAMESPACES_PATTERN =
  /map \$auth_groups \$ferrum_namespaces \{\s*\n\s*default\s+"";/;
const E2E_NAMESPACE_GRANTS_PATTERN = /ferrum-foundry-demo,ferrum-foundry-demo-b/;
const EXPOSE_PATTERN = /expose:/;
const PRODUCTION_PROFILE_PATTERN = /^ {4}profiles: \[production\]$/m;
const DEMO_PROFILE_PATTERN = /^ {4}profiles: \[demo\]$/m;
const SECURE_COOKIES_ON_PATTERN = /^ {6}FERRUM_SECURE_COOKIES: "true"$/m;
const SECURE_COOKIES_OFF_PATTERN = /^ {6}FERRUM_SECURE_COOKIES: "false"$/m;
const SECURE_COOKIES_ANY_PATTERN = /FERRUM_SECURE_COOKIES/g;
const FOUNDRY_ALIAS_PATTERN = /\baliases:\s*\[.*\bfoundry\b/;
const PROD_PROXY_PASS_PATTERN = /^\s*proxy_pass http:\/\/foundry:8080;$/m;
const DEMO_PROXY_PASS_PATTERN = /^\s*proxy_pass http:\/\/foundry-demo:8080;$/m;
const DEMO_PROXY_DEPENDS_PATTERN = /^ {4}depends_on:\n {6}- foundry-demo$/m;
const INDENTED_PORTS_PATTERN = /^\s{4}ports:/m;
const FOUNDRY_IMAGE_PATTERN = /^FOUNDRY_IMAGE=/m;
const FOUNDRY_IMAGE_DEFAULT_PATTERN = /FOUNDRY_IMAGE=\$\{FOUNDRY_IMAGE:-\}/;
const PUBLISHED_RELEASE_DIGEST_PATTERN = /published release digest/;
const STOP_GRACE_PERIOD_PATTERN = /stop_grace_period:\s*(\d+)s/;
const FERRUM_SHUTDOWN_TIMEOUT_PATTERN = /FERRUM_SHUTDOWN_TIMEOUT:\s*"?(\d+)"?/;
const COMPOSE_IMAGE_PATTERN = /^\s+image:\s*(\S+)/gm;
const SHA256_DIGEST_PATTERN = /@sha256:[0-9a-f]{64}/;
// `registry/name:tag@sha256:<digest>`: the digest is what runs, and the tag is
// what Dependabot reads to propose the next release.
const TAG_AND_DIGEST_PATTERN = /^[a-z0-9./_-]+:[A-Za-z0-9_][A-Za-z0-9_.-]*@sha256:[0-9a-f]{64}$/;
// A `docker-compose` entry in .github/dependabot.yml and the directory it watches.
const DEPENDABOT_COMPOSE_DIRECTORY_PATTERN =
  /package-ecosystem:\s*"docker-compose"\s*\n\s*directory:\s*"([^"]+)"/g;
const COMPOSE_FILE_NAME_PATTERN = /^(?:docker-)?compose[\w.-]*\.ya?ml$/;
const REQUIRED_VARIABLE_PATTERN = /\$\{([A-Z0-9_]+):\?/g;
const OIDC_ISSUER_URL_PATTERN = /--oidc-issuer-url/;
const REDIRECT_URL_PATTERN = /--redirect-url/;
const EMAIL_DOMAIN_PATTERN = /--email-domain/;
const ENV_FILE_PATTERN = /env_file:/;
const HEALTHCHECK_PATTERN = /healthcheck:/;
const BACKEND_HEALTH_ADDRESS_PATTERN = /127\.0\.0\.1:8081/;
const COPY_FROM_BUILDER_CHOWN_65532_PATTERN =
  /^COPY --from=builder --chown=65532:65532 \/app\/shared \.\/shared\/$/m;
const ENTRYPOINT_PATTERN = /^ENTRYPOINT \["([^"]+)"\]$/m;
const DISTROLESS_BASE =
  /^FROM gcr\.io\/distroless\/nodejs\d+-debian\d+:nonroot@sha256:[0-9a-f]{64}$/;
const SLIM_BASE = /^FROM node:\d+-[a-z]+-slim@sha256:[0-9a-f]{64}$/;
const RUN_PATTERN = /^RUN /m;
const NONROOT_USER_PATTERN = /^USER 65532:65532$/m;
const COMMAND_E_PATTERN = /^ {4}command:\n {6}- "-e"\n/m;
const DOT_ENV_ENTRY_PATTERN = /-\s+\.env\s*$/m;
const PATH_OAUTH2_PROXY_ENV_PATTERN = /path: oauth2-proxy\.env/;
const IDP_LOGOUT_SETTING_PATTERN = /^# OAUTH2_PROXY_BACKEND_LOGOUT_URL=$/m;
const IDP_LOGOUT_PLACEHOLDER_PATTERN = /id_token_hint=\{id_token\}/;
const IDP_LOGOUT_SETTING_NAME_PATTERN = /OAUTH2_PROXY_BACKEND_LOGOUT_URL/;
const PROXY_SESSION_ONLY_PATTERN = /Sign out will end only the proxy session/;
const DEPLOYMENT_GUIDE_SECTION_PATTERN = /docs\/deployment\.md section 3/;
const PROFILE_USAGE_PATTERN = /--profile must be one of/;
const STARTER_SECRET_NAMES_PATTERN = /FERRUM_JWT_SECRET|FERRUM_TRUSTED_PROXY_SECRET/;
const FERRUM_AUTH_MAX_FAILURES_DEFAULT_PATTERN =
  /FERRUM_AUTH_MAX_FAILURES: \$\{FERRUM_AUTH_MAX_FAILURES:-10\}/;
const FERRUM_AUTH_LOCKOUT_SECONDS_DEFAULT_PATTERN =
  /FERRUM_AUTH_LOCKOUT_SECONDS: \$\{FERRUM_AUTH_LOCKOUT_SECONDS:-60\}/;
const CODE_CHALLENGE_FLAG_PATTERN = /code-challenge-method|CODE_CHALLENGE_METHOD/;
const REVERSE_PROXY_FLAG_PATTERN = /^ {6}- --reverse-proxy=true$/m;
const TRUSTED_PROXY_IP_FLAG_PATTERN = /^ {6}- --trusted-proxy-ip=(.*)$/gm;
const DEFAULT_NETWORK_SUBNET_PATTERN =
  /^networks:\n {2}default:\n {4}ipam:\n {6}config:\n {8}- subnet: (.*)$/m;
const STARTER_SUBNET_VARIABLE_PATTERN = /^\$\{FOUNDRY_STARTER_SUBNET:-([0-9./]+)\}$/;
const COMMENTED_STARTER_SUBNET_PATTERN = /^# FOUNDRY_STARTER_SUBNET=(\S+)$/m;
const IPV4_CIDR_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;

const STARTER = new URL("../deploy/starter/", import.meta.url);

function statFor(overrides = {}) {
  return {
    stat: async () => ({ isFile: () => true, size: 2048, ...overrides }),
  };
}

const workingEnv = {
  FERRUM_JWT_SECRET: "a".repeat(48),
  FERRUM_TRUSTED_PROXY_SECRET: "b".repeat(48),
  FERRUM_ADMIN_URL: "https://ferrum-admin.internal:9000",
  FERRUM_NAMESPACE: "production",
  FERRUM_JWT_AUDIENCE: "ferrum-admin",
};

/* ---------------- .env parsing ---------------- */

test("parses a compose-style env file without interpolating", () => {
  const parsed = parseEnvFile(
    [
      "# a comment",
      "",
      "FERRUM_JWT_SECRET=plain-value",
      'QUOTED="has spaces"',
      "SINGLE='single'",
      "EMPTY=",
      "LITERAL=$NOT_EXPANDED",
      "not a pair",
    ].join("\n"),
  );
  assert.deepEqual(parsed, {
    FERRUM_JWT_SECRET: "plain-value",
    QUOTED: "has spaces",
    SINGLE: "single",
    EMPTY: "",
    LITERAL: "$NOT_EXPANDED",
  });
});

/* ---------------- secrets ---------------- */

test("a missing, short, or placeholder secret fails", () => {
  const statuses = checkSecrets({
    FERRUM_JWT_SECRET: "too-short",
    FERRUM_TRUSTED_PROXY_SECRET: "",
  }).map((result) => result.status);
  assert.deepEqual(statuses, [FAIL, FAIL]);

  const [placeholder] = checkSecrets({
    FERRUM_JWT_SECRET: "replace-me-with-at-least-32-characters-of-random",
    FERRUM_TRUSTED_PROXY_SECRET: "b".repeat(48),
  });
  assert.equal(placeholder.status, FAIL);
  assert.match(placeholder.detail, PLACEHOLDER_PATTERN);

  // The development example values the contributor instructions print are as
  // public as the placeholder; the production BFF refuses them too.
  const [jwtExample, proxyExample] = checkSecrets({
    FERRUM_JWT_SECRET: "dev-secret-at-least-32-characters-long",
    FERRUM_TRUSTED_PROXY_SECRET: "dev-bff-token-at-least-32-characters-long",
  });
  assert.equal(jwtExample.status, FAIL);
  assert.match(jwtExample.detail, DEVELOPMENT_EXAMPLE_PATTERN);
  assert.equal(proxyExample.status, FAIL);
  assert.match(proxyExample.detail, DEVELOPMENT_EXAMPLE_PATTERN);
});

test("the JWT secret is measured in UTF-8 bytes and the proxy secret in characters", () => {
  // The BFF and the signer measure FERRUM_JWT_SECRET in UTF-8 bytes (#663):
  // 16 × "é" is 32 bytes but only 16 characters.
  const accented = "é".repeat(16);
  const [jwt, proxy] = checkSecrets({
    FERRUM_JWT_SECRET: accented,
    FERRUM_TRUSTED_PROXY_SECRET: accented,
  });
  assert.equal(jwt.status, PASS);
  assert.equal(jwt.detail, "32 bytes");
  // The trusted-proxy proof stays in characters, as its BFF check does.
  assert.equal(proxy.status, FAIL);
  assert.match(proxy.detail, SIXTEEN_CHARACTERS);

  const [ascii] = checkSecrets({
    FERRUM_JWT_SECRET: "a".repeat(31),
    FERRUM_TRUSTED_PROXY_SECRET: "b".repeat(48),
  });
  assert.equal(ascii.status, FAIL);
  assert.match(ascii.detail, THIRTY_ONE_BYTES);
});

test("a secret is never echoed, only measured", () => {
  const results = checkSecrets(workingEnv);
  const rendered = JSON.stringify(results);
  assert.ok(!rendered.includes(workingEnv.FERRUM_JWT_SECRET));
  assert.ok(!rendered.includes(workingEnv.FERRUM_TRUSTED_PROXY_SECRET));
  assert.deepEqual(results.map((result) => result.status), [PASS, PASS]);
});

/* ---------------- admin URL ---------------- */

test("the admin URL must be a bare origin", () => {
  assert.equal(checkAdminUrl({ FERRUM_ADMIN_URL: "https://host:9000" }).status, PASS);
  assert.equal(checkAdminUrl({ FERRUM_ADMIN_URL: "https://host:9000/admin" }).status, FAIL);
  assert.equal(checkAdminUrl({ FERRUM_ADMIN_URL: "https://user:pw@host" }).status, FAIL);
  assert.equal(checkAdminUrl({ FERRUM_ADMIN_URL: "ftp://host" }).status, FAIL);
  assert.equal(checkAdminUrl({}).status, FAIL);
});

test("a plaintext admin URL is unknown, not a pass", () => {
  const result = checkAdminUrl({ FERRUM_ADMIN_URL: "http://127.0.0.1:9000" });
  assert.equal(result.status, UNKNOWN);
  assert.match(result.remedy, DISPOSABLE_LOCAL_STACK_PATTERN);
});

test("a plaintext admin URL to another host fails, as the production BFF refuses it", () => {
  for (const url of [
    "http://ferrum-admin.internal:9000",
    "http://10.0.0.5:9000",
    "http://127.0.0.1.gateway.example:9000",
  ]) {
    const result = checkAdminUrl({ FERRUM_ADMIN_URL: url });
    assert.equal(result.status, FAIL, url);
    assert.match(result.remedy, HTTPS_PATTERN);
  }
});

test("the explicit plaintext override is reported as unknown, never a pass", () => {
  const result = checkAdminUrl({
    FERRUM_ADMIN_URL: "http://demo-gateway:9000",
    FERRUM_ALLOW_INSECURE_ADMIN_HTTP: "true",
  });
  assert.equal(result.status, UNKNOWN);
  assert.match(result.detail, FERRUM_ALLOW_INSECURE_ADMIN_HTTP_PATTERN);
  assert.equal(
    checkAdminUrl({
      FERRUM_ADMIN_URL: "http://demo-gateway:9000",
      FERRUM_ALLOW_INSECURE_ADMIN_HTTP: "1",
    }).status,
    FAIL,
  );
});

/* ---------------- TLS trust ---------------- */

test("a CA bundle outside its approved root fails", async () => {
  const result = await checkTlsTrust(
    { FERRUM_TLS_CA_PATH: "/etc/other/ca.pem", FERRUM_TLS_CA_ROOT: "/etc/ferrum/ca" },
    statFor(),
  );
  assert.equal(result.status, FAIL);
});

test("an unreadable CA bundle fails with its errno", async () => {
  const result = await checkTlsTrust(
    { FERRUM_TLS_CA_PATH: "/etc/ferrum/ca/x.pem", FERRUM_TLS_CA_ROOT: "/etc/ferrum/ca" },
    { stat: async () => { const error = new Error("nope"); error.code = "EACCES"; throw error; } },
  );
  assert.equal(result.status, FAIL);
  assert.match(result.detail, EACCES_PATTERN);
});

test("a readable bundle is still unknown, because anchoring was not proved", async () => {
  const result = await checkTlsTrust(
    { FERRUM_TLS_CA_PATH: "/etc/ferrum/ca/x.pem", FERRUM_TLS_CA_ROOT: "/etc/ferrum/ca" },
    statFor(),
  );
  assert.equal(result.status, UNKNOWN);
  assert.match(result.remedy, HAS_NOT_VERIFIED_PATTERN);
});

test("an https gateway with no configured bundle is unknown, not a pass", async () => {
  const result = await checkTlsTrust({ FERRUM_ADMIN_URL: "https://host:9000" }, statFor());
  assert.equal(result.status, UNKNOWN);
  assert.match(result.remedy, CANNOT_TELL_FROM_HERE_PATTERN);
});

/* ---------------- gateway reachability ---------------- */

test("an unreachable gateway fails with an actionable remedy", async () => {
  const error = new Error("fetch failed");
  error.cause = { code: "ECONNREFUSED" };
  const result = await checkGatewayReachable(workingEnv, async () => { throw error; });
  assert.equal(result.status, FAIL);
  assert.match(result.detail, ECONNREFUSED_PATTERN);
});

test("a certificate failure names the trust remedy, not a verification bypass", async () => {
  const error = new Error("fetch failed");
  error.cause = { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" };
  const result = await checkGatewayReachable(workingEnv, async () => { throw error; });
  assert.match(result.remedy, FERRUM_TLS_CA_PATH_PATTERN);
  assert.ok(!DISABLE_PATTERN.test(result.remedy.replace("do not disable", "")));
});

/* ---------------- admin credentials ---------------- */

test("a 401 from the gateway names the signing key and audience", async () => {
  const [result] = await checkAdminCredentials(workingEnv, async () => new Response("", { status: 401 }));
  assert.equal(result.status, FAIL);
  assert.match(result.remedy, FERRUM_ADMIN_JWT_SECRET_PATTERN);
});

test("a 403 separates an accepted key from a refused namespace", async () => {
  const results = await checkAdminCredentials(workingEnv, async () => new Response("", { status: 403 }));
  assert.equal(results[0].status, PASS);
  assert.equal(results[1].status, FAIL);
  assert.match(results[1].name, NAMESPACE_GRANT_PATTERN);
});

test("a 200 confirms both, and the request carries the namespace header", async () => {
  let seen;
  const results = await checkAdminCredentials(workingEnv, async (url, init) => {
    seen = { url, headers: init.headers };
    return Response.json({ data: [], pagination: { offset: 0, limit: 1, total: 0 } });
  });
  assert.deepEqual(results.map((result) => result.status), [PASS, PASS]);
  assert.match(seen.url, PROXIES_OFFSET_0_LIMIT_1_PATTERN);
  assert.equal(seen.headers["x-ferrum-namespace"], "production");
  assert.match(seen.headers.authorization, BEARER_EY_PATTERN);
});

test("a missing namespace is unknown rather than silently skipped", async () => {
  const [result] = await checkAdminCredentials(
    { ...workingEnv, FERRUM_NAMESPACE: undefined },
    async () => new Response("", { status: 200 }),
  );
  assert.equal(result.status, UNKNOWN);
});

test("no admin token is minted or sent to a plaintext remote admin URL", async () => {
  for (const env of [
    { ...workingEnv, FERRUM_ADMIN_URL: "http://ferrum-admin.internal:9000" },
    {
      ...workingEnv,
      FERRUM_ADMIN_URL: "http://demo-gateway:9000",
      FERRUM_ALLOW_INSECURE_ADMIN_HTTP: "true",
    },
    { ...workingEnv, FERRUM_ADMIN_URL: "http://127.0.0.1.gateway.example:9000" },
  ]) {
    let requests = 0;
    const [result] = await checkAdminCredentials(env, async () => {
      requests += 1;
      return new Response("", { status: 200 });
    });
    assert.equal(result.status, UNKNOWN, env.FERRUM_ADMIN_URL);
    assert.match(result.detail, NEITHER_HTTPS_NOR_LOOPBACK_PATTERN);
    assert.equal(requests, 0, `${env.FERRUM_ADMIN_URL} must receive no credentialed probe`);
  }
});

test("a loopback plaintext admin URL still gets the credentialed probe", async () => {
  let seen;
  const results = await checkAdminCredentials(
    { ...workingEnv, FERRUM_ADMIN_URL: "http://127.0.0.1:9000" },
    async (url, init) => {
      seen = { url, headers: init.headers };
      return Response.json({ data: [] });
    },
  );
  assert.deepEqual(results.map((result) => result.status), [PASS, PASS]);
  assert.match(seen.url, LOOPBACK_PROXIES_URL_PATTERN);
  assert.match(seen.headers.authorization, BEARER_EY_PATTERN);
});

test("the full preflight sends only the anonymous health probe to a remote plaintext gateway", async () => {
  const sent = [];
  const report = await runPreflight(
    { ...workingEnv, FERRUM_ADMIN_URL: "http://ferrum-admin.internal:9000" },
    {
      fetch: async (url, init = {}) => {
        sent.push({ url: String(url), headers: init.headers ?? {} });
        return new Response("", { status: 200 });
      },
      fs: statFor(),
    },
  );
  assert.ok(report.failed > 0, "the plaintext remote admin URL must fail the preflight");
  const toGateway = sent.filter(({ url }) => url.startsWith("http://ferrum-admin.internal:9000"));
  assert.deepEqual(toGateway.map(({ url }) => url), ["http://ferrum-admin.internal:9000/health"]);
  assert.ok(
    sent.every(({ headers }) => !Object.keys(headers).some((key) => key.toLowerCase() === "authorization")),
    "no request may carry an admin token",
  );
});

test("a trailing slash on FERRUM_ADMIN_URL is normalized before probing /health and /proxies (#786)", async () => {
  for (const [rawUrl, expectedOrigin] of [
    ["http://127.0.0.1:9000/", "http://127.0.0.1:9000"],
    ["https://ferrum-admin.internal:9000/", "https://ferrum-admin.internal:9000"],
  ]) {
    const env = { ...workingEnv, FERRUM_ADMIN_URL: rawUrl };
    assert.notEqual(checkAdminUrl(env).status, FAIL, rawUrl);

    const seen = [];
    const fetchStub = async (url) => {
      seen.push(String(url));
      return Response.json({ data: [] });
    };

    const reachable = await checkGatewayReachable(env, fetchStub);
    assert.equal(reachable.status, PASS, rawUrl);
    assert.equal(reachable.detail, `GET ${expectedOrigin}/health returned 200`);

    const creds = await checkAdminCredentials(env, fetchStub);
    assert.deepEqual(creds.map((r) => r.status), [PASS, PASS], rawUrl);

    assert.deepEqual(seen, [
      `${expectedOrigin}/health`,
      `${expectedOrigin}/proxies?offset=0&limit=1`,
    ]);
  }
});

test("invalid FERRUM_ADMIN_URL values stay unknown and send no probes (#786)", async () => {
  for (const rawUrl of ["not a url", "https://host:9000/admin", "https://user:pw@host:9000"]) {
    let calls = 0;
    const fetchStub = async () => {
      calls += 1;
      return new Response("", { status: 200 });
    };
    const env = { ...workingEnv, FERRUM_ADMIN_URL: rawUrl };
    assert.equal((await checkGatewayReachable(env, fetchStub)).status, UNKNOWN, rawUrl);
    assert.deepEqual(
      (await checkAdminCredentials(env, fetchStub)).map((r) => r.status),
      [UNKNOWN],
      rawUrl,
    );
    assert.equal(calls, 0, rawUrl);
  }
});

/* ---------------- trust boundary ---------------- */

test("a served forged-identity request fails", async () => {
  const results = await checkTrustBoundary(
    { ...workingEnv, FOUNDRY_PREFLIGHT_URL: "https://foundry.example.com" },
    async (_url, init) =>
      init.headers?.["X-Ferrum-Role"] === "admin"
        ? Response.json({ data: [] })
        : new Response("", { status: 401 }),
  );
  assert.equal(results[0].status, PASS);
  assert.equal(results[1].status, FAIL);
  assert.match(results[1].remedy, PROXY_SET_HEADER_PATTERN);
});

test("the forged request selects the namespace it grants", async () => {
  const sent = [];
  await checkTrustBoundary(
    { ...workingEnv, FOUNDRY_PREFLIGHT_URL: "https://foundry.example.com" },
    async (_url, init) => {
      sent.push(init.headers ?? {});
      return new Response("", { status: 401 });
    },
  );
  const forged = sent.find((headers) => headers["X-Ferrum-Role"] === "admin");
  // Without the selected namespace the BFF's namespace ceiling refuses an
  // accepted forged identity with 403, which would read as stripping (#603).
  assert.equal(forged["X-Ferrum-Namespaces"], "production");
  assert.equal(forged["X-Ferrum-Namespace"], "production");
  assert.equal(forged["X-Ferrum-Auth-Secret"], workingEnv.FERRUM_TRUSTED_PROXY_SECRET);
});

test("a forged request the BFF would refuse on its own is not sent", async () => {
  for (const key of ["FERRUM_NAMESPACE", "FERRUM_TRUSTED_PROXY_SECRET"]) {
    const sent = [];
    const results = await checkTrustBoundary(
      { ...workingEnv, [key]: undefined, FOUNDRY_PREFLIGHT_URL: "https://foundry.example.com" },
      async (_url, init) => {
        sent.push(init.headers ?? {});
        return new Response("", { status: 401 });
      },
    );
    assert.equal(results[0].status, PASS, key);
    assert.equal(results[1].status, UNKNOWN, key);
    assert.match(results[1].detail, new RegExp(key), key);
    assert.equal(sent.length, 1, `${key}: only the anonymous control is sent`);
  }
});

test("only a recognized denial against a healthy control proves stripping", () => {
  for (const status of [200, 204]) assert.equal(verdictForForgedProbe(status, true), FAIL);
  for (const status of [401, 403]) assert.equal(verdictForForgedProbe(status, true), PASS);
  // Redirects, missing routes, overload and server failures are inconclusive,
  // as is a denial with no healthy anonymous control.
  for (const status of [301, 302, 404, 429, 500, 503]) {
    assert.equal(verdictForForgedProbe(status, true), UNKNOWN, String(status));
  }
  assert.equal(verdictForForgedProbe(401, false), UNKNOWN);
  assert.equal(verdictForForgedProbe(403, false), UNKNOWN);
});

test("a 404 forged-identity answer is unknown, not a stripping pass", async () => {
  const results = await checkTrustBoundary(
    { ...workingEnv, FOUNDRY_PREFLIGHT_URL: "https://foundry.example.com" },
    async (_url, init) =>
      init.headers?.["X-Ferrum-Role"] === "admin"
        ? new Response("", { status: 404 })
        : new Response("", { status: 401 }),
  );
  assert.equal(results[0].status, PASS);
  assert.equal(results[1].status, UNKNOWN);
});

test("gateway probes use the configured CA bundle when it is readable here", async () => {
  let agentOptions;
  let seenInit;
  class FakeAgent {
    constructor(options) {
      agentOptions = options;
    }
  }
  const gatewayFetch = await createGatewayFetch(
    { ...workingEnv, FERRUM_TLS_CA_PATH: "/host/ca.pem" },
    {
      readFile: async (path) => {
        assert.equal(path, "/host/ca.pem");
        return "PEM";
      },
      undici: {
        Agent: FakeAgent,
        fetch: async (_url, init) => {
          seenInit = init;
          return new Response("ok");
        },
      },
    },
  );
  await gatewayFetch("https://ferrum-admin.internal:9000/health", {});
  assert.deepEqual(agentOptions, { connect: { ca: "PEM" } });
  assert.ok(seenInit.dispatcher instanceof FakeAgent);
});

test("gateway probes fall back to ambient trust when the CA path is not on this host", async () => {
  const gatewayFetch = await createGatewayFetch(
    { ...workingEnv, FERRUM_TLS_CA_PATH: "/container/ca.pem" },
    {
      readFile: async () => {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    },
  );
  assert.equal(gatewayFetch, fetch);
});

test("a served anonymous request fails", async () => {
  const [anonymous] = await checkTrustBoundary(
    { ...workingEnv, FOUNDRY_PREFLIGHT_URL: "https://foundry.example.com" },
    async () => Response.json({ data: [] }),
  );
  assert.equal(anonymous.status, FAIL);
  assert.match(anonymous.remedy, AUTH_REQUEST_PATTERN);
});

test("without a front-door URL the boundary is unknown, not assumed sound", async () => {
  const [result] = await checkTrustBoundary(workingEnv, async () => new Response("", { status: 500 }));
  assert.equal(result.status, UNKNOWN);
});

test("an invalid front-door URL is unknown and sends no requests", async () => {
  let requests = 0;
  const results = await checkTrustBoundary(
    { ...workingEnv, FOUNDRY_PREFLIGHT_URL: "not a url" },
    async () => {
      requests += 1;
      return new Response("", { status: 401 });
    },
  );

  assert.deepEqual(results.map((result) => result.status), [UNKNOWN, UNKNOWN]);
  assert.equal(requests, 0);
});

/* ---------------- runner ---------------- */

test("the report counts failures and unknowns separately", async () => {
  const report = await runPreflight(
    { FERRUM_JWT_SECRET: "short" },
    { fetch: async () => { throw new Error("no network"); }, fs: statFor() },
  );
  assert.ok(report.failed > 0);
  assert.ok(report.unknown > 0);
  assert.equal(report.warned, 1);
  assert.equal(
    report.results.length,
    report.failed +
      report.unknown +
      report.warned +
      report.results.filter((r) => r.status === PASS).length,
  );
});

/* ---------------- checked-in starter ---------------- */

test("the example env holds no working secret", async () => {
  const env = parseEnvFile(await readFile(new URL(".env.example", STARTER), "utf8"));
  const results = checkSecrets(env);
  assert.deepEqual(
    results.map((result) => result.status),
    [FAIL, FAIL],
    ".env.example must ship placeholders that the preflight refuses",
  );
});

test("only the demo bootstrap lets Foundry use a plaintext admin URL to another host", async () => {
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const foundry = compose.slice(compose.indexOf("  foundry:"), compose.indexOf("  oauth2-proxy:"));
  assert.match(
    foundry,
    FERRUM_ALLOW_INSECURE_ADMIN_HTTP_DEFAULT_PATTERN,
    "the BFF must default to refusing remote plaintext in both profiles",
  );

  const example = parseEnvFile(await readFile(new URL(".env.example", STARTER), "utf8"));
  assert.equal(example.FERRUM_ALLOW_INSECURE_ADMIN_HTTP, "false");
  assert.equal(checkAdminUrl(example).status, PASS, "the production example must use https");

  const bootstrap = await readFile(new URL("bootstrap-demo.sh", STARTER), "utf8");
  assert.match(bootstrap, FERRUM_ADMIN_URL_DEMO_GATEWAY_PATTERN);
  assert.match(bootstrap, FERRUM_ALLOW_INSECURE_ADMIN_HTTP_TRUE_PATTERN);
});

test("production and demo proxies share one authorization policy", async () => {
  const production = await readFile(new URL("nginx/foundry.conf", STARTER), "utf8");
  const demo = await readFile(new URL("nginx/foundry.demo.conf", STARTER), "utf8");
  for (const config of [production, demo]) {
    assert.match(config, INCLUDE_ETC_NGINX_IDENTITY_POLICY_PATTERN);
    assert.match(config, INCLUDE_ETC_NGINX_IDENTITY_INJECT_PATTERN);
  }
  // The demo may differ only in its identity source, so it must not carry its
  // own copy of the policy or the header injection.
  assert.ok(!MAP_AUTH_GROUPS_PATTERN.test(demo));
  assert.ok(!X_FERRUM_AUTH_SECRET_PATTERN.test(demo));
  assert.ok(!MAP_AUTH_GROUPS_PATTERN.test(production));
});

test("the shared injection replaces every identity header a client could send", async () => {
  const inject = await readFile(new URL("nginx/identity/inject.conf", STARTER), "utf8");
  for (const header of [
    "X-Ferrum-Auth-Secret",
    "X-Forwarded-User",
    "X-Ferrum-Role",
    "X-Ferrum-Namespaces",
  ]) {
    assert.match(
      inject,
      new RegExp(`proxy_set_header\\s+${header}\\s`),
      `${header} must be overwritten, not forwarded from the client`,
    );
  }
});

function locationBlock(config, location, name) {
  const start = config.indexOf(location);
  assert.ok(start >= 0, `${name} must define ${location}`);
  return config.slice(start, config.indexOf("}", start));
}

function proxySetHeader(block, header) {
  return [...block.matchAll(new RegExp(`proxy_set_header\\s+${header}\\s+(\\S+);`, "g"))]
    .map((match) => match[1]);
}

test("the production proxy sets every forwarded header oauth2-proxy reads", async () => {
  // oauth2-proxy runs with --reverse-proxy and trusts these headers; a value
  // passed through from the client is what its header-spoofing bypasses use.
  const production = await readFile(new URL("nginx/foundry.conf", STARTER), "utf8");
  const expected = {
    "X-Real-IP": "$remote_addr",
    "X-Forwarded-For": "$remote_addr",
    "X-Forwarded-Host": "$host",
    "X-Forwarded-Proto": "$scheme",
    "X-Forwarded-Uri": "$request_uri",
  };
  // X-Auth-Request-Redirect is cleared on both (an empty value sends no
  // header): the auth subrequest would otherwise inherit the client's, and on
  // the sign-in routes the request's own URI made Sign out and Continue with
  // SSO, which carry no `rd`, redirect to themselves (#817).
  const redirect = {
    "location /oauth2/ {": '""',
    "location = /oauth2/auth {": '""',
  };
  for (const location of ["location /oauth2/ {", "location = /oauth2/auth {"]) {
    const block = locationBlock(production, location, "foundry.conf");
    for (const [header, value] of Object.entries({
      ...expected,
      "X-Request-Id": "$request_id",
      "X-Auth-Request-Redirect": redirect[location],
    })) {
      assert.deepEqual(proxySetHeader(block, header), [value], `${location} must set ${header} to ${value}`);
    }
  }
});

test("the production proxy buffers oauth2-proxy's session cookie headers", async () => {
  // oauth2-proxy's cookie session (ID, access and refresh tokens) passes
  // nginx's default 4 KiB response-header buffer on the login callback, which
  // then ends in a 502 (#815); the auth subrequest returns every group and,
  // with session refresh, a new Set-Cookie.
  const production = await readFile(new URL("nginx/foundry.conf", STARTER), "utf8");
  for (const location of ["location /oauth2/ {", "location = /oauth2/auth {"]) {
    const block = locationBlock(production, location, "foundry.conf");
    assert.match(block, /^\s*proxy_buffer_size\s+32k;$/m, `${location} must set proxy_buffer_size 32k`);
    assert.match(block, /^\s*proxy_buffers\s+8\s+32k;$/m, `${location} must set proxy_buffers 8 32k`);
  }
});

test("the production proxy clears the BFF's identity headers toward oauth2-proxy", async () => {
  // nginx must not forward the BFF's proof secret or identity headers to
  // oauth2-proxy on /oauth2/ or the /oauth2/auth subrequest (for example,
  // starter-preflight's forged-identity probe sends the real proof secret to
  // the front door, which runs /oauth2/auth before location /).
  const production = await readFile(new URL("nginx/foundry.conf", STARTER), "utf8");
  for (const location of ["location /oauth2/ {", "location = /oauth2/auth {"]) {
    const block = locationBlock(production, location, "foundry.conf");
    for (const header of [
      "X-Ferrum-Auth-Secret",
      "X-Forwarded-User",
      "X-Ferrum-Role",
      "X-Ferrum-Namespaces",
    ]) {
      assert.deepEqual(
        proxySetHeader(block, header),
        ['""'],
        `${location} must clear ${header} with ""`,
      );
    }
  }
});

test("the BFF receives only nginx's forwarded headers and request ID", async () => {
  // The BFF trusts X-Forwarded-* from its directly connected hop, nginx, so in
  // both profiles nginx sets or clears every one it could otherwise pass on
  // from the client (an empty value sends no header), and clears the names
  // oauth2-proxy uses for an identity. X-Forwarded-For appends
  // nginx's peer, the only hop the BFF trusts. oauth2-proxy logs X-Request-Id
  // as the request ID, and the BFF gets nginx's ID as well.
  const production = await readFile(new URL("nginx/foundry.conf", STARTER), "utf8");
  const demo = await readFile(new URL("nginx/foundry.demo.conf", STARTER), "utf8");
  const expected = {
    "X-Real-IP": "$remote_addr",
    "X-Forwarded-For": "$proxy_add_x_forwarded_for",
    "X-Forwarded-Host": "$host",
    "X-Forwarded-Proto": "$scheme",
    "X-Forwarded-Uri": '""',
    "X-Auth-Request-Redirect": '""',
    "X-Auth-Request-User": '""',
    "X-Auth-Request-Email": '""',
    "X-Auth-Request-Preferred-Username": '""',
    "X-Auth-Request-Groups": '""',
    "X-Request-Id": "$request_id",
  };
  for (const [config, name] of [[production, "foundry.conf"], [demo, "foundry.demo.conf"]]) {
    const block = locationBlock(config, "location / {", name);
    for (const [header, value] of Object.entries(expected)) {
      assert.deepEqual(proxySetHeader(block, header), [value], `${name} location / must set ${header} to ${value}`);
    }
  }
});

test("both proxies keep diagnostic lookup targets out of their access logs and redirects", async () => {
  const production = await readFile(new URL("nginx/foundry.conf", STARTER), "utf8");
  const demo = await readFile(new URL("nginx/foundry.demo.conf", STARTER), "utf8");
  for (const [config, name] of [[production, "foundry.conf"], [demo, "foundry.demo.conf"]]) {
    // Selected on the normalized $uri, so /%61pi/diagnostics/ is covered.
    assert.ok(config.includes("map $uri $foundry_logged_request {"), `${name} must redact lookup request lines`);
    assert.ok(config.includes("~^/api/diagnostics/"), `${name} must select lookup paths`);
    assert.ok(config.includes('"$foundry_logged_request"'), `${name} must log the redacted request line`);
    const main = config.slice(config.lastIndexOf("server {"));
    assert.ok(main.includes("access_log /var/log/nginx/access.log foundry_redacted;"), `${name} must use the redacted log format`);
    const signin = locationBlock(config, "location @signin {", name);
    assert.ok(signin.includes("if ($uri ~ ^/api/)"), `${name} must classify API requests on the normalized $uri`);
    assert.ok(!signin.includes("if ($request_uri"), `${name} must not classify on the raw request target`);
  }
});

test("the demo proxy answers only on the loopback names", async () => {
  const demo = await readFile(new URL("nginx/foundry.demo.conf", STARTER), "utf8");
  const servers = demo.split(/^server \{$/m).slice(1).map((block) => block.slice(0, block.indexOf("\n}")));
  const published = servers.filter((block) => /^\s*listen 8080\b/m.test(block));
  assert.equal(published.length, 2);
  const [fallback, main] = published;
  // Every other Host falls to the default server, which only refuses.
  assert.match(fallback, /^\s*listen 8080 default_server;$/m);
  assert.match(fallback, /^\s*return 421 /m);
  assert.doesNotMatch(fallback, /\blocation\b|proxy_pass/);
  assert.ok(fallback.includes("access_log /var/log/nginx/access.log foundry_redacted;"));
  assert.match(main, /^\s*listen 8080;$/m);
  assert.deepEqual(
    [...main.matchAll(/^\s*server_name\s+(.+);$/gm)].map((match) => match[1].split(/\s+/)),
    [["localhost", "127.0.0.1", "[::1]"]],
  );
});

test("an unmapped identity is denied by the shared policy's default", async () => {
  const policy = await readFile(new URL("nginx/identity/policy.conf", STARTER), "utf8");
  assert.match(policy, MAP_AUTH_GROUPS_FERRUM_ROLE_DEFAULT_PATTERN);
  assert.match(policy, MAP_AUTH_GROUPS_FERRUM_NAMESPACES_PATTERN);
});

test("the shipped policy grants no test-only second namespace", async () => {
  const policy = await readFile(new URL("nginx/identity/policy.conf", STARTER), "utf8");
  assert.ok(!policy.includes("ferrum-foundry-demo-b"));

  const e2ePolicy = await readFile(new URL("../e2e/nginx/policy.conf", import.meta.url), "utf8");
  assert.match(e2ePolicy, E2E_NAMESPACE_GRANTS_PATTERN);
});

test("only the demo service runs Foundry without Secure cookies, and no setting changes either", async () => {
  // The production profile terminates TLS: its session and CSRF cookies must
  // be Secure and __Host- whatever .env or the shell says (#759 review F1).
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const production = compose.slice(compose.indexOf("  foundry:"), compose.indexOf("  foundry-demo:"));
  const demo = compose.slice(compose.indexOf("  foundry-demo:"), compose.indexOf("  oauth2-proxy:"));
  assert.match(production, PRODUCTION_PROFILE_PATTERN);
  assert.match(production, SECURE_COOKIES_ON_PATTERN);
  assert.match(demo, DEMO_PROFILE_PATTERN);
  assert.match(demo, SECURE_COOKIES_OFF_PATTERN);
  assert.doesNotMatch(
    demo,
    FOUNDRY_ALIAS_PATTERN,
    "the demo BFF must not alias foundry on the shared network",
  );
  // Exactly the two literals: no interpolation an operator could override.
  assert.equal([...compose.matchAll(SECURE_COOKIES_ANY_PATTERN)].length, 2);
  const demoProxy = compose.slice(compose.indexOf("  demo-proxy:"), compose.indexOf("  demo-gateway:"));
  assert.match(demoProxy, DEMO_PROXY_DEPENDS_PATTERN);
  const prodNginx = await readFile(new URL("nginx/foundry.conf", STARTER), "utf8");
  const demoNginx = await readFile(new URL("nginx/foundry.demo.conf", STARTER), "utf8");
  assert.match(prodNginx, PROD_PROXY_PASS_PATTERN);
  assert.match(demoNginx, DEMO_PROXY_PASS_PATTERN);

  const example = parseEnvFile(await readFile(new URL(".env.example", STARTER), "utf8"));
  assert.equal(example.FERRUM_SECURE_COOKIES, undefined, ".env.example must not offer the setting");
  const bootstrap = await readFile(new URL("bootstrap-demo.sh", STARTER), "utf8");
  assert.ok(!bootstrap.includes("FERRUM_SECURE_COOKIES"), "the demo bootstrap must not write it");
  const overlay = await readFile(new URL("../e2e/compose.e2e.yaml", import.meta.url), "utf8");
  assert.ok(overlay.includes("\n  foundry-demo:\n"), "the journey overlay must target the demo BFF");
});

test("the BFF publishes no host port in either profile", async () => {
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const foundryService = compose.slice(
    compose.indexOf("  foundry:"),
    compose.indexOf("  oauth2-proxy:"),
  );
  assert.ok(EXPOSE_PATTERN.test(foundryService));
  assert.ok(
    !INDENTED_PORTS_PATTERN.test(foundryService),
    "anyone who can reach the BFF port and knows the proof secret is an administrator",
  );
});

test("starter defaults select the published Foundry digest and stop grace exceeds the BFF deadline", async () => {
  const example = await readFile(new URL(".env.example", STARTER), "utf8");
  assert.ok(!FOUNDRY_IMAGE_PATTERN.test(example), "a copied .env must not override the compose digest fallback");
  const bootstrap = await readFile(new URL("bootstrap-demo.sh", STARTER), "utf8");
  assert.ok(!bootstrap.includes("ferrum-foundry:main"), "the demo bootstrap must not default to the moving main tag");
  assert.match(bootstrap, FOUNDRY_IMAGE_DEFAULT_PATTERN);
  const journeyGuide = await readFile(new URL("../e2e/README.md", import.meta.url), "utf8");
  assert.ok(!journeyGuide.includes("ferrum-foundry:main"), "the journey guide must not name the moving main tag as the default");
  assert.match(journeyGuide, PUBLISHED_RELEASE_DIGEST_PATTERN);
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const foundry = compose.slice(compose.indexOf("  foundry:"), compose.indexOf("  oauth2-proxy:"));
  const graceMatch = foundry.match(STOP_GRACE_PERIOD_PATTERN);
  const deadlineMatch = foundry.match(FERRUM_SHUTDOWN_TIMEOUT_PATTERN);
  assert.ok(
    graceMatch && deadlineMatch,
    "compose must state the stop grace and the BFF shutdown deadline literally",
  );
  const grace = Number(graceMatch[1]);
  const deadline = Number(deadlineMatch[1]) / 1000;
  assert.ok(grace > deadline, `stop grace ${grace}s must exceed the BFF shutdown deadline ${deadline}s`);
});

test("every third-party image in the starter is pinned by digest", async () => {
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const images = [...compose.matchAll(COMPOSE_IMAGE_PATTERN)].map((match) => match[1]);
  assert.ok(images.length >= 4);
  for (const image of images) {
    if (image.startsWith("${FOUNDRY_IMAGE")) continue; // operator-selected release
    assert.match(image, SHA256_DIGEST_PATTERN, `${image} must be pinned by digest`);
  }
});

test("third-party starter images carry their tag next to the digest", async () => {
  // A tag kept only in a comment is invisible to Dependabot, so the pin would
  // never move. Ferrum's own images are excluded: the pairing record in
  // docs/compatibility.json moves them, by digest alone.
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const images = [...compose.matchAll(COMPOSE_IMAGE_PATTERN)]
    .map((match) => match[1])
    .filter((image) => !image.startsWith("${FOUNDRY_IMAGE") && !image.startsWith("ferrumedge/"));
  assert.ok(images.length >= 3, "the starter runs oauth2-proxy and two nginx services");
  for (const image of images) {
    assert.match(image, TAG_AND_DIGEST_PATTERN, `${image} must be written as name:tag@sha256:<digest>`);
  }
});

test("every docker-compose Dependabot directory declares an image to update", async () => {
  // Dependabot reads docker-compose dependencies from `image:` keys only. A
  // directory whose compose files declare none, such as an overlay that only
  // adds volumes and environment, gives it nothing to move, and listing it
  // would claim coverage that does not exist.
  const config = await readFile(new URL("../.github/dependabot.yml", import.meta.url), "utf8");
  const directories = [...config.matchAll(DEPENDABOT_COMPOSE_DIRECTORY_PATTERN)].map((match) => match[1]);
  assert.ok(directories.includes("/deploy/starter"), "Dependabot watches the deployment starter");
  for (const directory of directories) {
    const base = new URL(`..${directory}/`, import.meta.url);
    const files = (await readdir(base)).filter((name) => COMPOSE_FILE_NAME_PATTERN.test(name));
    assert.ok(files.length > 0, `${directory} has no compose file`);
    let images = 0;
    for (const file of files) {
      const compose = await readFile(new URL(file, base), "utf8");
      images += [...compose.matchAll(COMPOSE_IMAGE_PATTERN)].length;
    }
    assert.ok(images > 0, `${directory} declares no image for Dependabot to update`);
  }
});

test("only variables both profiles need are required by compose", async () => {
  // Compose interpolates the whole file before it filters by profile, so a
  // `:?` on a production-only value stops the demo profile from starting at
  // all — and the other way round. Only the three the BFF cannot run without
  // may be required here; everything else is the reading service's business.
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const required = [...compose.matchAll(REQUIRED_VARIABLE_PATTERN)].map((match) => match[1]);

  assert.deepEqual(
    [...new Set(required)].sort(),
    ["FERRUM_ADMIN_URL", "FERRUM_JWT_SECRET", "FERRUM_TRUSTED_PROXY_SECRET"],
    "a profile-specific variable marked required breaks the other profile",
  );
});

test("oauth2-proxy takes its identity settings from the environment", async () => {
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const service = compose.slice(
    compose.indexOf("  oauth2-proxy:"),
    compose.indexOf("  proxy:"),
  );
  // Passing these on the command line would reintroduce the interpolation the
  // demo profile cannot satisfy.
  assert.ok(!OIDC_ISSUER_URL_PATTERN.test(service));
  assert.ok(!REDIRECT_URL_PATTERN.test(service));
  assert.ok(!EMAIL_DOMAIN_PATTERN.test(service));
  assert.match(service, ENV_FILE_PATTERN);

  const env = parseEnvFile(
    await readFile(new URL("oauth2-proxy.env.example", STARTER), "utf8"),
  );
  for (const key of [
    "OAUTH2_PROXY_OIDC_ISSUER_URL",
    "OAUTH2_PROXY_REDIRECT_URL",
    "OAUTH2_PROXY_EMAIL_DOMAINS",
  ]) {
    assert.ok(env[key], `${key} must be documented in oauth2-proxy.env.example`);
  }
});

test("every demo service can prove it is ready", async () => {
  // `docker compose up --wait` blocks on health, so a service that inherits a
  // healthcheck for a port it does not serve holds the whole stack. The demo
  // backend runs the Foundry image for its Node runtime, not for its server.
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const backend = compose.slice(compose.indexOf("  demo-backend:"));
  assert.match(backend, HEALTHCHECK_PATTERN);
  assert.match(backend, BACKEND_HEALTH_ADDRESS_PATTERN, "the probe must target this service's own port");
});

test("the demo backend runs and probes with the image's own Node", async () => {
  // The demo backend's command is bare Node arguments and its probe names a
  // Node binary, so both depend on the Foundry runtime base. The starter also
  // runs already-published images (the released digest, a cached `:main`),
  // all of which have Node at /nodejs/bin/node. The probe therefore names that
  // path, and the runtime stage must be the digest-pinned distroless nonroot
  // Node image, which has Node only there. The entrypoint and the image
  // HEALTHCHECK use the same path.
  const DISTROLESS_NODE = "/nodejs/bin/node";
  const dockerfile = await readFile(new URL("../docker/Dockerfile", import.meta.url), "utf8");
  const runtime = dockerfile.slice(dockerfile.lastIndexOf("\nFROM ") + 1);
  const base = runtime.slice(0, runtime.indexOf("\n"));
  assert.match(
    runtime,
    COPY_FROM_BUILDER_CHOWN_65532_PATTERN,
    "the runtime image must include every shared module imported by the server",
  );
  const entrypoint = runtime.match(ENTRYPOINT_PATTERN);
  assert.ok(entrypoint, "the runtime stage must name Node as its exec-form entrypoint");
  assert.equal(entrypoint[1], DISTROLESS_NODE, "the entrypoint must be Node at the distroless path");
  assert.ok(
    runtime.includes(`CMD ["${DISTROLESS_NODE}", "-e",`),
    "the image HEALTHCHECK must use the entrypoint's Node binary",
  );
  const native = DISTROLESS_BASE.test(base);
  const linked =
    SLIM_BASE.test(base) &&
    runtime.includes("mkdir -p /nodejs/bin") &&
    runtime.includes(`ln -s /usr/local/bin/node ${DISTROLESS_NODE}`);
  assert.ok(
    native || linked,
    `the runtime base must ship ${DISTROLESS_NODE} (distroless) or link it (${base})`,
  );
  if (native) {
    assert.doesNotMatch(runtime, RUN_PATTERN, "a distroless runtime stage has no shell to RUN in");
  }
  assert.match(runtime, NONROOT_USER_PATTERN, "the runtime must run as the numeric nonroot user");

  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const backend = compose.slice(compose.indexOf("  demo-backend:"));
  assert.match(backend, COMMAND_E_PATTERN, "the command must be Node arguments");
  assert.ok(
    backend.includes(`- CMD\n        - ${DISTROLESS_NODE}\n`),
    "the demo probe must use the Node path every published Foundry image has",
  );
});

test("oauth2-proxy never receives the gateway admin secrets", async () => {
  // An env_file hands a service every variable in it. `.env` holds the key
  // that signs gateway admin tokens and the proxy proof secret.
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const service = compose.slice(compose.indexOf("  oauth2-proxy:"), compose.indexOf("  proxy:"));
  assert.ok(!DOT_ENV_ENTRY_PATTERN.test(service), "oauth2-proxy must not read .env");
  assert.match(service, PATH_OAUTH2_PROXY_ENV_PATTERN);

  const oauthEnv = await readFile(new URL("oauth2-proxy.env.example", STARTER), "utf8");
  assert.ok(!STARTER_SECRET_NAMES_PATTERN.test(oauthEnv));
  const mainEnv = parseEnvFile(await readFile(new URL(".env.example", STARTER), "utf8"));
  assert.ok(
    !Object.keys(mainEnv).some((key) => key.startsWith("OAUTH2_PROXY_")),
    "identity-provider secrets belong in oauth2-proxy.env, not .env",
  );
});

test("a CA path merely sharing the root's prefix is outside it", async () => {
  const result = await checkTlsTrust(
    { FERRUM_TLS_CA_PATH: "/etc/ferrum/ca-evil/x.pem", FERRUM_TLS_CA_ROOT: "/etc/ferrum/ca" },
    statFor(),
  );
  assert.equal(result.status, FAIL);
});

test("the e2e proof guard matches the canonical rule over the same URL table", () => {
  const cases = [
    ["https://foundry.example.com", true],
    ["HTTP://localhost", true],
    ["http://127.0.0.1:8088", true],
    ["http://127.1", true],
    ["http://2130706433", true],
    ["http://localhost:8088", true],
    ["http://[::1]:8088", true],
    ["http://LOCALHOST", true],
    ["http://[0:0:0:0:0:0:0:1]", true],
    ["https://gateway.example", true],
    ["http://foundry.example.com", false],
    ["http://10.0.0.5:8088", false],
    ["http://127.0.0.1.gateway.example", false],
    ["http://127.ops.example", false],
    ["http://127.0.0.1@evil.example", false],
    ["http://localhost.evil.example", false],
    ["http://[::ffff:127.0.0.1]", false],
    ["http://0.0.0.0", false],
    ["http://[::]", false],
    ["http://localhost.", false],
    ["ftp://localhost:8088", false],
    ["not a url", false],
  ];

  for (const [url, expected] of cases) {
    assert.equal(mayCarrySecret(url), expected, `canonical: ${url}`);
    assert.equal(e2eMayCarrySecret(url), expected, `e2e: ${url}`);
  }
});

test("HTTP accepts only literal IPv4 loopback addresses", () => {
  for (const url of ["http://127.0.0.1:8088", "http://127.255.255.255:8088"]) {
    assert.equal(mayCarrySecret(url), true, url);
  }
});

test("the shared loopback classifier handles canonical and unusual URL spellings", () => {
  const cases = [
    ["http://0.0.0.0", false],
    ["http://[::]", false],
    ["HTTP://localhost", true],
    ["http://127.1", true],
    ["http://2130706433", true],
    ["http://[::ffff:127.0.0.1]", false],
    ["http://localhost.", false],
  ];

  for (const [url, expected] of cases) {
    assert.equal(isLoopbackAdminOrigin(url), expected, url);
  }
});

test("the stripping probe is not run against a plaintext remote front door", async () => {
  const sent = [];
  const results = await checkTrustBoundary(
    { ...workingEnv, FOUNDRY_PREFLIGHT_URL: "http://foundry.example.com" },
    async (_url, init) => {
      sent.push(init.headers ?? {});
      return new Response("", { status: 401 });
    },
  );
  assert.equal(results[1].status, UNKNOWN);
  assert.ok(
    !sent.some((headers) => headers["X-Ferrum-Auth-Secret"] === workingEnv.FERRUM_TRUSTED_PROXY_SECRET),
    "the proof secret must not have been sent",
  );
});

test("a 127-prefixed DNS name never receives the proof after other checks fail", async () => {
  const sent = [];
  const results = await checkTrustBoundary(
    { ...workingEnv, FOUNDRY_PREFLIGHT_URL: "http://127.0.0.1.gateway.example" },
    async (_url, init) => {
      sent.push(init.headers ?? {});
      return new Response("", { status: 500 });
    },
  );

  assert.equal(results[0].status, FAIL);
  assert.equal(results[1].status, UNKNOWN);
  assert.equal(sent.length, 1);
  assert.ok(
    sent.every((headers) => !Object.hasOwn(headers, "X-Ferrum-Auth-Secret")),
    "the proof header must be absent for a non-loopback HTTP hostname",
  );
});

test("the starter forwards the failed-authentication throttle settings to Foundry", async () => {
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const foundry = compose.slice(compose.indexOf("  foundry:"), compose.indexOf("  oauth2-proxy:"));
  assert.match(foundry, FERRUM_AUTH_MAX_FAILURES_DEFAULT_PATTERN);
  assert.match(foundry, FERRUM_AUTH_LOCKOUT_SECONDS_DEFAULT_PATTERN);
  const example = parseEnvFile(await readFile(new URL(".env.example", STARTER), "utf8"));
  assert.equal(example.FERRUM_AUTH_MAX_FAILURES, "10");
  assert.equal(example.FERRUM_AUTH_LOCKOUT_SECONDS, "60");
});

/* ---------------- oauth2-proxy hardening ---------------- */

/** [first, last] address of an IPv4 CIDR, as unsigned integers. */
function cidrRange(cidr) {
  const match = IPV4_CIDR_PATTERN.exec(cidr);
  assert.ok(match, `${cidr} must be an IPv4 CIDR`);
  const octets = match.slice(1, 5).map(Number);
  const bits = Number(match[5]);
  assert.ok(octets.every((octet) => octet <= 255) && bits <= 32, `${cidr} must be an IPv4 CIDR`);
  const address = octets.reduce((value, octet) => value * 256 + octet, 0);
  const size = 2 ** (32 - bits);
  assert.equal(address % size, 0, `${cidr} must name its network address`);
  return [address, address + size - 1];
}

function overlaps(left, right) {
  const [leftFirst, leftLast] = cidrRange(left);
  const [rightFirst, rightLast] = cidrRange(right);
  return leftFirst <= rightLast && rightFirst <= leftLast;
}

test("oauth2-proxy uses PKCE with S256, set where an operator can turn it off", async () => {
  const env = parseEnvFile(await readFile(new URL("oauth2-proxy.env.example", STARTER), "utf8"));
  assert.equal(env.OAUTH2_PROXY_CODE_CHALLENGE_METHOD, "S256");
  // oauth2-proxy lets a command-line flag override its environment, so a
  // flag in compose.yaml would make the documented off switch (commenting the
  // line out of oauth2-proxy.env) do nothing.
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const service = compose.slice(compose.indexOf("  oauth2-proxy:"), compose.indexOf("  proxy:"));
  const flags = service.slice(service.indexOf("    command:"));
  assert.doesNotMatch(flags, CODE_CHALLENGE_FLAG_PATTERN);
});

test("oauth2-proxy re-checks sessions with the provider and nginx returns the refreshed cookie", async () => {
  // Without --cookie-refresh oauth2-proxy never consults the provider after
  // login, so a user it disables keeps their role for the 7-day default
  // cookie lifetime (#818).
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const service = compose.slice(compose.indexOf("  oauth2-proxy:"), compose.indexOf("  proxy:"));
  assert.match(service, /^ {6}- --cookie-refresh=\$\{FOUNDRY_SESSION_REFRESH:-5m\}$/m);
  assert.match(service, /^ {6}- --cookie-expire=\$\{FOUNDRY_SESSION_EXPIRE:-12h\}$/m);
  const env = await readFile(new URL(".env.example", STARTER), "utf8");
  assert.match(env, /^# FOUNDRY_SESSION_REFRESH=5m$/m);
  assert.match(env, /^# FOUNDRY_SESSION_EXPIRE=12h$/m);

  // The refresh happens on the auth subrequest: each cookie part comes back
  // as its own Set-Cookie, or every later request refreshes again.
  const production = await readFile(new URL("nginx/foundry.conf", STARTER), "utf8");
  const block = locationBlock(production, "location / {", "foundry.conf");
  for (const part of ["", "_0", "_1", "_2", "_3"]) {
    assert.match(block, new RegExp(`auth_request_set \\$o2p_cookie${part}\\s+\\$upstream_cookie__oauth2_proxy${part};`));
    // `always`: an error answer from Foundry must not drop a refresh.
    const set = part ? `$o2p_set_cookie${part}` : "$o2p_set_cookie_whole";
    assert.ok(block.includes(`add_header Set-Cookie ${set} always;`), `location / re-issues ${set} always`);
    // A refused refresh ends in @signin, which must pass the cleared session on.
    const signin = locationBlock(production, "location @signin {", "foundry.conf");
    assert.ok(signin.includes(`add_header Set-Cookie ${set} always;`), `@signin re-issues ${set} always`);
    const name = `_oauth2_proxy${part}`;
    const map = production.slice(production.indexOf(`map "$o2p_refreshed:$o2p_cookie${part}" ${set} {`));
    const body = map.slice(0, map.indexOf("}"));
    assert.ok(body.includes(`"~^:"`), `${name}: no header without a refresh`);
    // A refresh expires the parts the session no longer has, so a session
    // that crossed 4 KB leaves no stale part (a whole cookie is read first).
    assert.ok(body.includes(`"refreshed:" "${name}=; Path=/; Max-Age=0; HttpOnly; Secure";`), `${name} is expired when unused`);
    // A session oauth2-proxy refreshed and then cleared is never handed back.
    assert.ok(body.includes(`"~^cleared:" "${name}=; Path=/; Max-Age=0; HttpOnly; Secure";`), `${name} is expired when cleared`);
    assert.ok(body.includes(`default     "${name}=$o2p_cookie${part}$o2p_cookie_attributes";`), `${name} keeps oauth2-proxy's attributes`);
  }
});

// #820: /oauth2/sign_out clears only oauth2-proxy's cookie, so the starter
// must show operators where the identity provider's logout goes and say why.
test("oauth2-proxy.env.example documents identity-provider logout", async () => {
  const text = await readFile(new URL("oauth2-proxy.env.example", STARTER), "utf8");
  assert.match(text, IDP_LOGOUT_SETTING_PATTERN);
  assert.match(text, IDP_LOGOUT_PLACEHOLDER_PATTERN);
  // Commented out: a provider-specific URL has no safe default.
  assert.equal(parseEnvFile(text).OAUTH2_PROXY_BACKEND_LOGOUT_URL, undefined);
  const readme = await readFile(new URL("README.md", STARTER), "utf8");
  assert.match(readme, IDP_LOGOUT_SETTING_NAME_PATTERN);
  const guide = await readFile(new URL("../../docs/deployment.md", STARTER), "utf8");
  assert.match(guide, IDP_LOGOUT_SETTING_NAME_PATTERN);
});

// #820 (owner decision): the production preflight warns, without failing,
// when Sign out cannot end the identity provider's session.
const ENCODED_END_SESSION =
  "https%3A%2F%2Fidp.example.com%2Flogout%3Fid_token_hint%3D%257Bid_token%257D";

test("the IdP sign-out check warns when neither logout setting is configured", () => {
  for (const env of [
    {},
    { FERRUM_AUTH_LOGOUT_URL: "/oauth2/sign_out" },
    { FERRUM_AUTH_LOGOUT_URL: "/oauth2/sign_out?rd=%2F" },
    { FERRUM_AUTH_LOGOUT_URL: "/oauth2/sign_out?rd=" },
    // oauth2-proxy refuses a redirect without `//`, though `new URL` repairs it.
    { FERRUM_AUTH_LOGOUT_URL: "/oauth2/sign_out?rd=https%3A%2Fidp.example.com%2Flogout" },
    // ...and requires a lowercase scheme.
    { FERRUM_AUTH_LOGOUT_URL: "/oauth2/sign_out?rd=HTTPS%3A%2F%2Fidp.example.com%2Flogout" },
    // Compose interpolation cannot be resolved here, so it does not count.
    { FERRUM_AUTH_LOGOUT_URL: "/oauth2/sign_out${R:+?rd=https%3A%2F%2Fidp.example.com}" },
    { OAUTH2_PROXY_BACKEND_LOGOUT_URL: "" },
  ]) {
    const results = checkIdentityProviderLogout(env);
    assert.equal(results.length, 1, JSON.stringify(env));
    assert.equal(results[0].status, WARN);
    assert.match(results[0].detail, PROXY_SESSION_ONLY_PATTERN);
    assert.match(results[0].remedy, DEPLOYMENT_GUIDE_SECTION_PATTERN);
  }
});

test("the IdP sign-out check is silent with either logout setting", () => {
  assert.deepEqual(
    checkIdentityProviderLogout({
      OAUTH2_PROXY_BACKEND_LOGOUT_URL:
        "https://idp.example.com/realms/r/protocol/openid-connect/logout?id_token_hint={id_token}",
    }),
    [],
  );
  assert.deepEqual(
    checkIdentityProviderLogout({
      FERRUM_AUTH_LOGOUT_URL: `/oauth2/sign_out?rd=${ENCODED_END_SESSION}`,
    }),
    [],
  );
});

test("the oauth2-proxy logout setting is read as Compose reads its env file", () => {
  assert.equal(composeEnvValue(undefined), "");
  assert.equal(composeEnvValue('"" # off'), "");
  assert.equal(composeEnvValue("https://idp.example.com/logout # keycloak"), "https://idp.example.com/logout");
  assert.equal(composeEnvValue("'https://idp.example.com/a#b' # x"), "https://idp.example.com/a#b");
  assert.equal(composeEnvValue("https://idp.example.com/a#b"), "https://idp.example.com/a#b");
  const url = "https://idp.example.com/logout?id_token_hint={id_token}";
  assert.equal(oauth2ProxyLogoutUrl(""), "");
  assert.equal(oauth2ProxyLogoutUrl(`OAUTH2_PROXY_BACKEND_LOGOUT_URL=${url}\n`), url);
  assert.equal(oauth2ProxyLogoutUrl(`export OAUTH2_PROXY_BACKEND_LOGOUT_URL=${url}\n`), url);
  assert.equal(oauth2ProxyLogoutUrl(`# OAUTH2_PROXY_BACKEND_LOGOUT_URL=${url}\n`), "");
  assert.equal(
    oauth2ProxyLogoutUrl(`OAUTH2_PROXY_BACKEND_LOGOUT_URL=${url}\nOAUTH2_PROXY_BACKEND_LOGOUT_URL=\n`),
    "",
  );
  assert.equal(
    oauth2ProxyLogoutUrl(`OAUTH2_PROXY_BACKEND_LOGOUT_URL=${url}\nOAUTH2_PROXY_BACKEND_LOGOUT_URL: ""\n`),
    "",
  );
  assert.equal(oauth2ProxyLogoutUrl(`OAUTH2_PROXY_BACKEND_LOGOUT_URL: ${url}\n`), url);
  // Interpolated by Compose, so unknown here: read as unset and keep warning.
  assert.equal(oauth2ProxyLogoutUrl("OAUTH2_PROXY_BACKEND_LOGOUT_URL=${IDP_LOGOUT_URL:-}\n"), "");
});

test("only the production profile runs the IdP sign-out check, and it fails nothing", async () => {
  const deps = { fetch: async () => Response.json({ data: [] }), fs: statFor() };
  const production = await runPreflight(workingEnv, deps, { profile: "production" });
  const defaulted = await runPreflight(workingEnv, deps);
  const demo = await runPreflight(workingEnv, deps, { profile: "demo" });
  for (const report of [production, defaulted]) {
    assert.equal(report.warned, 1);
    assert.equal(report.results.filter((r) => r.status === WARN).length, 1);
  }
  assert.equal(demo.warned, 0);
  assert.equal(demo.results.filter((r) => r.status === WARN).length, 0);
  assert.equal(production.failed, demo.failed);
});

test("the preflight exits 0 with only a warning, honours --profile, and reads oauth2-proxy.env", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"data":[]}');
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const dir = await mkdtemp(join(tmpdir(), "foundry-preflight-"));
  try {
    const envPath = join(dir, ".env");
    await writeFile(
      envPath,
      [
        `FERRUM_JWT_SECRET=${"a".repeat(48)}`,
        `FERRUM_TRUSTED_PROXY_SECRET=${"b".repeat(48)}`,
        `FERRUM_ADMIN_URL=http://127.0.0.1:${server.address().port}`,
        "FERRUM_NAMESPACE=production",
        "",
      ].join("\n"),
    );
    const script = fileURLToPath(new URL("starter-preflight.mjs", import.meta.url));
    const run = async (args = [], extraEnv = {}) => {
      try {
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [script, "--env", envPath, "--json", ...args],
          { env: { PATH: process.env.PATH, ...extraEnv } },
        );
        return { code: 0, report: JSON.parse(stdout) };
      } catch (error) {
        return { code: error.code, stderr: error.stderr };
      }
    };

    const production = await run();
    assert.equal(production.code, 0);
    assert.equal(production.report.failed, 0);
    assert.equal(production.report.warned, 1);

    // oauth2-proxy never sees this shell, so exporting the setting here
    // proves nothing about the deployed proxy.
    const exported = await run([], {
      OAUTH2_PROXY_BACKEND_LOGOUT_URL: "https://idp.example.com/logout",
    });
    assert.equal(exported.report.warned, 1);

    const demo = await run(["--profile", "demo"]);
    assert.equal(demo.code, 0);
    assert.equal(demo.report.warned, 0);

    await writeFile(
      join(dir, "oauth2-proxy.env"),
      "OAUTH2_PROXY_BACKEND_LOGOUT_URL=https://idp.example.com/logout?id_token_hint={id_token}\n",
    );
    const configured = await run(["--profile", "production"]);
    assert.equal(configured.code, 0);
    assert.equal(configured.report.warned, 0);

    // A commented-out value is unset, as Compose reads it.
    await writeFile(join(dir, "oauth2-proxy.env"), 'OAUTH2_PROXY_BACKEND_LOGOUT_URL="" # off\n');
    assert.equal((await run()).report.warned, 1);

    // An unreadable oauth2-proxy.env leaves the setting unknown: still a
    // report, still a warning, still exit 0.
    if (process.getuid?.() !== 0) {
      await writeFile(
        join(dir, "oauth2-proxy.env"),
        "OAUTH2_PROXY_BACKEND_LOGOUT_URL=https://idp.example.com/logout\n",
        { mode: 0o000 },
      );
      await chmod(join(dir, "oauth2-proxy.env"), 0o000);
      const unreadable = await run();
      assert.equal(unreadable.code, 0);
      assert.equal(unreadable.report.warned, 1);
      await chmod(join(dir, "oauth2-proxy.env"), 0o600);
    }

    const bogus = await run(["--profile", "staging"]);
    assert.equal(bogus.code, 2);
    assert.match(bogus.stderr, PROFILE_USAGE_PATTERN);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("nginx is published on port 443 of every address unless .env names one", async () => {
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const service = compose.slice(compose.indexOf("\n  proxy:"), compose.indexOf("\n  demo-proxy:"));
  // "443:443" by default. A default of 0.0.0.0 would leave out IPv6.
  assert.match(service, /^ {4}ports:\n {6}- "\$\{FOUNDRY_HTTPS_PUBLISH:-443\}:443"\n {4}volumes:$/m);
  const example = await readFile(new URL(".env.example", STARTER), "utf8");
  assert.match(example, /^# FOUNDRY_HTTPS_PUBLISH=443$/m);
  assert.equal(parseEnvFile(example).FOUNDRY_HTTPS_PUBLISH, undefined, "a copied .env keeps the default");

  // The smoke test's curl connects to 127.0.0.1, so it publishes only there.
  const smoke = await readFile(new URL("../e2e/production-smoke/run.sh", import.meta.url), "utf8");
  assert.ok(smoke.includes("printf 'FOUNDRY_HTTPS_PUBLISH=127.0.0.1:443\\n' >> \"$STARTER/.env\""));
  assert.ok(smoke.includes('--resolve "$HOST:443:127.0.0.1"'));
});

test("oauth2-proxy trusts forwarded headers only from the stack's fixed subnet", async () => {
  const compose = await readFile(new URL("compose.yaml", STARTER), "utf8");
  const service = compose.slice(compose.indexOf("  oauth2-proxy:"), compose.indexOf("  proxy:"));
  assert.match(service, REVERSE_PROXY_FLAG_PATTERN, "oauth2-proxy keeps --reverse-proxy");

  const trusted = [...service.matchAll(TRUSTED_PROXY_IP_FLAG_PATTERN)].map((match) => match[1]);
  assert.equal(trusted.length, 1, "oauth2-proxy names one trusted proxy range");
  const network = DEFAULT_NETWORK_SUBNET_PATTERN.exec(compose);
  assert.ok(network, "compose.yaml gives the default network a fixed subnet");
  // One variable feeds both, so the trusted range is always the network.
  assert.equal(trusted[0], network[1], "--trusted-proxy-ip and the network subnet are the same value");
  const fallback = STARTER_SUBNET_VARIABLE_PATTERN.exec(network[1]);
  assert.ok(fallback, "the subnet is ${FOUNDRY_STARTER_SUBNET:-<default>}");
  const subnet = fallback[1];

  // Private, and clear of the ranges Docker hands out on its own, so the
  // fixed subnet does not take a range another network on the host needs.
  assert.ok(overlaps(subnet, "10.0.0.0/8"), `${subnet} must be an RFC 1918 range`);
  // Docker's default pools (172.17-31 and 192.168), Azure's and Docker
  // Desktop's usual 10.0/10.1, k3s, Podman, Kubernetes services, GCP's auto
  // mode, and flannel's pods.
  const crowded = [
    "172.16.0.0/12",
    "192.168.0.0/16",
    "10.0.0.0/15",
    "10.42.0.0/15",
    "10.88.0.0/15",
    "10.96.0.0/12",
    "10.128.0.0/9",
    "10.244.0.0/16",
  ];
  for (const pool of crowded) {
    assert.ok(!overlaps(subnet, pool), `${subnet} must not overlap ${pool}`);
  }

  // .env.example documents the override with the same default.
  const example = await readFile(new URL(".env.example", STARTER), "utf8");
  assert.equal(COMMENTED_STARTER_SUBNET_PATTERN.exec(example)?.[1], subnet);
  assert.equal(parseEnvFile(example).FOUNDRY_STARTER_SUBNET, undefined, "a copied .env keeps the default");

  // The production smoke test takes the expected subnet from Compose's own
  // resolution (`compose config`), so a .env override is compared like with
  // like; it must not carry a second copy of the default.
  const smoke = await readFile(new URL("../e2e/production-smoke/run.sh", import.meta.url), "utf8");
  assert.ok(!smoke.includes(subnet), "run.sh must not hardcode the starter's subnet");
  assert.ok(!smoke.includes("${FOUNDRY_STARTER_SUBNET"), "run.sh must not resolve the override itself");
  assert.ok(smoke.includes("compose config --format json"));
});
