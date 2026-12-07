/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – masked secrets in role-projected reads           */
/*                                                                    */
/*  Non-admin reads of plugin configurations, proxies and upstreams   */
/*  put a redaction placeholder where a stored secret is withheld.    */
/*  Ferrum Edge (ferrum-edge#5925) refuses with `400` a POST or PUT   */
/*  that writes one of those placeholders back at a site the caller's */
/*  own read masks, and names each site by JSON pointer. This module  */
/*  recognises the placeholders exactly as Edge does, so an editor    */
/*  seeded from a masked read can say which fields need a real value  */
/*  before anything is sent.                                          */
/*                                                                    */
/*  It imports nothing, so `scripts/gateway-contract-smoke.mjs` can   */
/*  load it directly.                                                 */
/* ------------------------------------------------------------------ */

/** Edge's `REDACTED_PLACEHOLDER`: a wholesale-withheld value. */
export const REDACTED_PLACEHOLDER = "[REDACTED]";
/** Edge's `REDACTED_USERINFO_PLACEHOLDER`: `user:pass@` becomes `redacted@`. */
export const REDACTED_USERINFO_PLACEHOLDER = "redacted";
/** Edge's `REDACTED_PATH_PLACEHOLDER`, the whole path of a projected endpoint URL. */
export const REDACTED_PATH_PLACEHOLDER = "[REDACTED_PATH]";
/** Edge's `REDACTED_QUERY_PLACEHOLDER`, the whole query of a projected URL. */
export const REDACTED_QUERY_PLACEHOLDER = "[REDACTED_QUERY]";
/** Edge's `REDACTED_FRAGMENT_PLACEHOLDER`, the whole fragment of a projected URL. */
export const REDACTED_FRAGMENT_PLACEHOLDER = "[REDACTED_FRAGMENT]";

/** The upstream Consul ACL token an `operator` read masks (`UPSTREAM_CONSUL_TOKEN_POINTER`). */
export const UPSTREAM_CONSUL_TOKEN_POINTER = "/service_discovery/consul/token";

/** Every plugin configuration site Edge's projection masks lies under `config`. */
export const PLUGIN_CONFIG_POINTER = "/config";

/** Shown beside every field that still holds a placeholder. */
export const MASKED_FIELD_NOTICE =
  "Hidden from your role: re-enter it, or clear it (clearing deletes the stored secret).";

/**
 * Whether `value` is a redaction placeholder: Edge's `is_redaction_placeholder`
 * (`src/admin/plugin_config_projection.rs` at v0.9.9), comparison for
 * comparison. Every check is exact against a placeholder constant, so a value
 * that merely resembles one is not matched:
 *
 * - the string is exactly `[REDACTED]`;
 * - or it parses as an absolute URL whose username is exactly `redacted` with
 *   no password, whose whole path is `/[REDACTED_PATH]`, whose whole query is
 *   `[REDACTED_QUERY]`, or whose whole fragment is `[REDACTED_FRAGMENT]`.
 *
 * Edge parses with the WHATWG-conformant `url` crate; `URL` here is the same
 * standard. An empty password is not serialized by either, so Edge's
 * `password().is_none()` is `password === ""`. Only strings qualify.
 */
export function isRedactionPlaceholder(value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (value === REDACTED_PLACEHOLDER) return true;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    (parsed.username === REDACTED_USERINFO_PLACEHOLDER && parsed.password === "") ||
    parsed.pathname === `/${REDACTED_PATH_PLACEHOLDER}` ||
    parsed.search === `?${REDACTED_QUERY_PLACEHOLDER}` ||
    parsed.hash === `#${REDACTED_FRAGMENT_PLACEHOLDER}`
  );
}

/* ---------- Edge's name floor for plugin config keys ---------- */
// Kept here, import-free, so the gateway contract can load it; the failed-write
// redaction (`secretRedaction.ts`) uses the same functions.

const KEY_SEPARATORS_PATTERN = /[-._]/g;
const KEY_WORD_PATTERN = /[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z0-9]+|[A-Z0-9]+/g;
const TILDES_PATTERN = /~/g;
const SLASHES_PATTERN = /\//g;
const ESCAPED_SLASH_PATTERN = /~1/g;
const ESCAPED_TILDE_PATTERN = /~0/g;
const ARRAY_INDEX_PATTERN = /^(0|[1-9]\d*)$/;

