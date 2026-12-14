/* ------------------------------------------------------------------ */
/*  Ferrum Foundry starter preflight (issue #384)                      */
/* ------------------------------------------------------------------ */

/**
 * Non-destructive checks for a Foundry deployment, run before anyone tries to
 * configure a route through it.
 *
 * Three verdicts, and the third one matters as much as the other two:
 *
 *   pass     the check was performed and the answer was good
 *   fail     the check was performed and the answer was bad
 *   unknown  the check could not be performed — a missing input, a value only
 *            the deployment can confirm, a probe this process is not allowed
 *            to make. An unknown is never rounded up to a pass.
 *
 * A check may also warn: the configuration works, but leaves something the
 * operator should decide knowingly. A warning never changes the exit code.
 *
 * It reads and probes; it writes nothing. It never prints a secret: values are
 * reported by length and shape only.
 *
 *   node scripts/starter-preflight.mjs
 *   node scripts/starter-preflight.mjs --env deploy/starter/.env
 *   node scripts/starter-preflight.mjs --profile demo
 *   node scripts/starter-preflight.mjs --json
 *
 * `--profile` names the starter's Compose profile, `production` (the default)
 * or `demo`. Production-only checks read `oauth2-proxy.env` next to the
 * `--env` file as well, for the one setting they need from it.
 */

import { realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { signAdminJwt } from "../shared/admin-jwt.js";
import { mayCarrySecret } from "../shared/admin-origin.js";
import { isPlaceholderSecret, isPublishedDevelopmentSecret } from "../shared/published-secrets.js";

const TLS_ERROR_CODE_PATTERN = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|altnames/i;
const ABSOLUTE_HTTP_URL_PATTERN = /^https?:\/\/[^/]/;
const INLINE_COMMENT_PATTERN = /\s+#.*$/;
const PROXY_LOGOUT_LINE_PATTERN = /^\s*(?:export\s+)?OAUTH2_PROXY_BACKEND_LOGOUT_URL\s*[=:](.*)$/;

export const PASS = "pass";
export const FAIL = "fail";
export const UNKNOWN = "unknown";
export const WARN = "warn";

export const PROFILES = ["production", "demo"];

const MIN_SECRET_LENGTH = 32;

/* ------------------------------------------------------------------ */
/*  .env parsing                                                       */
/* ------------------------------------------------------------------ */

/**
 * Parse a Compose-style `.env`. Deliberately minimal: `KEY=value`, `#`
 * comments, optional surrounding quotes. No interpolation, no `export`, so a
 * value is exactly the bytes on the line.
 */
export function parseEnvFile(text) {
  const values = {};
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

/* ------------------------------------------------------------------ */
/*  Individual checks                                                  */
/* ------------------------------------------------------------------ */

function check(name, status, detail, remedy) {
  return remedy ? { name, status, detail, remedy } : { name, status, detail };
}

/**
 * How each secret's length is measured, in the unit the BFF measures it in
 * (`server/config.ts`): the JWT signing key in UTF-8 bytes, the unit Ferrum
 * Edge measures its admin JWT secret in (`validateSigningKey`), and the
 * trusted-proxy proof in characters (`validateSecret`).
 */
const SECRET_LENGTHS = [
  ["FERRUM_JWT_SECRET", (value) => Buffer.byteLength(value, "utf8"), "bytes"],
  ["FERRUM_TRUSTED_PROXY_SECRET", (value) => value.length, "characters"],
];

/** Values that must be present and long enough to be worth anything. */
export function checkSecrets(env) {
  const results = [];
  for (const [key, measure, unit] of SECRET_LENGTHS) {
    const value = env[key];
    if (!value) {
      results.push(
        check(key, FAIL, "not set", `Set ${key} in .env. Generate one with: openssl rand -base64 48`),
      );
      continue;
    }
    const length = measure(value);
    if (length < MIN_SECRET_LENGTH) {
      results.push(
        check(
          key,
          FAIL,
          `${length} ${unit}; the BFF requires at least ${MIN_SECRET_LENGTH}`,
          `Replace ${key} with a longer random value.`,
        ),
      );
    } else if (isPlaceholderSecret(value)) {
      // The BFF refuses to start with it (server/config.ts).
      results.push(
        check(key, FAIL, "still the placeholder from .env.example", `Generate a real ${key}.`),
      );
    } else if (isPublishedDevelopmentSecret(value)) {
      // The production BFF refuses to start with it (server/config.ts).
      results.push(
        check(
          key,
          FAIL,
          "a published development example value, refused in production",
          `Generate a real ${key}.`,
        ),
      );
    } else {
      results.push(check(key, PASS, `${length} ${unit}`));
    }
  }
  return results;
}

/** `FERRUM_ADMIN_URL` must be a bare origin; the BFF refuses anything else. */
export function checkAdminUrl(env) {
  const raw = env.FERRUM_ADMIN_URL;
  if (!raw) {
    return check(
      "FERRUM_ADMIN_URL",
      FAIL,
      "not set",
      "Set it to the gateway admin API origin, e.g. https://ferrum-admin.internal:9443",
    );
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return check("FERRUM_ADMIN_URL", FAIL, `${raw} is not a URL`, "Use scheme://host[:port].");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return check("FERRUM_ADMIN_URL", FAIL, `unsupported scheme ${url.protocol}`, "Use http or https.");
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    return check(
      "FERRUM_ADMIN_URL",
      FAIL,
      "carries a path, query, fragment, or credentials",
      "The BFF requires a bare origin: scheme://host[:port].",
    );
  }
  if (url.protocol === "http:" && !mayCarrySecret(url)) {
    // The production BFF refuses this origin at startup unless explicitly told
    // otherwise, because every request to it carries a signed admin token.
    if (env.FERRUM_ALLOW_INSECURE_ADMIN_HTTP === "true") {
      return check(
        "FERRUM_ADMIN_URL",
        UNKNOWN,
        `${url.origin} is plaintext to another host, allowed by FERRUM_ALLOW_INSECURE_ADMIN_HTTP=true`,
        "Acceptable only for a disposable, isolated stack such as the demo profile. Use https and admin TLS elsewhere, and remove the override.",
      );
    }
    return check(
      "FERRUM_ADMIN_URL",
      FAIL,
      `${url.origin} is plaintext to another host; the production BFF refuses it`,
      "Use the gateway's https origin with admin TLS. Plaintext is accepted only for a loopback address (127.0.0.0/8, ::1, or localhost).",
    );
  }
  if (url.protocol === "http:") {
    return check(
      "FERRUM_ADMIN_URL",
      UNKNOWN,
      `${url.origin} is plaintext`,
      "Acceptable only for a disposable local stack. Use https and admin TLS elsewhere.",
    );
  }
  return check("FERRUM_ADMIN_URL", PASS, url.origin);
}

/** A private gateway certificate needs a readable CA bundle inside its root. */
export async function checkTlsTrust(env, fs = { stat }) {
  const path = env.FERRUM_TLS_CA_PATH;
  const root = env.FERRUM_TLS_CA_ROOT;
  const admin = env.FERRUM_ADMIN_URL ?? "";

  if (!path) {
    if (admin.startsWith("https://")) {
      return check(
        "gateway TLS trust",
        UNKNOWN,
        "no extra CA bundle configured",
        "Fine if the gateway presents a publicly trusted chain. If it presents a private certificate, set FERRUM_TLS_CA_PATH — Foundry cannot tell from here which it is.",
      );
    }
    return check("gateway TLS trust", UNKNOWN, "not applicable to a plaintext admin URL");
  }
  if (!root) {
    return check(
      "gateway TLS trust",
      UNKNOWN,
      "FERRUM_TLS_CA_PATH is set without FERRUM_TLS_CA_ROOT",
      "The BFF defaults the root to the bundle's directory; set it explicitly so the approved root is part of the configuration.",
    );
  }
  // A prefix test alone would accept `/etc/ferrum/ca-evil/x.pem` as inside
  // `/etc/ferrum/ca`, so containment is checked on a path-segment boundary.
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(path);
  if (resolvedPath !== resolvedRoot && !resolvedPath.startsWith(resolvedRoot + sep)) {
    return check(
      "gateway TLS trust",
      FAIL,
      "FERRUM_TLS_CA_PATH resolves outside FERRUM_TLS_CA_ROOT",
      "The BFF refuses a bundle outside its approved root.",
    );
  }
  try {
    const info = await fs.stat(path);
    if (!info.isFile()) {
      return check("gateway TLS trust", FAIL, `${path} is not a regular file`);
    }
    if (info.size === 0 || info.size > 1024 * 1024) {
      return check(
        "gateway TLS trust",
        FAIL,
        `${path} is ${info.size} bytes; the BFF accepts 1 byte to 1 MiB`,
      );
    }
    return check(
      "gateway TLS trust",
      UNKNOWN,
      `${path} is readable (${info.size} bytes)`,
      "Foundry has not verified that this bundle actually anchors the gateway's certificate; the connection check below is what proves it. Preflight probes trust this bundle when the path resolves on this host; in Compose the same file is mounted at this path inside the container, so run preflight where the path resolves (or expect ambient host trust instead).",
    );
  } catch (error) {
    return check(
      "gateway TLS trust",
      FAIL,
      `${path} could not be read (${error.code ?? error.message})`,
      "Mount the CA bundle into the container and check permissions.",
    );
  }
}

/**
 * Normalize `FERRUM_ADMIN_URL` to its bare origin, matching `normalizeAdminUrl`
 * in `server/config.ts` so a trailing slash (`http://127.0.0.1:9000/`) never
 * produces double-slashed probe paths (`//health`, `//proxies`).
 */
function parseAdminOrigin(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    return null;
  }
  return url.origin;
}

/** Reachability of the admin API. Read-only: `GET /health`. */
export async function checkGatewayReachable(env, fetchImpl = fetch) {
  const raw = env.FERRUM_ADMIN_URL;
  if (!raw) return check("gateway reachable", UNKNOWN, "FERRUM_ADMIN_URL is not set");
  const origin = parseAdminOrigin(raw);
  if (!origin) {
    return check("gateway reachable", UNKNOWN, "FERRUM_ADMIN_URL is not a valid bare origin");
  }
  const healthUrl = new URL("/health", origin).href;
  try {
    const response = await fetchImpl(healthUrl, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      return check(
        "gateway reachable",
        FAIL,
        `GET ${healthUrl} returned ${response.status}`,
        "The gateway is answering but not healthy. Check its logs before configuring routes.",
      );
    }
    return check("gateway reachable", PASS, `GET ${healthUrl} returned 200`);
  } catch (error) {
    const cause = error?.cause?.code ?? error?.code ?? error?.name ?? "unknown";
    const tls = TLS_ERROR_CODE_PATTERN.test(String(error?.cause?.code ?? ""));
    return check(
      "gateway reachable",
      FAIL,
      `GET ${healthUrl} failed (${cause})`,
      tls
        ? "The gateway's certificate did not verify. Point FERRUM_TLS_CA_PATH at the issuing CA; do not disable FERRUM_TLS_VERIFY. If it is already set, this probe used it only if that path is readable on this host (see gateway TLS trust); otherwise run preflight where it resolves, or trust the CA on this host with NODE_EXTRA_CA_CERTS."
        : "Check the admin URL, network reachability, and that the gateway is running.",
    );
  }
}

/**
 * Prove the signing key, audience, and namespace claim the BFF will send are
 * the ones the gateway accepts — the failure that otherwise shows up as a
 * blank page and a 401 after the operator has already logged in.
 */
export async function checkAdminCredentials(env, fetchImpl = fetch) {
  const raw = env.FERRUM_ADMIN_URL;
  const secret = env.FERRUM_JWT_SECRET;
  const namespace = env.FERRUM_NAMESPACE;
  if (!raw || !secret) {
    return [check("admin API authentication", UNKNOWN, "admin URL or signing key missing")];
  }
  const origin = parseAdminOrigin(raw);
  if (!origin) {
    return [
      check("admin API authentication", UNKNOWN, "FERRUM_ADMIN_URL is not a valid bare origin"),
    ];
  }
  if (!namespace) {
    return [
      check(
        "admin API authentication",
        UNKNOWN,
        "FERRUM_NAMESPACE is not set, so no namespace claim can be tested",
        "Set FERRUM_NAMESPACE to the namespace this deployment administers.",
      ),
    ];
  }

  // The probe carries a real admin token. It is minted only for a target it
  // may be sent to: over TLS, or to this machine.
  if (!mayCarrySecret(origin)) {
    return [
      check(
        "admin API authentication",
        UNKNOWN,
        `not tested: ${origin} is neither https nor loopback`,
        "The probe sends a signed admin token and will not send it in the clear to another host. Run it against the gateway's https origin, or against a published loopback port.",
      ),
    ];
  }

  // Minted through `shared/admin-jwt.js`, the same signer the BFF uses, so
  // this proves the BFF's own token would be accepted — not that some other
  // token shape would be.
  let token;
  try {
    token = await signAdminJwt({
      secret,
      issuer: env.FERRUM_JWT_ISSUER || "ferrum-edge",
      subject: "ferrum-foundry-preflight",
      role: "admin",
      audience: env.FERRUM_JWT_AUDIENCE
        ? env.FERRUM_JWT_AUDIENCE.split(",").map((entry) => entry.trim()).filter(Boolean)
        : undefined,
      namespaces: [namespace],
      ttlSeconds: 120,
    });
  } catch (error) {
    return [
      check(
        "admin API authentication",
        FAIL,
        `the configured values cannot mint a token (${error.message})`,
        "Fix the reported input; the BFF applies the same rules at startup.",
      ),
    ];
  }

  try {
    const response = await fetchImpl(new URL("/proxies?offset=0&limit=1", origin).href, {
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Bearer ${token}`,
        "x-ferrum-namespace": namespace,
      },
    });
    if (response.status === 401) {
      return [
        check(
          "admin API authentication",
          FAIL,
          "the gateway rejected a token signed with FERRUM_JWT_SECRET",
          "FERRUM_JWT_SECRET must equal the gateway's FERRUM_ADMIN_JWT_SECRET, and FERRUM_JWT_AUDIENCE must equal its FERRUM_ADMIN_JWT_AUDIENCE.",
        ),
      ];
    }
    if (response.status === 403) {
      return [
        check("admin API authentication", PASS, "signing key and audience accepted"),
        check(
          `namespace grant for ${namespace}`,
          FAIL,
          "the gateway refused this namespace",
          "The gateway must serve this namespace (FERRUM_NAMESPACE / FERRUM_CP_NAMESPACES), and the identity proxy must grant it in X-Ferrum-Namespaces.",
        ),
      ];
    }
    if (!response.ok) {
      return [
        check(
          "admin API authentication",
          UNKNOWN,
          `the gateway answered ${response.status}`,
          "Not an authentication answer. Check the gateway's logs.",
        ),
      ];
    }
    return [
      check("admin API authentication", PASS, "signing key and audience accepted"),
      check(`namespace grant for ${namespace}`, PASS, "the gateway served the namespace"),
    ];
  } catch (error) {
    return [
      check(
        "admin API authentication",
        UNKNOWN,
        `could not be tested (${error?.cause?.code ?? error?.message ?? "unknown"})`,
        "Resolve the reachability failure above first.",
      ),
    ];
  }
}

/**
 * The BFF must refuse a request that does not come through the proxy, and the
 * proxy must not be reachable without an identity.
 */
export async function checkTrustBoundary(env, fetchImpl = fetch) {
  const front = env.FOUNDRY_PREFLIGHT_URL;
  if (!front) {
    return [
      check(
        "identity proxy refuses an anonymous request",
        UNKNOWN,
        "FOUNDRY_PREFLIGHT_URL is not set",
        "Set it to the URL browsers use, e.g. https://foundry.example.com, to test the front door from here.",
      ),
    ];
  }

  const results = [];
  let probeUrl;
  let controlPassed = false;
  try {
    probeUrl = new URL("/api/proxy/proxies?offset=0&limit=1", front);
    const response = await fetchImpl(probeUrl, {
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
    });
    controlPassed = response.status === 401 || response.status === 302 || response.status === 403;
    results.push(
      controlPassed
        ? check(
            "identity proxy refuses an anonymous request",
            PASS,
            `answered ${response.status}`,
          )
        : check(
            "identity proxy refuses an anonymous request",
            FAIL,
            `answered ${response.status}; an unauthenticated caller reached an admin route`,
            "Check the auth_request block and that the BFF publishes no host port.",
          ),
    );
  } catch (error) {
    results.push(
      check(
        "identity proxy refuses an anonymous request",
        UNKNOWN,
        `could not be tested (${error?.cause?.code ?? error?.message ?? "unknown"})`,
      ),
    );
  }

  if (!probeUrl) {
    results.push(
      check(
        "client identity headers are stripped",
        UNKNOWN,
        `not tested: ${front} is not a valid URL`,
      ),
    );
    return results;
  }

  // A client that can set its own identity headers is an administrator. The
  // proxy must overwrite every one of them — including the proof secret, so
  // the probe has to send the real one: with a guessed secret, a proxy that
  // forwarded client headers would still be refused and the check would
  // pass for the wrong reason. That makes the probe itself a disclosure risk,
  // so the real secret is only ever sent over TLS or to this machine.
  if (!mayCarrySecret(probeUrl)) {
    results.push(
      check(
        "client identity headers are stripped",
        UNKNOWN,
        `not tested: ${front} is neither https nor loopback`,
        "The probe must send the real proof secret to be meaningful, and will not send it in the clear to another host. Run it against the https front door, or from the proxy host against loopback.",
      ),
    );
    return results;
  }

  // A denial proves stripping only if the BFF would have served the forged
  // identity had it arrived intact. The probe's route is namespace-scoped, so
  // the forged request must also select the namespace it grants: without that,
  // the BFF's namespace ceiling answers 403 to a forged identity it accepted,
  // and a proxy that forwards every client header would look like one that
  // strips them (#603). A missing proof or an empty grant is refused just as
  // early, so neither is sent as a probe.
  const secret = env.FERRUM_TRUSTED_PROXY_SECRET;
  if (!secret) {
    results.push(
      check(
        "client identity headers are stripped",
        UNKNOWN,
        "not tested: FERRUM_TRUSTED_PROXY_SECRET is not set",
        "The probe must send the real proof secret; without it the BFF would refuse the forged identity itself, and that refusal says nothing about the proxy.",
      ),
    );
    return results;
  }
  const namespace = env.FERRUM_NAMESPACE;
  if (!namespace) {
    results.push(
      check(
        "client identity headers are stripped",
        UNKNOWN,
        "not tested: FERRUM_NAMESPACE is not set, so the forged request cannot select a namespace",
        "Set FERRUM_NAMESPACE to the namespace this deployment administers. Without it the BFF would refuse the forged identity itself, and that refusal says nothing about the proxy.",
      ),
    );
    return results;
  }

  try {
    const response = await fetchImpl(probeUrl, {
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
      headers: {
        "X-Ferrum-Auth-Secret": secret,
        "X-Forwarded-User": "preflight-forged",
        "X-Ferrum-Role": "admin",
        "X-Ferrum-Namespaces": namespace,
        "X-Ferrum-Namespace": namespace,
      },
    });
    const verdict = verdictForForgedProbe(response.status, controlPassed);
    results.push(
      verdict === FAIL
        ? check(
            "client identity headers are stripped",
            FAIL,
            "a forged X-Ferrum-Role: admin request was served",
            "The proxy must set all four identity headers with proxy_set_header so a client copy is replaced.",
          )
        : verdict === PASS
          ? check("client identity headers are stripped", PASS, `answered ${response.status}`)
          : check(
              "client identity headers are stripped",
              UNKNOWN,
              `answered ${response.status}, which does not prove the headers were stripped`,
              "Only a 401/403 authorization denial against a healthy front door proves stripping; a redirect, 404, 429 or 5xx is inconclusive. Fix the front door first, then re-run.",
            ),
    );
  } catch (error) {
    results.push(
      check(
        "client identity headers are stripped",
        UNKNOWN,
        `could not be tested (${error?.cause?.code ?? error?.message ?? "unknown"})`,
      ),
    );
  }

  return results;
}

/**
 * Verdict for the forged-identity probe. Only a recognized authorization
 * denial (401/403) observed against a healthy control (the anonymous probe
 * was also refused) proves the boundary stripped the headers, and only
 * because the probe is otherwise a request the BFF would serve. Any other
 * non-success — a login redirect, a missing route, overload, a server
 * failure — says nothing about stripping and stays unknown.
 */
export function verdictForForgedProbe(status, controlPassed) {
  if (status >= 200 && status < 300) return FAIL;
  if ((status === 401 || status === 403) && controlPassed) return PASS;
  return UNKNOWN;
}

/**
 * Whether a sign-out URL hands the browser on to another site after
 * oauth2-proxy clears its cookie: an `rd` query parameter holding an absolute
 * http(s) URL, such as the provider's `end_session_endpoint`. A relative `rd`
 * (`rd=/`) stays on Foundry and ends no provider session.
 */
function signOutRedirectsAway(raw) {
  // A value Compose would interpolate cannot be resolved here: keep warning.
  if (!raw || raw.includes("$")) return false;
  try {
    const rd = new URL(raw, "https://foundry.invalid").searchParams.get("rd");
    // Spelled out in lowercase, as oauth2-proxy's redirect validator requires:
    // `new URL` would also accept `HTTPS://` or repair `https:/host`, which
    // oauth2-proxy refuses.
    if (!rd || !ABSOLUTE_HTTP_URL_PATTERN.test(rd)) return false;
    new URL(rd);
    return true;
  } catch {
    return false;
  }
}

/**
 * The value Compose reads from an env-file line that `parseEnvFile` keeps
 * verbatim: a quoted value ends at its closing quote, and an unquoted one at
 * a ` #` comment. Used only for the oauth2-proxy logout setting, so an
 * `OAUTH2_PROXY_BACKEND_LOGOUT_URL="" # off` line reads as unset.
 */
export function composeEnvValue(value) {
  if (!value) return "";
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const end = value.indexOf(quote, 1);
    return end === -1 ? value : value.slice(1, end);
  }
  return value.replace(INLINE_COMMENT_PATTERN, "").trim();
}

/**
 * `OAUTH2_PROXY_BACKEND_LOGOUT_URL` as oauth2-proxy receives it from
 * `oauth2-proxy.env`: the last assignment wins, an `export ` prefix and a
 * `KEY: value` separator are allowed, and comments and empty quotes read as unset. A value Compose would
 * interpolate (`$` outside single quotes) cannot be resolved from here, so it
 * reads as unset too: the warning then stays, which is the safe direction.
 */
export function oauth2ProxyLogoutUrl(text) {
  let raw;
  for (const line of text.split("\n")) {
    const match = PROXY_LOGOUT_LINE_PATTERN.exec(line);
    if (match) raw = match[1].trim();
  }
  if (!raw) return "";
  const value = composeEnvValue(raw);
  return !raw.startsWith("'") && value.includes("$") ? "" : value;
}

/**
 * Production profile only (#820). `/oauth2/sign_out` clears only
 * oauth2-proxy's cookie; unless oauth2-proxy calls the identity provider's
 * logout itself (`OAUTH2_PROXY_BACKEND_LOGOUT_URL`) or the sign-out redirects
 * the browser on to it (`rd=` on `FERRUM_AUTH_LOGOUT_URL`), the provider's
 * session survives and the next "Continue with SSO" signs the same user back
 * in without a password. Not every deployment needs that, so this warns and
 * never fails. Configured either way, it reports nothing: whether the provider
 * actually ends its session can only be tested against the provider.
 */
export function checkIdentityProviderLogout(env, { proxyEnvUnreadable } = {}) {
  if (env.OAUTH2_PROXY_BACKEND_LOGOUT_URL || signOutRedirectsAway(env.FERRUM_AUTH_LOGOUT_URL)) {
    return [];
  }
  const unread = proxyEnvUnreadable
    ? ` (oauth2-proxy.env could not be read: ${proxyEnvUnreadable})`
    : "";
  return [
    check(
      "identity-provider sign-out",
      WARN,
      `Sign out will end only the proxy session: neither OAUTH2_PROXY_BACKEND_LOGOUT_URL (oauth2-proxy.env) is set${unread} nor does FERRUM_AUTH_LOGOUT_URL carry an rd= redirect to the provider, so the identity provider stays signed in and the next Continue with SSO signs the same user back in without a password`,
      "Fine where every browser that reaches Foundry is single-user. Otherwise end the provider session as docs/deployment.md section 3, \"Reverse proxy example (nginx and oauth2-proxy)\", describes (the starter README: \"Signing out of the identity provider\").",
    ),
  ];
}

/* ------------------------------------------------------------------ */
/*  Runner                                                             */
/* ------------------------------------------------------------------ */

/**
 * The fetch used for gateway-origin probes. When a CA bundle is configured
 * and readable on this host, probes trust it exactly as the BFF will —
 * checking the file exists while probing without it proves nothing about a
 * private-CA gateway. Front-door probes keep the default fetch: the gateway
 * CA must not replace the public roots there. `deps.fetch` (tests) wins.
 */
export async function createGatewayFetch(env, deps = {}) {
  if (deps.fetch) return deps.fetch;
  const path = env.FERRUM_TLS_CA_PATH;
  if (!path || !(env.FERRUM_ADMIN_URL ?? "").startsWith("https://")) return fetch;
  try {
    const ca = await (deps.readFile ?? readFile)(path);
    // undici's own fetch with its own Agent, as the BFF sends (server/proxy.ts):
    // the runtime's global fetch bundles its own undici, possibly another
    // major, which need not accept this package's dispatcher.
    const { Agent, fetch: undiciFetch } = deps.undici ?? (await import("undici"));
    const dispatcher = new Agent({ connect: { ca } });
    return (url, init = {}) => undiciFetch(url, { ...init, dispatcher });
  } catch {
    // The bundle is not readable from this host (the configured path is the
    // container's mount path). Fall back to ambient trust; checkTlsTrust
    // explains the mapping and the connection check reports what happened.
    return fetch;
  }
}

export async function runPreflight(
  env,
  deps = {},
  { profile = "production", proxyEnvUnreadable } = {},
) {
  const fetchImpl = deps.fetch ?? fetch;
  const gatewayFetch = await createGatewayFetch(env, deps);
  const results = [
    ...checkSecrets(env),
    checkAdminUrl(env),
    await checkTlsTrust(env, deps.fs),
    await checkGatewayReachable(env, gatewayFetch),
    ...(await checkAdminCredentials(env, gatewayFetch)),
    ...(await checkTrustBoundary(env, fetchImpl)),
    ...(profile === "production" ? checkIdentityProviderLogout(env, { proxyEnvUnreadable }) : []),
  ];
  return {
    results,
    failed: results.filter((result) => result.status === FAIL).length,
    unknown: results.filter((result) => result.status === UNKNOWN).length,
    warned: results.filter((result) => result.status === WARN).length,
  };
}

function render(report) {
  const mark = { [PASS]: "PASS   ", [FAIL]: "FAIL   ", [UNKNOWN]: "UNKNOWN", [WARN]: "WARN   " };
  const lines = report.results.map((result) => {
    const head = `${mark[result.status]}  ${result.name}: ${result.detail}`;
    return result.remedy ? `${head}\n           ${result.remedy}` : head;
  });
  lines.push(
    "",
    `${report.failed} failed, ${report.unknown} unknown, ` +
      (report.warned > 0 ? `${report.warned} warned, ` : "") +
      `${report.results.length - report.failed - report.unknown - report.warned} passed.`,
  );
  if (report.unknown > 0) {
    lines.push(
      "An unknown is not a pass. It means this check could not be performed " +
        "from here — the deployment still has to confirm it.",
    );
  }
  return lines.join("\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  const argv = process.argv.slice(2);
  const envIndex = argv.indexOf("--env");
  const envPath = envIndex === -1 ? "deploy/starter/.env" : argv[envIndex + 1];
  const profileIndex = argv.indexOf("--profile");
  const profile = profileIndex === -1 ? "production" : argv[profileIndex + 1];
  if (!PROFILES.includes(profile)) {
    console.error(`--profile must be one of: ${PROFILES.join(", ")}`);
    process.exit(2);
  }

  let fileEnv = {};
  try {
    fileEnv = parseEnvFile(await readFile(envPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    console.error(`No ${envPath}; using the process environment only.`);
  }

  // The process environment wins, so a deployment that injects configuration
  // without a file is checked as it actually runs.
  const env = { ...fileEnv, ...process.env };

  // oauth2-proxy reads its own env file (compose.yaml), never `.env` or this
  // shell, so its logout setting is taken from that file alone. Only that one
  // value is kept: the file also holds the OAuth client and cookie secrets. A
  // file that cannot be read leaves the setting unknown, so the warning stands.
  let proxyEnvUnreadable;
  if (profile === "production") {
    let proxyEnvText = "";
    try {
      proxyEnvText = await readFile(join(dirname(envPath), "oauth2-proxy.env"), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") proxyEnvUnreadable = error.code ?? "unreadable";
    }
    env.OAUTH2_PROXY_BACKEND_LOGOUT_URL = oauth2ProxyLogoutUrl(proxyEnvText);
  }

  const report = await runPreflight(env, {}, { profile, proxyEnvUnreadable });

  console.log(argv.includes("--json") ? JSON.stringify(report, null, 2) : render(report));
  process.exit(report.failed > 0 ? 1 : 0);
}
