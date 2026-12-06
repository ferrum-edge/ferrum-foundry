import { isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import { loadCaBundle } from './ca.js';
import { parseCidr } from './cidr.js';
import { GATEWAY_TARGET_HEADER } from './gateway-target.js';
import { isLoopbackAdminOrigin, mayCarrySecret } from '../shared/admin-origin.js';
import { isNamespaceName } from '../shared/namespace.js';
import { isPlaceholderSecret, isPublishedDevelopmentSecret } from '../shared/published-secrets.js';
import {
  DEFAULT_RESPONSE_TIMEOUT,
  DEFAULT_UPLOAD_TIMEOUT,
  DEFAULT_WRITE_TIMEOUT,
} from './waitBudget.js';

const INTEGER_PATTERN = /^-?\d+$/;

export type GatewayRole = 'viewer' | 'operator' | 'admin';
export type AuthMode = 'static' | 'trusted-proxy';

export interface Config {
  adminUrl: string;
  initialAdminOrigin: string;
  adminAllowedOrigins: string[];
  adminAllowedCidrs: string[];
  /**
   * Every admin origin must use https unless it is a literal loopback address.
   * True under `NODE_ENV=production` unless `FERRUM_ALLOW_INSECURE_ADMIN_HTTP`
   * explicitly permits plaintext to another host.
   */
  requireSecureAdminOrigin: boolean;
  jwtSecret: string;
  jwtIssuer: string;
  jwtTtl: number;
  jwtMaxTtl: number;
  jwtRole: GatewayRole;
  jwtAudience: string | string[] | undefined;
  jwtNamespaces: string[] | undefined;
  tlsCaPath: string | undefined;
  tlsCaRoot: string | undefined;
  tlsVerify: boolean;
  connectTimeout: number;
  readTimeout: number;
  writeTimeout: number;
  uploadTimeout: number;
  port: number;
  bindAddress: string;
  shutdownTimeout: number;
  maxLargeUploads: number;
  maxActiveUploads: number;
  /** The share of `maxActiveUploads` one authenticated subject may hold. */
  maxUploadsPerPrincipal: number;
  /** The share of `maxLargeUploads` one authenticated subject may hold. */
  maxLargeUploadsPerPrincipal: number;
  /** Concurrent long-running reads (apply-status waits, backups, scoped namespace lists). */
  maxActiveLongReads: number;
  /** The share of `maxActiveLongReads` one authenticated subject may hold. */
  maxLongReadsPerPrincipal: number;
  /** Upstream pages a scoped namespace list may read before it reports unavailable. */
  namespaceScanMaxPages: number;
  /**
   * Connections the proxy dispatcher may open to the admin API. Requests past
   * it wait (within their own deadlines) for a free connection.
   */
  gatewayMaxConnections: number;
  allowRuntimeSettings: boolean;
  authMode: AuthMode;
  bffAuthToken: string | undefined;
  sessionTtl: number;
  /** Failed static logins or proxy proofs from one address that lock it out; 0 disables. */
  authMaxFailures: number;
  /** First lockout in seconds; each further one doubles, up to an hour. */
  authLockoutSeconds: number;
  trustedProxySecret: string | undefined;
  trustedProxyUserHeader: string;
  trustedProxyRoleHeader: string;
  trustedProxyNamespacesHeader: string;
  authLoginUrl: string | undefined;
  authLogoutUrl: string | undefined;
  secureCookies: boolean;
  enableHsts: boolean;
  /**
   * Foundry roles whose sessions may resolve Edge diagnostic references
   * (`FERRUM_DIAGNOSTICS_ROLES`). Empty by default: Edge's
   * `diagnostics:read` scope is never implied by a role, admin included.
   */
  diagnosticsRoles: GatewayRole[];
}

export interface RuntimeConfig {
  adminUrl: string;
  jwtIssuer: string;
  jwtTtl: number;
  jwtRole: GatewayRole;
  jwtAudience: string | string[] | undefined;
  jwtNamespaces: string[] | undefined;
  tlsCaPath: string | undefined;
  tlsVerify: boolean;
  connectTimeout: number;
  readTimeout: number;
  writeTimeout: number;
}

export interface PublicRuntimeConfig extends Omit<RuntimeConfig, 'tlsCaPath' | 'jwtNamespaces'> {
  /** Exact grants, or `['*']` for the explicit every-namespace grant. */
  jwtNamespaces: string[];
  authMode: AuthMode;
  tlsCaConfigured: boolean;
  runtimeSettingsEnabled: boolean;
}

const MIN_SECRET_LENGTH = 32;
/**
 * Gateway connections kept free of the two fail-fast pools, so ordinary reads
 * still reach the gateway while every long read and upload is in flight.
 */
export const MIN_GATEWAY_CONNECTION_HEADROOM = 16;
const DEFAULT_GATEWAY_CONNECTION_HEADROOM = 64;
/** The only spelling of a grant for every namespace. */
export const NAMESPACE_WILDCARD = '*';
const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** The fixed header carrying the trusted-proxy proof secret. */
export const TRUSTED_PROXY_SECRET_HEADER = 'x-ferrum-auth-secret';
/**
 * Header names an identity assertion may never reuse: hop-by-hop and
 * connection-management headers, credentials and cookies, the request framing
 * the BFF forwards, and the BFF's own control headers. Reusing one would make a
 * single wire header mean two different things.
 */
export const RESERVED_IDENTITY_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'authorization',
  'connection',
  'content-length',
  'content-type',
  'cookie',
  'forwarded',
  'host',
  'if-match',
  'if-none-match',
  'keep-alive',
  'origin',
  'prefer',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'range',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'www-authenticate',
  'x-csrf-token',
  'x-ferrum-namespace',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  GATEWAY_TARGET_HEADER,
]);

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Required environment variable ${name} is not set`);
  return value;
}

/**
 * An opaque key another service must match byte for byte. Ferrum Edge reads
 * `FERRUM_ADMIN_JWT_SECRET` verbatim, so trimming here would sign with a
 * different key than the gateway verifies with. A blank value is still unset.
 */
function requireExactEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Required environment variable ${name} is not set`);
  }
  return value;
}

function optionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

function parseBoolean(name: string, fallback: boolean): boolean {
  const raw = optionalEnv(name);
  if (raw === undefined) return fallback;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`${name} must be either true or false`);
}

function parseInteger(
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = optionalEnv(name);
  if (raw === undefined) return fallback;
  if (!INTEGER_PATTERN.test(raw)) throw new Error(`${name} must be an integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function parseRole(value: string, name: string): GatewayRole {
  if (value === 'viewer' || value === 'operator' || value === 'admin') return value;
  throw new Error(`${name} must be viewer, operator, or admin`);
}

function parseDiagnosticsRoles(): GatewayRole[] {
  const values = parseList(optionalEnv('FERRUM_DIAGNOSTICS_ROLES')) ?? [];
  return values.map((value) => parseRole(value, 'FERRUM_DIAGNOSTICS_ROLES entries'));
}

function parseList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const values = [...new Set(value.split(',').map((entry) => entry.trim()).filter(Boolean))];
  return values.length > 0 ? values : undefined;
}

function parseAudience(value: string | undefined): string | string[] | undefined {
  const values = parseList(value);
  if (!values) return undefined;
  return values.length === 1 ? values[0] : values;
}

/**
 * Parse a present namespace grant setting. Entries are trimmed and empty ones
 * dropped (`a,,b` is `a,b`), but a value with no entry left — empty, comma-only,
 * or whitespace-only — is invalid configuration rather than an absent
 * restriction. Every remaining entry must be an exact name, or the list is the
 * lone wildcard, which grants every namespace and is returned as `undefined`
 * so the JWT `ns` claim is omitted.
 */
function parseNamespaceGrants(entries: readonly string[], name: string): string[] | undefined {
  const values = [...new Set(entries.map((entry) => entry.trim()).filter((entry) => entry !== ''))];
  if (values.length === 0) {
    throw new Error(`${name} must list at least one namespace, or ${NAMESPACE_WILDCARD} for every namespace`);
  }
  if (values.includes(NAMESPACE_WILDCARD)) {
    if (values.length === 1) return undefined;
    throw new Error(`${name} must not combine ${NAMESPACE_WILDCARD} with namespace names`);
  }
  for (const namespace of values) {
    if (!isNamespaceName(namespace)) {
      throw new Error(`${name} contains an invalid namespace`);
    }
  }
  return values;
}

function parseEnvNamespaceGrants(authMode: AuthMode): string[] | undefined {
  const name = 'FERRUM_JWT_NAMESPACES';
  // Presence is read before trimming: a set-but-empty value is a malformed
  // restriction, never the same as leaving the variable unset.
  const raw = process.env[name];
  if (raw === undefined) {
    // The static principal's scope is always a deliberate choice, so an unset
    // value never grants every namespace. Trusted-proxy grants come from the
    // identity proxy; there this only scopes the readiness probe, which reads
    // fleet-global endpoints.
    if (authMode === 'static') {
      throw new Error(
        `${name} is required in static authentication mode (FERRUM_AUTH_MODE=static, the default); set it to namespace names, or ${NAMESPACE_WILDCARD} for every namespace`,
      );
    }
    return undefined;
  }
  return parseNamespaceGrants(raw.split(','), name);
}

export function normalizeAdminUrl(value: string, name = 'FERRUM_ADMIN_URL'): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid absolute URL`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${name} must use http or https`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${name} must not contain credentials`);
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error(`${name} must be an origin without a path, query, or fragment`);
  }
  return parsed.origin;
}