/** Edge's `normalize_config_key`: case and `-`, `.`, `_` do not distinguish keys. */
export function normalizeConfigKey(key: string): string {
  return key.replace(KEY_SEPARATORS_PATTERN, "").toLowerCase();
}

/** Edge's `DEFAULT_SENSITIVE_METADATA_KEYS`, matched as case-insensitive substrings. */
const SENSITIVE_METADATA_SUBSTRINGS = [
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-csrf-token",
  "cache_request_headers_snapshot",
  "grpc_web_shadowed_trailers",
  "claim_header.",
  "bearer",
  "password",
  "secret",
  "last_event_id",
  "last-event-id",
];

/** The substrings Edge's `is_sensitive_plugin_config_key` matches on a normalized key. */
const SENSITIVE_NORMALIZED_SUBSTRINGS = [
  "integritykey",
  "apikey",
  "accesskey",
  "functionkey",
  "clientsecret",
  "credential",
  "privatekey",
  "serviceaccountjson",
  "webhook",
];

/** A key's words, split at delimiters and case changes (`APIKey` → `API`, `Key`). */
function keySegments(key: string): string[] {
  return key.match(KEY_WORD_PATTERN) ?? [];
}

/**
 * Edge's name floor for a plugin `config` key (`is_sensitive_plugin_config_key`
 * over `is_sensitive_metadata_key`), without the operator's
 * `FERRUM_LOG_REDACT_METADATA_KEYS` extras, which Foundry cannot see.
 */
export function isEdgeSensitiveConfigKey(key: string): boolean {
  const lower = key.toLowerCase();
  const segments = keySegments(key).map((segment) => segment.toLowerCase());
  const normalized = normalizeConfigKey(key);
  return (
    // Internal-only metadata keys, which Edge also treats as sensitive.
    lower.startsWith("mesh.metrics.") ||
    lower === "grpc_web.request_trailers" ||
    (key.startsWith("_") && segments[0] === "dedup") ||
    SENSITIVE_METADATA_SUBSTRINGS.some((needle) => lower.includes(needle)) ||
    segments.includes("token") ||
    segments.includes("apikey") ||
    (segments.includes("api") && segments.includes("key")) ||
    normalized === "key" ||
    SENSITIVE_NORMALIZED_SUBSTRINGS.some((needle) => normalized.includes(needle))
  );
}

/** One RFC 6901 reference token, escaped as Edge's `push_json_pointer_segment` does. */
export function pointerSegment(key: string): string {
  return key.replace(TILDES_PATTERN, "~0").replace(SLASHES_PATTERN, "~1");
}

function unescapeSegment(segment: string): string {
  return segment.replace(ESCAPED_SLASH_PATTERN, "/").replace(ESCAPED_TILDE_PATTERN, "~");
}

/**
 * The JSON pointer of every value under `value` that is a placeholder, in
 * document order, each prefixed with `base`. Object keys are never values.
 */
export function placeholderPointers(value: unknown, base = ""): string[] {
  if (isRedactionPlaceholder(value)) return [base];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => placeholderPointers(item, `${base}/${index}`));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
      placeholderPointers(item, `${base}/${pointerSegment(key)}`),
    );
  }
  return [];
}

/**
 * Placeholder sites in a plugin `config`, as pointers into the plugin body.
 *
 * Edge's projection only ever touches `config`. Which sites in it are masked
 * depends on the plugin's schema rules, a name floor, and a URL userinfo sweep;
 * this reports every placeholder in `config` rather than a second copy of that
 * classification. A value there that is exactly a placeholder constant came
 * from a masked read, or is one Edge treats as a placeholder anyway.
 */
export function pluginConfigPlaceholderPointers(config: unknown): string[] {
  return placeholderPointers(config, PLUGIN_CONFIG_POINTER);
}

/** `service_discovery.consul.token` of an upstream-shaped body, if any. */
function consulToken(upstream: unknown): unknown {
  const discovery = isObject(upstream) ? upstream.service_discovery : undefined;
  const consul = isObject(discovery) ? discovery.consul : undefined;
  return isObject(consul) ? consul.token : undefined;
}

/**
 * Placeholder sites in an upstream, in the order Edge reports them: the
 * Consul ACL token (any placeholder form, since a non-admin read always masks
 * a set token), then every other exact `[REDACTED]` string, which is where a
 * non-admin read withholds stored TLS private-key material
 * (`exactPlaceholderPointers`).
 */
export function upstreamPlaceholderPointers(upstream: unknown): string[] {
  const rest = exactPlaceholderPointers(upstream).filter(
    (pointer) => pointer !== UPSTREAM_CONSUL_TOKEN_POINTER,
  );
  return isRedactionPlaceholder(consulToken(upstream))
    ? [UPSTREAM_CONSUL_TOKEN_POINTER, ...rest]
    : rest;
}

/** Whether `value` is the placeholder a field seeded from a read shows to `role`, and Edge refuses back. */
export function isMaskedForRole(value: unknown, role: string | null | undefined): boolean {
  return role !== "admin" && value === REDACTED_PLACEHOLDER;
}

/**
 * The JSON pointer of every string under `value` that is exactly
 * `[REDACTED]`, in document order, each prefixed with `base`.
 *
 * Edge main (ferrum-edge#7060) withholds stored backend TLS private-key
 * material from every non-admin proxy and upstream read: inline PEM at
 * `backend_tls_client_key_path`, `port_overrides.<port>.tls.client_key_path`,
 * `subsets[].traffic_policy.tls.private_key`, and a private-key block in any
 * other field. To find an echoed placeholder whatever field it was withheld
 * from, its projection routes the exact `[REDACTED]` at every string site, so
 * a non-admin write that carries it anywhere in the body is refused with 400.
 */
export function exactPlaceholderPointers(value: unknown, base = ""): string[] {
  if (value === REDACTED_PLACEHOLDER) return [base];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => exactPlaceholderPointers(item, `${base}/${index}`));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
      exactPlaceholderPointers(item, `${base}/${pointerSegment(key)}`),
    );
  }
  return [];
}

/**
 * Placeholder sites in a proxy body: every exact `[REDACTED]` string
 * (`exactPlaceholderPointers`), which a non-admin read shows in place of
 * stored TLS private-key material.
 */
export function proxyPlaceholderPointers(proxy: unknown): string[] {
  return exactPlaceholderPointers(proxy);
}

/**
 * `value` with the member `pointer` names removed: a key is deleted, an array
 * element spliced out. Omitting a field is how a full-replacement `PUT` clears
 * it. Nothing is mutated; an unresolvable pointer returns `value` unchanged,
 * and the empty pointer (the whole document) returns `undefined`.
 */
export function removeAtPointer(value: unknown, pointer: string): unknown {
  if (pointer === "") return undefined;
  if (!pointer.startsWith("/")) return value;
  const segments = pointer.split("/").slice(1).map(unescapeSegment);

  const remove = (node: unknown, depth: number): unknown => {
    const segment = segments[depth];
    const last = depth === segments.length - 1;
    if (Array.isArray(node)) {
      const position = Number(segment);
      if (!ARRAY_INDEX_PATTERN.test(segment) || position >= node.length) return node;
      const copy = [...node];
      if (last) copy.splice(position, 1);
      else copy[position] = remove(copy[position], depth + 1);
      return copy;
    }
    if (node !== null && typeof node === "object") {
      if (!Object.prototype.hasOwnProperty.call(node, segment)) return node;
      const copy = { ...(node as Record<string, unknown>) };
      if (last) delete copy[segment];
      else copy[segment] = remove(copy[segment], depth + 1);
      return copy;
    }
    return node;
  };
  return remove(value, 0);
}

/**
 * A write Foundry refused before sending, because the body it would have to
 * send carries a placeholder Edge would refuse (or store in place of the
 * secret). `pointers` name the sites; no value is ever included.
 */
export class MaskedSecretWriteError extends Error {
  readonly pointers: readonly string[];

  constructor(message: string, pointers: readonly string[]) {
    super(message);
    this.name = "MaskedSecretWriteError";
    this.pointers = pointers;
  }
}

/** A masked-placeholder refusal, from Edge's `400` or from Foundry itself. */
export interface MaskedPlaceholderRefusal {
  /** The JSON pointers exactly as reported (Edge lists at most 16, then "…and N more"). */
  readonly pointers: readonly string[];
  /** The role Edge names, when the refusal came from Edge. */
  readonly role: string | null;
  /** True when Foundry refused before sending anything. */
  readonly local: boolean;
}