/**
 * True when an admin origin may carry a bearer token: over TLS, or in
 * plaintext only to this machine. Loopback is exact `localhost`, an IPv4
 * literal in `127.0.0.0/8`, or `::1`; a hostname is never judged by its
 * spelling, so `127.0.0.1.example` is remote.
 */
export function isSecureAdminOrigin(origin: string): boolean {
  return mayCarrySecret(origin);
}

function assertSecureAdminOrigin(origin: string, name: string, required: boolean): string {
  if (required && !isSecureAdminOrigin(origin)) {
    throw new Error(
      `${name} must use https unless it is a loopback address (127.0.0.0/8, ::1, or localhost): `
      + 'plaintext would expose signed admin tokens. FERRUM_ALLOW_INSECURE_ADMIN_HTTP=true '
      + 'permits it for a disposable, isolated development stack only',
    );
  }
  return origin;
}

function assertTlsVerification(origin: string, tlsVerify: boolean, required: boolean): void {
  if (required && !tlsVerify && !isLoopbackAdminOrigin(origin)) {
    throw new Error(
      'FERRUM_TLS_VERIFY must be true in production for a non-loopback admin URL; '
      + 'FERRUM_ALLOW_INSECURE_ADMIN_HTTP=true permits it only for a disposable, isolated development stack',
    );
  }
}

function parseOrigins(value: string | undefined, requireSecure: boolean): string[] {
  const name = 'FERRUM_ADMIN_ALLOWED_ORIGINS';
  return (parseList(value) ?? []).map((entry) => (
    assertSecureAdminOrigin(normalizeAdminUrl(entry, name), name, requireSecure)
  ));
}

function parseCidrs(value: string | undefined): string[] {
  const cidrs = parseList(value) ?? [];
  for (const cidr of cidrs) parseCidr(cidr);
  return cidrs;
}

function parseBindAddress(value: string | undefined, isProduction: boolean): string {
  // Outside production (`npm run dev`, or `npm start` without NODE_ENV) the BFF
  // accepts the development sign-in token, so it listens on loopback only
  // (`localhost`: Fastify binds both 127.0.0.1 and ::1), like Vite's
  // VITE_DEV_HOST default. Any other interface is an explicit opt-in. The
  // container image runs with NODE_ENV=production and keeps 0.0.0.0.
  const address = value ?? (isProduction ? '0.0.0.0' : 'localhost');
  // A literal address (or the loopback alias) keeps the listening interface an
  // explicit deployment decision instead of an implicit all-interfaces bind.
  if (address === 'localhost' || isIP(address) !== 0) return address;
  throw new Error('FERRUM_BIND_ADDRESS must be an IP address or localhost');
}

/** Minimum length in UTF-8 bytes, the unit Ferrum Edge measures its admin JWT secret in. */
function validateSigningKey(value: string, name: string): string {
  if (Buffer.byteLength(value, 'utf8') < MIN_SECRET_LENGTH) {
    throw new Error(`${name} must be at least ${MIN_SECRET_LENGTH} bytes`);
  }
  return value;
}