// Edge's `masked_placeholder_message`: "<Resource> field(s) <p1>, <p2> carry
// the redaction placeholder that '<role>' reads return in place of ...".
const EDGE_REFUSAL =
  /field\(s\) (.+?) carry the redaction placeholder that '([^']*)' reads return/s;

/**
 * Parse Edge's masked-placeholder `400` message, or `null` for any other text.
 *
 * Edge joins the pointers with `", "` and escapes only `~` and `/` in them
 * (RFC 6901), so a config key that itself contains `", "` is split into two
 * entries here. The message carries no other delimiter to recover it by; the
 * pieces are still shown verbatim and together still name the field.
 */
export function parseMaskedPlaceholderMessage(message: string): MaskedPlaceholderRefusal | null {
  const match = EDGE_REFUSAL.exec(message);
  if (!match) return null;
  return { pointers: match[1].split(", "), role: match[2], local: false };
}

function errorText(data: unknown): string {
  if (typeof data === "string") {
    try {
      return errorText(JSON.parse(data) as unknown);
    } catch {
      return data;
    }
  }
  if (data !== null && typeof data === "object") {
    const error = (data as { error?: unknown }).error;
    if (typeof error === "string") return error;
  }
  return "";
}

/**
 * The masked-placeholder refusal behind `error`, following `cause` (a
 * membership plan wraps the plugin write's failure), or `null`. Only a `400`
 * whose body is Edge's refusal qualifies; the pointers are reported as Edge
 * wrote them, and carry no value.
 */
export function maskedPlaceholderRefusal(error: unknown): MaskedPlaceholderRefusal | null {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current instanceof MaskedSecretWriteError) {
      return { pointers: current.pointers, role: null, local: true };
    }
    const status = (current as { response?: { status?: unknown } }).response?.status;
    if (status === 400) {
      const refusal = parseMaskedPlaceholderMessage(
        errorText((current as { data?: unknown }).data),
      );
      if (refusal) return refusal;
    }
    current = current.cause;
  }
  return null;
}

/* ---------- Where Edge refuses a placeholder ---------- */

/**
 * One rule of Edge's plugin sensitivity table (`SensitivityRule`). The
 * sensitivities are `Sensitivity` in `pluginSensitivity.ts`, repeated here so
 * this module stays import-free.
 */
export interface ProjectionRule {
  readonly path: readonly string[];
  readonly sensitivity:
    | "secret"
    | "endpoint"
    | "redis"
    | "kafka"
    | "certificate"
    | "private-key"
    | "endpoint-path";
}

/* ---------- Edge's TLS-material classification ---------- */

const PEM_BANNER = "-----BEGIN";

/** Rust's `char::is_control`: Unicode category Cc (U+0000–U+001F, U+007F–U+009F). */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * Edge's `contains_inline_private_key`: a PEM opening line whose label names
 * a private key (`PRIVATE KEY`, `RSA PRIVATE KEY`, `ENCRYPTED PRIVATE KEY`, …),
 * compared case-insensitively. Certificates and public keys do not match.
 */
export function containsInlinePrivateKey(value: string): boolean {
  const normalized = value.toUpperCase();
  let start = normalized.indexOf(PEM_BANNER);
  while (start !== -1) {
    const after = normalized.slice(start + PEM_BANNER.length);
    const end = after.indexOf("-----");
    if ((end === -1 ? after : after.slice(0, end)).includes("PRIVATE KEY")) return true;
    start = normalized.indexOf(PEM_BANNER, start + PEM_BANNER.length);
  }
  return false;
}

/** How a field name classifies the TLS source it holds (Edge's `TlsMaterialField`). */
export type TlsMaterialField = "private-key" | "public";

/**
 * Edge's `tls_material_field`: the TLS slots reachable from a serialized
 * proxy, upstream, or plugin config, matched by name wherever they occur.
 */
export function tlsMaterialField(name: string): TlsMaterialField | null {
  switch (name) {
    case "backend_tls_client_key_path":
    case "client_key_path":
    case "private_key":
      return "private-key";
    case "backend_tls_client_cert_path":
    case "backend_tls_server_ca_cert_path":
    case "client_cert_path":
    case "server_ca_cert_path":
    case "client_certificate":
    case "ca_certificates":
      return "public";
    default:
      return null;
  }
}