function validateSecret(value: string, name: string): string {
  if (value.length < MIN_SECRET_LENGTH) {
    throw new Error(`${name} must be at least ${MIN_SECRET_LENGTH} characters`);
  }
  return value;
}

/**
 * Refuse a secret Foundry itself published (GHSA-hpqf-v945-35qp). The
 * `.env.example` placeholder is refused in every mode: no workflow needs it,
 * and an unedited copy that reaches Ferrum Edge as `FERRUM_ADMIN_JWT_SECRET`
 * lets anyone mint admin tokens. The development example values printed in
 * the contributor instructions are refused under `NODE_ENV=production`, the
 * same boundary that refuses static auth and plaintext admin origins. The
 * message never includes the value.
 */
function refusePublishedSecret(value: string, name: string, isProduction: boolean): string {
  if (isPlaceholderSecret(value)) {
    throw new Error(
      `${name} is still the placeholder from deploy/starter/.env.example; `
      + 'generate a real secret (openssl rand -base64 48)',
    );
  }
  if (isProduction && isPublishedDevelopmentSecret(value)) {
    throw new Error(
      `${name} is a published development example value and is refused in production; `
      + 'generate a real secret (openssl rand -base64 48)',
    );
  }
  return value;
}

function validateHeaderName(value: string, name: string): string {
  const normalized = value.toLowerCase();
  if (!HEADER_NAME_PATTERN.test(normalized)) throw new Error(`${name} is not a valid HTTP header name`);
  if (RESERVED_IDENTITY_HEADERS.has(normalized)) {
    throw new Error(`${name} must not be ${normalized}, which the BFF or HTTP reserves`);
  }
  return normalized;
}

interface TrustedProxyHeaders {
  trustedProxyUserHeader: string;
  trustedProxyRoleHeader: string;
  trustedProxyNamespacesHeader: string;
}

/**
 * Each identity assertion needs its own wire header. Two settings naming the
 * same header (after case folding) would let one value be read as both, for
 * example a namespace grant as a role, or the proof secret as the actor.
 */
function parseTrustedProxyHeaders(): TrustedProxyHeaders {
  const configured = [
    ['FERRUM_TRUSTED_PROXY_USER_HEADER', 'x-forwarded-user'],
    ['FERRUM_TRUSTED_PROXY_ROLE_HEADER', 'x-ferrum-role'],
    ['FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER', 'x-ferrum-namespaces'],
  ].map(([name, fallback]) => ({
    name,
    header: validateHeaderName(optionalEnv(name) ?? fallback, name),
  }));
  const claimed = new Map<string, string>([[TRUSTED_PROXY_SECRET_HEADER, 'the proof secret header']]);
  for (const { name, header } of configured) {
    const owner = claimed.get(header);
    if (owner) throw new Error(`${name} must not reuse ${header}, already used by ${owner}`);
    claimed.set(header, name);
  }
  const [user, role, namespaces] = configured;
  return {
    trustedProxyUserHeader: user.header,
    trustedProxyRoleHeader: role.header,
    trustedProxyNamespacesHeader: namespaces.header,
  };
}