/**
 * Edge's `tls_material_withheld`: whether a non-admin read withholds a stored
 * string as TLS private-key material. A PEM private-key block is withheld in
 * any field. At a TLS field the exact `[REDACTED]` is reported too, so an
 * echoed write is found; a certificate field is otherwise public, and a
 * private-key field also withholds any PEM armour or control character, which
 * no path or reference contains.
 */
export function tlsMaterialWithheld(value: string, field: TlsMaterialField | null): boolean {
  if (containsInlinePrivateKey(value)) return true;
  if (field === null) return false;
  if (value === REDACTED_PLACEHOLDER) return true;
  if (field === "public") return false;
  return value.toUpperCase().includes(PEM_BANNER) || hasControlCharacter(value);
}

/** Edge's `tls_source_withheld`: a schema-declared TLS source; a non-string fails closed. */
export function tlsSourceWithheld(value: unknown, field: TlsMaterialField): boolean {
  return typeof value !== "string" || tlsMaterialWithheld(value, field);
}

type Container = Record<string, unknown> | unknown[];

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function memberOf(holder: Container, key: string | number): unknown {
  return (holder as Record<string | number, unknown>)[key];
}

/** Edge's `url_without_userinfo` precondition: a URL with a username or password. */
function carriesUserinfo(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.username !== "" || parsed.password !== "";
  } catch {
    return false;
  }
}

/**
 * The sites in a plugin `config` where Edge's non-admin projection
 * (`project_plugin_config_with` at v0.9.9) renders a value and the value sent
 * is a placeholder: the pointers its `PlaceholderSiteRecorder` would report,
 * in the order it reports them.
 *
 * The projection is replayed layer by layer over a copy, as Edge runs it, so
 * a later layer sees what an earlier one rendered: the plugin's schema
 * `rules`, then the name floor (`isEdgeSensitiveConfigKey`, without the
 * deployment's `FERRUM_LOG_REDACT_METADATA_KEYS` extras, which Foundry cannot
 * see), then the URL-userinfo sweep, then the TLS-material layer
 * (ferrum-edge#7054). Only a site's first visit counts. A
 * container a rule renders wholesale is a site of its own; what was inside it
 * is not.
 *
 * The TLS-material layer routes the exact `[REDACTED]` through the recorder at
 * every string site, so Edge refuses a non-admin plugin-config write that
 * carries it anywhere, as it does for proxies and upstreams
 * (ferrum-edge#7060). A
 * URL-shaped placeholder outside a masked field is still not a site.
 *
 * `rules` is `undefined` for a plugin the table does not name. That may be a
 * built-in added after Foundry's copy of the table, whose rules Foundry cannot
 * know, so every placeholder in its config counts.
 *
 * The application passes Foundry's CI-checked table
 * (`pluginConfigRefusedSites` in `maskedSecretSites.ts`); the gateway contract
 * loads this import-free module directly to compare it with Edge's answer.
 * `refusedPlaceholderSiteKinds` returns the same sites, each with the kind of
 * layer that recorded it.
 */
export function refusedPlaceholderSites(
  rules: readonly ProjectionRule[] | undefined,
  kafkaSafeProperties: ReadonlySet<string>,
  config: unknown,
): string[] {
  return refusedPlaceholderSiteKinds(rules, kafkaSafeProperties, config).map(
    (site) => site.pointer,
  );
}

/**
 * Why Edge refuses a placeholder at a site, which decides what an editor may
 * offer for it:
 *
 * - `masked`: the read withholds the field as a secret (a schema rule, the name
 *   floor, the URL-userinfo sweep, or a plugin Foundry has no rules for).
 *   Clearing it deletes that secret, which the operator may choose.
 * - `tls-source`: a certificate or private-key source the gateway loads its
 *   TLS material from (a `certificate` / `private-key` rule, or a TLS field by
 *   name). The read withholds it because it carries key material; leaving it
 *   out of a full-replacement save would remove the source the gateway uses,
 *   so it is re-entered, not cleared.
 * - `reserved`: only Edge main's reservation of the exact `[REDACTED]`
 *   (ferrum-edge#7054). The value is that literal, or key material the read
 *   withheld by content in an ordinary field; either way it is re-entered.
 */
export type RefusedSiteKind = "masked" | "tls-source" | "reserved";

export interface RefusedSite {
  readonly pointer: string;
  readonly kind: RefusedSiteKind;
}

/** `refusedPlaceholderSites` with the kind of each site, in the same order. */
export function refusedPlaceholderSiteKinds(
  rules: readonly ProjectionRule[] | undefined,
  kafkaSafeProperties: ReadonlySet<string>,
  config: unknown,
): RefusedSite[] {
  if (!rules) {
    return pluginConfigPlaceholderPointers(config).map(
      (pointer): RefusedSite => ({ pointer, kind: "masked" }),
    );
  }
  if (config === null || config === undefined) return [];

  const sites: RefusedSite[] = [];
  const visited = new Set<string>();
  const root: Record<string, unknown> = {
    config: JSON.parse(JSON.stringify(config)) as unknown,
  };

  // Every rendered form is a string, so no later layer descends below a site.
  const render = (
    holder: Container,
    key: string | number,
    pointer: string,
    kind: RefusedSiteKind = "masked",
  ) => {
    if (!visited.has(pointer)) {
      visited.add(pointer);
      if (isRedactionPlaceholder(memberOf(holder, key))) sites.push({ pointer, kind });
    }
    (holder as Record<string | number, unknown>)[key] = REDACTED_PLACEHOLDER;
  };

  const applySensitivity = (
    holder: Container,
    key: string | number,
    pointer: string,
    sensitivity: ProjectionRule["sensitivity"],
  ) => {
    const value = memberOf(holder, key);
    if (value === null || value === undefined) return;
    if (sensitivity === "kafka" && isObject(value)) {
      for (const property of Object.keys(value)) {
        if (kafkaSafeProperties.has(property.trim().toLowerCase())) continue;
        applySensitivity(value, property, `${pointer}/${pointerSegment(property)}`, "secret");
      }
      return;
    }
    // A TLS source Edge leaves visible is not rendered, so a later layer may
    // still visit it; likewise a trivial destination path.
    if (sensitivity === "certificate" && !tlsSourceWithheld(value, "public")) return;
    if (sensitivity === "private-key" && !tlsSourceWithheld(value, "private-key")) return;
    if (sensitivity === "endpoint-path" && (value === "" || value === "/")) return;
    const tlsSource = sensitivity === "certificate" || sensitivity === "private-key";
    render(holder, key, pointer, tlsSource ? "tls-source" : "masked");
  };

  const applyRule = (
    holder: Container,
    key: string | number,
    pointer: string,
    path: readonly string[],
    sensitivity: ProjectionRule["sensitivity"],
  ) => {
    if (path.length === 0) {
      applySensitivity(holder, key, pointer, sensitivity);
      return;
    }
    const [head, ...rest] = path;
    const value = memberOf(holder, key);
    if (Array.isArray(value)) {
      // `*` names each element; a named segment passes through the array.
      const next = head === "*" ? rest : path;
      value.forEach((_, index) => {
        applyRule(value, index, `${pointer}/${index}`, next, sensitivity);
      });
    } else if (isObject(value)) {
      const wanted = head === "*" ? null : normalizeConfigKey(head);
      for (const child of Object.keys(value)) {
        if (wanted !== null && normalizeConfigKey(child) !== wanted) continue;
        applyRule(value, child, `${pointer}/${pointerSegment(child)}`, rest, sensitivity);
      }
    } else if (value !== null && value !== undefined) {
      // A scalar where the rule expects a container fails closed.
      applySensitivity(holder, key, pointer, "secret");
    }
  };

  const byName = (value: unknown, pointer: string) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => byName(item, `${pointer}/${index}`));
    } else if (isObject(value)) {
      for (const child of Object.keys(value)) {
        const childPointer = `${pointer}/${pointerSegment(child)}`;
        if (isEdgeSensitiveConfigKey(child)) {
          applySensitivity(value, child, childPointer, "secret");
        } else if (normalizeConfigKey(child) === "redisurl") {
          applySensitivity(value, child, childPointer, "redis");
        } else {
          byName(value[child], childPointer);
        }
      }
    }
  };

  const sweep = (holder: Container, key: string | number, pointer: string) => {
    const value = memberOf(holder, key);
    if (Array.isArray(value)) {
      value.forEach((_, index) => sweep(value, index, `${pointer}/${index}`));
    } else if (isObject(value)) {
      for (const child of Object.keys(value)) {
        sweep(value, child, `${pointer}/${pointerSegment(child)}`);
      }
    } else if (typeof value === "string" && carriesUserinfo(value)) {
      render(holder, key, pointer);
    }
  };

  // Edge main's last layer (`withhold_tls_material`): every string that is
  // the exact placeholder, or that a read withholds as TLS private-key
  // material (classified by its field name, which array entries inherit).
  const tlsMaterial = (
    holder: Container,
    key: string | number,
    pointer: string,
    field: TlsMaterialField | null,
  ) => {
    const value = memberOf(holder, key);
    if (typeof value === "string") {
      if (value === REDACTED_PLACEHOLDER || tlsMaterialWithheld(value, field)) {
        render(holder, key, pointer, field === null ? "reserved" : "tls-source");
      }
    } else if (Array.isArray(value)) {
      value.forEach((_, index) => tlsMaterial(value, index, `${pointer}/${index}`, field));
    } else if (isObject(value)) {
      for (const child of Object.keys(value)) {
        tlsMaterial(value, child, `${pointer}/${pointerSegment(child)}`, tlsMaterialField(child));
      }
    }
  };

  if (!isObject(root.config)) {
    // No built-in accepts a scalar or array config; Edge withholds it whole.
    render(root, "config", PLUGIN_CONFIG_POINTER);
    return sites;
  }
  for (const rule of rules) {
    applyRule(root, "config", PLUGIN_CONFIG_POINTER, rule.path, rule.sensitivity);
  }
  byName(root.config, PLUGIN_CONFIG_POINTER);
  sweep(root, "config", PLUGIN_CONFIG_POINTER);
  tlsMaterial(root, "config", PLUGIN_CONFIG_POINTER, null);
  return sites;
}