function parseAuthRedirect(value: string | undefined, name: string): string | undefined {
  if (!value) return undefined;
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return value;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be a root-relative path or an HTTPS URL`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error(`${name} must be a root-relative path or an HTTPS URL`);
  }
  return parsed.toString();
}

function validateRuntimeNumber(name: string, value: unknown, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value as number;
}

function parseBaseConfig(): Config {
  const isProduction = process.env.NODE_ENV === 'production';
  // Plaintext to another host would hand every signed admin token, and the
  // gateway's answers, to anyone on the path. Production refuses it unless
  // the operator explicitly opts in for a disposable stack.
  const requireSecure = isProduction && !parseBoolean('FERRUM_ALLOW_INSECURE_ADMIN_HTTP', false);
  const adminUrl = assertSecureAdminOrigin(
    normalizeAdminUrl(requireEnv('FERRUM_ADMIN_URL')),
    'FERRUM_ADMIN_URL',
    requireSecure,
  );
  const jwtSecret = refusePublishedSecret(
    validateSigningKey(requireExactEnv('FERRUM_JWT_SECRET'), 'FERRUM_JWT_SECRET'),
    'FERRUM_JWT_SECRET',
    isProduction,
  );
  const jwtMaxTtl = parseInteger('FERRUM_JWT_MAX_TTL', 3600, 0, 86_400);
  const jwtTtl = parseInteger('FERRUM_JWT_TTL', 900, 1, 86_400);
  if (jwtMaxTtl !== 0 && jwtTtl > jwtMaxTtl) {
    throw new Error('FERRUM_JWT_TTL must not exceed FERRUM_JWT_MAX_TTL');
  }

  const authModeRaw = optionalEnv('FERRUM_AUTH_MODE') ?? 'static';
  if (authModeRaw !== 'static' && authModeRaw !== 'trusted-proxy') {
    throw new Error('FERRUM_AUTH_MODE must be static or trusted-proxy');
  }
  const authMode: AuthMode = authModeRaw;
  if (isProduction && authMode === 'static' && !parseBoolean('FERRUM_ALLOW_INSECURE_STATIC_AUTH', false)) {
    throw new Error(
      'Static authentication is disabled in production; configure FERRUM_AUTH_MODE=trusted-proxy',
    );
  }

  const bffAuthToken = authMode === 'static'
    ? refusePublishedSecret(
      validateSecret(requireEnv('FERRUM_BFF_AUTH_TOKEN'), 'FERRUM_BFF_AUTH_TOKEN'),
      'FERRUM_BFF_AUTH_TOKEN',
      isProduction,
    )
    : undefined;
  const trustedProxySecret = authMode === 'trusted-proxy'
    ? refusePublishedSecret(
      validateSecret(requireEnv('FERRUM_TRUSTED_PROXY_SECRET'), 'FERRUM_TRUSTED_PROXY_SECRET'),
      'FERRUM_TRUSTED_PROXY_SECRET',
      isProduction,
    )
    : undefined;

  const tlsCaPath = optionalEnv('FERRUM_TLS_CA_PATH');
  const tlsCaRoot = optionalEnv('FERRUM_TLS_CA_ROOT') ?? (tlsCaPath ? dirname(tlsCaPath) : undefined);
  if (tlsCaPath) loadCaBundle(tlsCaPath, tlsCaRoot);

  // The large-upload pool is a subset of the global in-flight upload pool, so a
  // larger large-upload cap could never be reached and would misdescribe the
  // real bound. Reject the contradiction at load instead of silently clamping.
  const maxActiveUploads = parseInteger('FERRUM_MAX_ACTIVE_UPLOADS', 32, 1, 1024);
  const maxLargeUploads = parseInteger('FERRUM_MAX_LARGE_UPLOADS', 2, 1, 32);
  if (maxLargeUploads > maxActiveUploads) {
    throw new Error('FERRUM_MAX_LARGE_UPLOADS must not exceed FERRUM_MAX_ACTIVE_UPLOADS');
  }
  // Each pool also has a per-subject share, like the long-read pool below,
  // so one authenticated principal cannot hold every upload permit while
  // other tenants are refused. The same subset contradictions are rejected.
  const maxUploadsPerPrincipal = parseInteger('FERRUM_MAX_UPLOADS_PER_PRINCIPAL', Math.min(8, maxActiveUploads), 1, 1024);
  if (maxUploadsPerPrincipal > maxActiveUploads) {
    throw new Error('FERRUM_MAX_UPLOADS_PER_PRINCIPAL must not exceed FERRUM_MAX_ACTIVE_UPLOADS');
  }
  const maxLargeUploadsPerPrincipal = parseInteger('FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL', 1, 1, 32);
  if (maxLargeUploadsPerPrincipal > maxLargeUploads) {
    throw new Error('FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL must not exceed FERRUM_MAX_LARGE_UPLOADS');
  }
  if (maxLargeUploadsPerPrincipal > maxUploadsPerPrincipal) {
    throw new Error('FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL must not exceed FERRUM_MAX_UPLOADS_PER_PRINCIPAL');
  }
  // Reads that hold a request and an upstream connection for longer than an
  // ordinary read get their own pool, with a per-subject share of it so one
  // identity cannot take the whole allowance. The same contradiction rule as
  // the upload pools applies.
  const maxActiveLongReads = parseInteger('FERRUM_MAX_ACTIVE_LONG_READS', 32, 1, 1024);
  const maxLongReadsPerPrincipal = parseInteger('FERRUM_MAX_LONG_READS_PER_PRINCIPAL', 8, 1, 1024);
  if (maxLongReadsPerPrincipal > maxActiveLongReads) {
    throw new Error('FERRUM_MAX_LONG_READS_PER_PRINCIPAL must not exceed FERRUM_MAX_ACTIVE_LONG_READS');
  }
  // Long reads and uploads may each fill their pool, and each holds a gateway
  // connection while it does. A ceiling at or below their sum would let them
  // take every connection and queue ordinary reads behind 35 s waits.
  const pooledConnections = maxActiveLongReads + maxActiveUploads;
  const gatewayMaxConnections = parseInteger(
    'FERRUM_MAX_GATEWAY_CONNECTIONS',
    pooledConnections + DEFAULT_GATEWAY_CONNECTION_HEADROOM,
    1,
    4096,
  );
  if (gatewayMaxConnections < pooledConnections + MIN_GATEWAY_CONNECTION_HEADROOM) {
    throw new Error(
      'FERRUM_MAX_GATEWAY_CONNECTIONS must be at least FERRUM_MAX_ACTIVE_LONG_READS + '
      + `FERRUM_MAX_ACTIVE_UPLOADS + ${MIN_GATEWAY_CONNECTION_HEADROOM} (${pooledConnections + MIN_GATEWAY_CONNECTION_HEADROOM})`,
    );
  }

  const allowRuntimeSettings = parseBoolean('FERRUM_ALLOW_RUNTIME_SETTINGS', false);
  const adminAllowedOrigins = parseOrigins(optionalEnv('FERRUM_ADMIN_ALLOWED_ORIGINS'), requireSecure);
  if (allowRuntimeSettings && adminAllowedOrigins.length === 0) {
    throw new Error('FERRUM_ADMIN_ALLOWED_ORIGINS is required when runtime settings are enabled');
  }

  const tlsVerify = parseBoolean('FERRUM_TLS_VERIFY', true);
  assertTlsVerification(adminUrl, tlsVerify, requireSecure);

  // HSTS follows Secure cookies by default (issue #589): both mean "this BFF is
  // reached over HTTPS", which is the production default. A plain-HTTP
  // deployment turns both off; FERRUM_ENABLE_HSTS=false opts out on its own.
  const secureCookies = parseBoolean('FERRUM_SECURE_COOKIES', isProduction);
  const enableHsts = parseBoolean('FERRUM_ENABLE_HSTS', secureCookies);

  return {
    adminUrl,
    initialAdminOrigin: adminUrl,
    adminAllowedOrigins,
    adminAllowedCidrs: parseCidrs(optionalEnv('FERRUM_ADMIN_ALLOWED_CIDRS')),
    requireSecureAdminOrigin: requireSecure,
    jwtSecret,
    jwtIssuer: optionalEnv('FERRUM_JWT_ISSUER') ?? 'ferrum-edge',
    jwtTtl,
    jwtMaxTtl,
    jwtRole: parseRole(optionalEnv('FERRUM_JWT_ROLE') ?? 'admin', 'FERRUM_JWT_ROLE'),
    jwtAudience: parseAudience(optionalEnv('FERRUM_JWT_AUDIENCE')),
    jwtNamespaces: parseEnvNamespaceGrants(authMode),
    tlsCaPath,
    tlsCaRoot,
    tlsVerify,
    connectTimeout: parseInteger('FERRUM_CONNECT_TIMEOUT', 5000, 100, 300_000),
    readTimeout: parseInteger('FERRUM_READ_TIMEOUT', DEFAULT_RESPONSE_TIMEOUT, 100, 3_600_000),
    writeTimeout: parseInteger('FERRUM_WRITE_TIMEOUT', DEFAULT_WRITE_TIMEOUT, 100, 3_600_000),
    uploadTimeout: parseInteger('FERRUM_UPLOAD_TIMEOUT', DEFAULT_UPLOAD_TIMEOUT, 1000, 3_600_000),
    port: parseInteger('PORT', 3001, 1, 65_535),
    bindAddress: parseBindAddress(optionalEnv('FERRUM_BIND_ADDRESS'), isProduction),
    shutdownTimeout: parseInteger('FERRUM_SHUTDOWN_TIMEOUT', 10_000, 1000, 300_000),
    maxLargeUploads,
    maxActiveUploads,
    maxUploadsPerPrincipal,
    maxLargeUploadsPerPrincipal,
    maxActiveLongReads,
    maxLongReadsPerPrincipal,
    namespaceScanMaxPages: parseInteger('FERRUM_NAMESPACE_SCAN_MAX_PAGES', 50, 1, 1000),
    gatewayMaxConnections,
    allowRuntimeSettings,
    authMode,
    bffAuthToken,
    sessionTtl: parseInteger('FERRUM_SESSION_TTL', 3600, 60, 86_400),
    authMaxFailures: parseInteger('FERRUM_AUTH_MAX_FAILURES', 10, 0, 1000),
    authLockoutSeconds: parseInteger('FERRUM_AUTH_LOCKOUT_SECONDS', 60, 1, 3600),
    trustedProxySecret,
    ...parseTrustedProxyHeaders(),
    authLoginUrl: parseAuthRedirect(optionalEnv('FERRUM_AUTH_LOGIN_URL'), 'FERRUM_AUTH_LOGIN_URL'),
    authLogoutUrl: parseAuthRedirect(optionalEnv('FERRUM_AUTH_LOGOUT_URL'), 'FERRUM_AUTH_LOGOUT_URL'),
    secureCookies,
    enableHsts,
    diagnosticsRoles: parseDiagnosticsRoles(),
  };
}

const runtimeOverrides: Partial<RuntimeConfig> = {};
const runtimeListeners = new Set<() => void | Promise<void>>();
let baseConfig: Config | undefined;

export function loadConfig(): Config {
  baseConfig ??= parseBaseConfig();
  const config = { ...baseConfig, ...runtimeOverrides };
  return {
    ...config,
    adminAllowedOrigins: [...config.adminAllowedOrigins],
    adminAllowedCidrs: [...config.adminAllowedCidrs],
    jwtAudience: Array.isArray(config.jwtAudience) ? [...config.jwtAudience] : config.jwtAudience,
    jwtNamespaces: config.jwtNamespaces ? [...config.jwtNamespaces] : undefined,
  };
}

export function getRuntimeConfig(): RuntimeConfig {
  const cfg = loadConfig();
  return {
    adminUrl: cfg.adminUrl,
    jwtIssuer: cfg.jwtIssuer,
    jwtTtl: cfg.jwtTtl,
    jwtRole: cfg.jwtRole,
    jwtAudience: Array.isArray(cfg.jwtAudience) ? [...cfg.jwtAudience] : cfg.jwtAudience,
    jwtNamespaces: cfg.jwtNamespaces ? [...cfg.jwtNamespaces] : undefined,
    tlsCaPath: cfg.tlsCaPath,
    tlsVerify: cfg.tlsVerify,
    connectTimeout: cfg.connectTimeout,
    readTimeout: cfg.readTimeout,
    writeTimeout: cfg.writeTimeout,
  };
}

export function getPublicRuntimeConfig(accepted = getRuntimeConfig()): PublicRuntimeConfig {
  const { tlsCaPath, ...runtime } = accepted;
  return {
    ...runtime,
    jwtNamespaces: runtime.jwtNamespaces ?? [NAMESPACE_WILDCARD],
    authMode: loadConfig().authMode,
    tlsCaConfigured: Boolean(tlsCaPath),
    runtimeSettingsEnabled: loadConfig().allowRuntimeSettings,
  };
}

export function registerRuntimeConfigListener(listener: () => void | Promise<void>): () => void {
  runtimeListeners.add(listener);
  return () => runtimeListeners.delete(listener);
}

export async function updateRuntimeConfig(updates: Partial<RuntimeConfig>): Promise<RuntimeConfig> {
  const current = loadConfig();
  if (!current.allowRuntimeSettings) throw new Error('Runtime settings are disabled');
  const nextOverrides: Partial<RuntimeConfig> = { ...runtimeOverrides };

  if (updates.adminUrl !== undefined) {
    if (typeof updates.adminUrl !== 'string') throw new Error('adminUrl must be a string');
    const normalized = assertSecureAdminOrigin(
      normalizeAdminUrl(updates.adminUrl, 'adminUrl'),
      'adminUrl',
      current.requireSecureAdminOrigin,
    );
    const allowed = new Set([current.initialAdminOrigin, ...current.adminAllowedOrigins]);
    if (!allowed.has(normalized)) throw new Error('adminUrl is not in FERRUM_ADMIN_ALLOWED_ORIGINS');
    nextOverrides.adminUrl = normalized;
  }
  if (updates.jwtIssuer !== undefined) {
    if (typeof updates.jwtIssuer !== 'string' || !updates.jwtIssuer.trim()) {
      throw new Error('jwtIssuer must be a non-empty string');
    }
    nextOverrides.jwtIssuer = updates.jwtIssuer.trim();
  }
  if (updates.jwtTtl !== undefined) {
    const ttl = validateRuntimeNumber('jwtTtl', updates.jwtTtl, 1, 86_400);
    if (current.jwtMaxTtl !== 0 && ttl > current.jwtMaxTtl) {
      throw new Error('jwtTtl exceeds the configured gateway maximum');
    }
    nextOverrides.jwtTtl = ttl;
  }
  if (updates.jwtRole !== undefined) nextOverrides.jwtRole = parseRole(updates.jwtRole, 'jwtRole');
  if (updates.jwtAudience !== undefined) {
    if (typeof updates.jwtAudience !== 'string' && !Array.isArray(updates.jwtAudience)) {
      throw new Error('jwtAudience must be a string or string array');
    }
    if (Array.isArray(updates.jwtAudience) && updates.jwtAudience.some((value) => typeof value !== 'string')) {
      throw new Error('jwtAudience must contain only strings');
    }
    const raw = Array.isArray(updates.jwtAudience)
      ? updates.jwtAudience.join(',')
      : updates.jwtAudience;
    nextOverrides.jwtAudience = parseAudience(raw);
  }
  if (updates.jwtNamespaces !== undefined) {
    if (!Array.isArray(updates.jwtNamespaces) || updates.jwtNamespaces.some((value) => typeof value !== 'string')) {
      throw new Error('jwtNamespaces must be a string array');
    }
    nextOverrides.jwtNamespaces = parseNamespaceGrants(updates.jwtNamespaces, 'jwtNamespaces');
  }
  if (updates.tlsCaPath !== undefined) {
    if (typeof updates.tlsCaPath !== 'string') throw new Error('tlsCaPath must be a string');
    if (!current.tlsCaRoot) throw new Error('FERRUM_TLS_CA_ROOT is required for runtime CA changes');
    loadCaBundle(updates.tlsCaPath, current.tlsCaRoot);
    // Keep the selected link, so future reads follow projected-volume rotation.
    // loadCaBundle resolves and checks the canonical target on every read.
    nextOverrides.tlsCaPath = resolve(updates.tlsCaPath);
  }
  if (updates.tlsVerify !== undefined) {
    if (typeof updates.tlsVerify !== 'boolean') throw new Error('tlsVerify must be a boolean');
    nextOverrides.tlsVerify = updates.tlsVerify;
  }
  if (updates.connectTimeout !== undefined) {
    nextOverrides.connectTimeout = validateRuntimeNumber('connectTimeout', updates.connectTimeout, 100, 300_000);
  }
  if (updates.readTimeout !== undefined) {
    nextOverrides.readTimeout = validateRuntimeNumber('readTimeout', updates.readTimeout, 100, 3_600_000);
  }
  if (updates.writeTimeout !== undefined) {
    nextOverrides.writeTimeout = validateRuntimeNumber('writeTimeout', updates.writeTimeout, 100, 3_600_000);
  }

  assertTlsVerification(
    nextOverrides.adminUrl ?? current.adminUrl,
    nextOverrides.tlsVerify ?? current.tlsVerify,
    current.requireSecureAdminOrigin,
  );

  Object.assign(runtimeOverrides, nextOverrides);
  // Each caller owns the generation it accepted, even if a later update
  // publishes while asynchronous listeners are still completing.
  const accepted = getRuntimeConfig();
  await Promise.all([...runtimeListeners].map((listener) => listener()));
  return accepted;
}