const HIERARCHICAL_URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

function projectUrlForDisplay(
  value: unknown,
  kind: "endpoint" | "redis",
  marker: string,
): unknown {
  if (value === null || value === undefined || value === "") return value;
  if (typeof value !== "string") return marker;
  const trimmed = value.trim();
  if (!HIERARCHICAL_URL_SCHEME.test(trimmed)) return marker;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return marker;
  }
  if (!parsed.host) return marker;
  if (parsed.username !== "" || parsed.password !== "") {
    parsed.username = REDACTED_USERINFO_PLACEHOLDER;
    parsed.password = "";
  }
  if (kind === "endpoint" && parsed.pathname !== "" && parsed.pathname !== "/") {
    parsed.pathname = `/${marker}`;
  }
  if (parsed.search !== "") {
    parsed.search = `?${marker}`;
  }
  if (parsed.hash !== "") {
    parsed.hash = `#${marker}`;
  }
  return parsed.href;
}

function redactUserinfoForDisplay(value: string): string {
  try {
    const parsed = new URL(value);
    if (parsed.username !== "" || parsed.password !== "") {
      parsed.username = REDACTED_USERINFO_PLACEHOLDER;
      parsed.password = "";
      return parsed.href;
    }
  } catch {
    // Non-URL strings stay untouched in the sweep layer.
  }
  return value;
}

function redactUnknownConfigForDisplay(value: unknown, marker: string): unknown {
  if (value === null || value === undefined || value === "") return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknownConfigForDisplay(item, marker));
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value).map((key) => [key, redactUnknownConfigForDisplay(value[key], marker)]),
    );
  }
  return marker;
}

/**
 * Project a plugin `config` for safe display (for example, in a conflict
 * comparison), applying the same four layers Ferrum Edge applies on a
 * non-admin read: per-plugin `rules`, the name floor (`isEdgeSensitiveConfigKey`
 * and `redis_url`), the URL userinfo sweep, and the TLS private-key layer.
 *
 * When `rules` is `undefined` (an unknown or custom plugin), every non-null,
 * non-empty scalar value is replaced with `marker`, failing closed while
 * preserving keys and empty/null distinctions.
 */
export function projectPluginConfig(
  rules: readonly ProjectionRule[] | undefined,
  kafkaSafeProperties: ReadonlySet<string>,
  config: unknown,
  marker = REDACTED_PLACEHOLDER,
): unknown {
  if (config === null || config === undefined || config === "") return config;
  if (!rules) return redactUnknownConfigForDisplay(config, marker);
  if (!isObject(config)) return marker;

  const root: Record<string, unknown> = {
    config: JSON.parse(JSON.stringify(config)) as unknown,
  };

  const applySensitivity = (
    holder: Container,
    key: string | number,
    sensitivity: ProjectionRule["sensitivity"],
  ) => {
    const value = memberOf(holder, key);
    if (value === null || value === undefined || value === "") return;
    if (sensitivity === "kafka") {
      if (isObject(value)) {
        for (const property of Object.keys(value)) {
          if (kafkaSafeProperties.has(property.trim().toLowerCase())) continue;
          applySensitivity(value, property, "secret");
        }
      } else {
        (holder as Record<string | number, unknown>)[key] = marker;
      }
      return;
    }
    if (sensitivity === "endpoint" || sensitivity === "redis") {
      (holder as Record<string | number, unknown>)[key] = projectUrlForDisplay(
        value,
        sensitivity,
        marker,
      );
      return;
    }
    if (sensitivity === "certificate") {
      if (tlsSourceWithheld(value, "public")) {
        (holder as Record<string | number, unknown>)[key] = marker;
      }
      return;
    }
    if (sensitivity === "private-key") {
      if (tlsSourceWithheld(value, "private-key")) {
        (holder as Record<string | number, unknown>)[key] = marker;
      }
      return;
    }
    if (sensitivity === "endpoint-path") {
      if (value !== "/") {
        (holder as Record<string | number, unknown>)[key] = marker;
      }
      return;
    }
    (holder as Record<string | number, unknown>)[key] = marker;
  };

  const applyRule = (
    holder: Container,
    key: string | number,
    path: readonly string[],
    sensitivity: ProjectionRule["sensitivity"],
  ) => {
    if (path.length === 0) {
      applySensitivity(holder, key, sensitivity);
      return;
    }
    const [head, ...rest] = path;
    const value = memberOf(holder, key);
    if (Array.isArray(value)) {
      const next = head === "*" ? rest : path;
      value.forEach((_, index) => applyRule(value, index, next, sensitivity));
    } else if (isObject(value)) {
      const wanted = head === "*" ? null : normalizeConfigKey(head);
      for (const child of Object.keys(value)) {
        if (wanted !== null && normalizeConfigKey(child) !== wanted) continue;
        applyRule(value, child, rest, sensitivity);
      }
    } else if (value !== null && value !== undefined && value !== "") {
      applySensitivity(holder, key, "secret");
    }
  };

  const byName = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach((item) => byName(item));
    } else if (isObject(value)) {
      for (const child of Object.keys(value)) {
        if (isEdgeSensitiveConfigKey(child)) {
          applySensitivity(value, child, "secret");
        } else if (normalizeConfigKey(child) === "redisurl") {
          applySensitivity(value, child, "redis");
        } else {
          byName(value[child]);
        }
      }
    }
  };

  const sweep = (holder: Container, key: string | number) => {
    const value = memberOf(holder, key);
    if (Array.isArray(value)) {
      value.forEach((_, index) => sweep(value, index));
    } else if (isObject(value)) {
      for (const child of Object.keys(value)) {
        sweep(value, child);
      }
    } else if (typeof value === "string" && carriesUserinfo(value)) {
      (holder as Record<string | number, unknown>)[key] = redactUserinfoForDisplay(value);
    }
  };

  const tlsMaterial = (
    holder: Container,
    key: string | number,
    field: TlsMaterialField | null,
  ) => {
    const value = memberOf(holder, key);
    if (typeof value === "string") {
      if (value !== marker && tlsMaterialWithheld(value, field)) {
        (holder as Record<string | number, unknown>)[key] = marker;
      }
    } else if (Array.isArray(value)) {
      value.forEach((_, index) => tlsMaterial(value, index, field));
    } else if (isObject(value)) {
      for (const child of Object.keys(value)) {
        tlsMaterial(value, child, tlsMaterialField(child));
      }
    }
  };

  for (const rule of rules) {
    applyRule(root, "config", rule.path, rule.sensitivity);
  }
  byName(root.config);
  sweep(root, "config");
  tlsMaterial(root, "config", null);
  return root.config;
}
