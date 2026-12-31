import { readFileSync } from 'node:fs';
import { jwtVerify } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const FERRUM_ADMIN_URL_PATTERN = /FERRUM_ADMIN_URL/;
const FERRUM_JWT_SECRET_PATTERN = /FERRUM_JWT_SECRET/;
const FERRUM_BFF_AUTH_TOKEN_PATTERN = /FERRUM_BFF_AUTH_TOKEN/;
const BYTES_32_PATTERN = /32/;
const FERRUM_JWT_SECRET_IS_NOT_SET_PATTERN = /FERRUM_JWT_SECRET is not set/;
const FERRUM_JWT_SECRET_TOO_SHORT_PATTERN = /FERRUM_JWT_SECRET must be at least 32 bytes/;
const FERRUM_BIND_ADDRESS_INVALID_PATTERN =
  /FERRUM_BIND_ADDRESS must be an IP address or localhost/;
const FERRUM_SHUTDOWN_TIMEOUT_PATTERN = /FERRUM_SHUTDOWN_TIMEOUT/;
const FERRUM_UPLOAD_TIMEOUT_PATTERN = /FERRUM_UPLOAD_TIMEOUT/;
const FERRUM_MAX_ACTIVE_UPLOADS_PATTERN = /FERRUM_MAX_ACTIVE_UPLOADS/;
const FERRUM_MAX_LARGE_UPLOADS_PATTERN = /FERRUM_MAX_LARGE_UPLOADS/;
const UPLOADS_PER_PRINCIPAL_EXCEEDS_ACTIVE_PATTERN =
  /FERRUM_MAX_UPLOADS_PER_PRINCIPAL must not exceed FERRUM_MAX_ACTIVE_UPLOADS/;
const LARGE_UPLOADS_PER_PRINCIPAL_EXCEEDS_LARGE_PATTERN =
  /FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL must not exceed FERRUM_MAX_LARGE_UPLOADS/;
const LARGE_UPLOADS_PER_PRINCIPAL_EXCEEDS_PER_PRINCIPAL_PATTERN =
  /FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL must not exceed FERRUM_MAX_UPLOADS_PER_PRINCIPAL/;
const FERRUM_MAX_UPLOADS_PER_PRINCIPAL_PATTERN = /FERRUM_MAX_UPLOADS_PER_PRINCIPAL/;
const LARGE_UPLOADS_EXCEEDS_ACTIVE_PATTERN =
  /FERRUM_MAX_LARGE_UPLOADS must not exceed FERRUM_MAX_ACTIVE_UPLOADS/;
const LONG_READS_PER_PRINCIPAL_EXCEEDS_ACTIVE_PATTERN =
  /FERRUM_MAX_LONG_READS_PER_PRINCIPAL must not exceed FERRUM_MAX_ACTIVE_LONG_READS/;
const FERRUM_MAX_GATEWAY_CONNECTIONS_PATTERN = /FERRUM_MAX_GATEWAY_CONNECTIONS/;
const FERRUM_JWT_NAMESPACES_IS_REQUIRED_PATTERN =
  /FERRUM_JWT_NAMESPACES is required in static authentication mode \(FERRUM_AUTH_MODE=static, the default\); set it to namespace names, or \* for every namespace/;
const FERRUM_JWT_NAMESPACES_MUST_LIST_PATTERN =
  /FERRUM_JWT_NAMESPACES must list at least one namespace, or \* for every namespace/;
const FERRUM_JWT_NAMESPACES_INVALID_PATTERN = /FERRUM_JWT_NAMESPACES contains an invalid namespace/;
const FERRUM_JWT_NAMESPACES_MIXED_WILDCARD_PATTERN =
  /FERRUM_JWT_NAMESPACES must not combine \* with namespace names/;
const FERRUM_AUTH_LOGIN_URL_PATTERN = /FERRUM_AUTH_LOGIN_URL/;
const FERRUM_ADMIN_ALLOWED_CIDRS_PATTERN = /FERRUM_ADMIN_ALLOWED_CIDRS/;
const MUST_NOT_EXCEED_PATTERN = /must not exceed/;
const STATIC_AUTHENTICATION_IS_DISABLED_PATTERN = /Static authentication is disabled/;
const FERRUM_ADMIN_URL_HTTPS_UNLESS_LOOPBACK_PATTERN =
  /FERRUM_ADMIN_URL must use https unless it is a loopback/;
const ADMIN_URL_OR_INSECURE_HTTP_PATTERN = /FERRUM_ADMIN_URL|FERRUM_ALLOW_INSECURE_ADMIN_HTTP/;
const FERRUM_TLS_VERIFY_REQUIRED_PATTERN = /FERRUM_TLS_VERIFY must be true in production/;
const FERRUM_ADMIN_ALLOWED_ORIGINS_HTTPS_PATTERN = /FERRUM_ADMIN_ALLOWED_ORIGINS must use https/;
const ADMIN_URL_HTTPS_UNLESS_LOOPBACK_PATTERN = /adminUrl must use https unless it is a loopback/;
const MUST_NOT_REUSE_PATTERN = /must not reuse/;
const DISABLED_PATTERN = /disabled/;
const ALLOW_PATTERN = /allow/i;
const READ_TIMEOUT_PATTERN = /readTimeout/;
const STILL_THE_PLACEHOLDER_PATTERN = /is still the placeholder from deploy\/starter\/\.env\.example/;
const PUBLISHED_DEVELOPMENT_EXAMPLE_PATTERN =
  /is a published development example value and is refused in production/;
const ENV_EXAMPLE_LINE_PATTERN = /^(FERRUM_JWT_SECRET|FERRUM_TRUSTED_PROXY_SECRET)=(.*)$/gm;

/** The two BFF secrets exactly as deploy/starter/.env.example ships them. */
function shippedStarterSecrets(): Record<string, string> {
  const example = readFileSync(new URL('../deploy/starter/.env.example', import.meta.url), 'utf8');
  const values: Record<string, string> = {};
  for (const [, key, value] of example.matchAll(ENV_EXAMPLE_LINE_PATTERN)) values[key] = value;
  return values;
}

const ENV_KEYS = [
  'NODE_ENV',
  'FERRUM_ADMIN_URL',
  'FERRUM_ADMIN_ALLOWED_ORIGINS',
  'FERRUM_ADMIN_ALLOWED_CIDRS',
  'FERRUM_ALLOW_RUNTIME_SETTINGS',
  'FERRUM_JWT_SECRET',
  'FERRUM_JWT_ISSUER',
  'FERRUM_JWT_TTL',
  'FERRUM_JWT_MAX_TTL',
  'FERRUM_JWT_ROLE',
  'FERRUM_JWT_AUDIENCE',
  'FERRUM_JWT_NAMESPACES',
  'FERRUM_AUTH_MODE',
  'FERRUM_AUTH_LOGIN_URL',
  'FERRUM_AUTH_LOGOUT_URL',
  'FERRUM_ALLOW_INSECURE_STATIC_AUTH',
  'FERRUM_ALLOW_INSECURE_ADMIN_HTTP',
  'FERRUM_BFF_AUTH_TOKEN',
  'FERRUM_TRUSTED_PROXY_SECRET',
  'FERRUM_TRUSTED_PROXY_USER_HEADER',
  'FERRUM_TRUSTED_PROXY_ROLE_HEADER',
  'FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER',
  'FERRUM_TLS_CA_PATH',
  'FERRUM_TLS_CA_ROOT',
  'FERRUM_TLS_VERIFY',
  'FERRUM_CONNECT_TIMEOUT',
  'FERRUM_READ_TIMEOUT',
  'FERRUM_WRITE_TIMEOUT',
  'FERRUM_UPLOAD_TIMEOUT',
  'FERRUM_MAX_LARGE_UPLOADS',
  'FERRUM_MAX_ACTIVE_UPLOADS',
  'FERRUM_MAX_UPLOADS_PER_PRINCIPAL',
  'FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL',
  'FERRUM_MAX_ACTIVE_LONG_READS',
  'FERRUM_MAX_LONG_READS_PER_PRINCIPAL',
  'FERRUM_NAMESPACE_SCAN_MAX_PAGES',
  'FERRUM_MAX_GATEWAY_CONNECTIONS',
  'FERRUM_BIND_ADDRESS',
  'FERRUM_SHUTDOWN_TIMEOUT',
  'FERRUM_SECURE_COOKIES',
  'FERRUM_ENABLE_HSTS',
  'PORT',
] as const;

const snapshot: Record<string, string | undefined> = {};

function clearTestEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

function setValidEnv(overrides: Record<string, string | undefined> = {}): void {
  process.env.FERRUM_ADMIN_URL = 'http://127.0.0.1:9000';
  process.env.FERRUM_JWT_SECRET = 'j'.repeat(40);
  process.env.FERRUM_BFF_AUTH_TOKEN = 'b'.repeat(40);
  process.env.FERRUM_JWT_NAMESPACES = '*';
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** A production trusted-proxy configuration, the only supported production shape. */
function setProductionEnv(overrides: Record<string, string | undefined> = {}): void {
  setValidEnv({
    NODE_ENV: 'production',
    FERRUM_AUTH_MODE: 'trusted-proxy',
    FERRUM_BFF_AUTH_TOKEN: undefined,
    FERRUM_TRUSTED_PROXY_SECRET: 'p'.repeat(40),
    ...overrides,
  });
}

const REMOTE_PLAINTEXT_ORIGINS = [
  'http://gateway.internal:9000',
  'http://ferrum-edge:9000',
  'http://10.0.0.5:9000',
  'http://169.254.169.254',
  'http://127.0.0.1.gateway.example:9000',
  'http://127.ops.example:9000',
  'http://localhost.evil.example:9000',
  'http://localhost.:9000',
  'http://[::ffff:127.0.0.1]:9000',
];

const SECURE_ORIGINS = [
  'https://gateway.internal:9443',
  'https://10.0.0.5:9443',
  'http://127.0.0.1:9000',
  'http://127.255.255.255:9000',
  'http://localhost:9000',
  'http://LOCALHOST:9000',
  'http://[::1]:9000',
  'http://[0:0:0:0:0:0:0:1]:9000',
];

async function loadModule(): Promise<typeof import('./config.js')> {
  vi.resetModules();
  return import('./config.js');
}

describe('config', () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      snapshot[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = snapshot[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('requires the gateway URL, signing secret, and static development token', async () => {
    setValidEnv({ FERRUM_ADMIN_URL: undefined });
    const missingUrl = await loadModule();
    expect(() => missingUrl.loadConfig()).toThrow(FERRUM_ADMIN_URL_PATTERN);

    setValidEnv({ FERRUM_JWT_SECRET: undefined });
    const missingSecret = await loadModule();
    expect(() => missingSecret.loadConfig()).toThrow(FERRUM_JWT_SECRET_PATTERN);

    setValidEnv({ FERRUM_BFF_AUTH_TOKEN: undefined });
    const missingToken = await loadModule();
    expect(() => missingToken.loadConfig()).toThrow(FERRUM_BFF_AUTH_TOKEN_PATTERN);
  });

  it('rejects gateway signing and static secrets shorter than 32 characters', async () => {
    setValidEnv({ FERRUM_JWT_SECRET: 'short' });
    const weakJwt = await loadModule();
    expect(() => weakJwt.loadConfig()).toThrow(BYTES_32_PATTERN);

    setValidEnv({ FERRUM_BFF_AUTH_TOKEN: 'short' });
    const weakBff = await loadModule();
    expect(() => weakBff.loadConfig()).toThrow(BYTES_32_PATTERN);
  });

  it('signs with the exact configured key bytes, as Ferrum Edge verifies', async () => {
    const key = 'audit-only-dummy-signing-key-at-least-thirty-two-bytes';
    const padded = `  ${key}  `;
    setValidEnv({ FERRUM_JWT_SECRET: padded });
    const { loadConfig } = await loadModule();
    const config = loadConfig();
    expect(config.jwtSecret).toBe(padded);

    const { generateToken } = await import('./jwt.js');
    const token = await generateToken(config, {
      subject: 'admin@example.test',
      displayName: 'Admin',
      role: 'admin',
      namespaces: undefined,
      authMode: 'static',
    });
    await expect(jwtVerify(token, new TextEncoder().encode(padded))).resolves.toBeDefined();
    await expect(jwtVerify(token, new TextEncoder().encode(key))).rejects.toMatchObject({
      code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
    });
  });

  it('rejects a blank signing key rather than signing with it', async () => {
    for (const blank of ['', ' '.repeat(40), '\t\n'.repeat(20)]) {
      setValidEnv({ FERRUM_JWT_SECRET: blank });
      const { loadConfig } = await loadModule();
      expect(() => loadConfig()).toThrow(FERRUM_JWT_SECRET_IS_NOT_SET_PATTERN);
    }
  });

  it('measures the signing key minimum in UTF-8 bytes, as Ferrum Edge does', async () => {
    setValidEnv({ FERRUM_JWT_SECRET: '\u00e9'.repeat(16) });
    expect((await loadModule()).loadConfig().jwtSecret).toBe('\u00e9'.repeat(16));

    setValidEnv({ FERRUM_JWT_SECRET: '\u00e9'.repeat(15) });
    const short = await loadModule();
    expect(() => short.loadConfig()).toThrow(FERRUM_JWT_SECRET_TOO_SHORT_PATTERN);
  });

  it('applies bounded launch-safe defaults', async () => {
    setValidEnv();
    const { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({
      adminUrl: 'http://127.0.0.1:9000',
      jwtIssuer: 'ferrum-edge',
      jwtTtl: 900,
      jwtMaxTtl: 3600,
      jwtRole: 'admin',
      jwtAudience: undefined,
      jwtNamespaces: undefined,
      tlsVerify: true,
      connectTimeout: 5000,
      readTimeout: 60000,
      writeTimeout: 60000,
      uploadTimeout: 300_000,
      maxLargeUploads: 2,
      maxActiveUploads: 32,
      maxActiveLongReads: 32,
      maxLongReadsPerPrincipal: 8,
      namespaceScanMaxPages: 50,
      gatewayMaxConnections: 128,
      port: 3001,
      bindAddress: 'localhost',
      shutdownTimeout: 10_000,
      authMode: 'static',
      allowRuntimeSettings: false,
    });
  });

  it('listens on loopback by default outside production and on every interface in production', async () => {
    clearTestEnv();
    setValidEnv();
    expect((await loadModule()).loadConfig().bindAddress).toBe('localhost');

    clearTestEnv();
    setValidEnv({ NODE_ENV: 'development' });
    expect((await loadModule()).loadConfig().bindAddress).toBe('localhost');

    clearTestEnv();
    setProductionEnv();
    expect((await loadModule()).loadConfig().bindAddress).toBe('0.0.0.0');

    // A non-loopback bind outside production stays available as an explicit opt-in.
    clearTestEnv();
    setValidEnv({ FERRUM_BIND_ADDRESS: '0.0.0.0' });
    expect((await loadModule()).loadConfig().bindAddress).toBe('0.0.0.0');

    clearTestEnv();
    setProductionEnv({ FERRUM_BIND_ADDRESS: '127.0.0.1' });
    expect((await loadModule()).loadConfig().bindAddress).toBe('127.0.0.1');
  });

  it('accepts an explicit literal listening interface', async () => {
    for (const [address, expected] of [
      ['127.0.0.1', '127.0.0.1'],
      ['::1', '::1'],
      ['localhost', 'localhost'],
    ]) {
      clearTestEnv();
      setValidEnv({ FERRUM_BIND_ADDRESS: address });
      const { loadConfig } = await loadModule();
      expect(loadConfig().bindAddress).toBe(expected);
    }
  });

  it('rejects a listening interface that is not a literal address', async () => {
    for (const address of ['bff.internal', '0.0.0.0:3001', '10.0.0.256', '']) {
      clearTestEnv();
      setValidEnv({ FERRUM_BIND_ADDRESS: address });
      const { loadConfig } = await loadModule();
      if (address === '') {
        // An empty value is indistinguishable from an unset variable.
        expect(loadConfig().bindAddress).toBe('localhost');
      } else {
        expect(() => loadConfig()).toThrow(FERRUM_BIND_ADDRESS_INVALID_PATTERN);
      }
    }
  });

  it('bounds the graceful shutdown deadline', async () => {
    setValidEnv({ FERRUM_SHUTDOWN_TIMEOUT: '30000' });
    const { loadConfig } = await loadModule();
    expect(loadConfig().shutdownTimeout).toBe(30_000);

    for (const value of ['999', '300001', 'soon']) {
      clearTestEnv();
      setValidEnv({ FERRUM_SHUTDOWN_TIMEOUT: value });
      const invalid = await loadModule();
      expect(() => invalid.loadConfig()).toThrow(FERRUM_SHUTDOWN_TIMEOUT_PATTERN);
    }
  });

  it('bounds the absolute upload deadline', async () => {
    setValidEnv({ FERRUM_UPLOAD_TIMEOUT: '90000' });
    const { loadConfig } = await loadModule();
    expect(loadConfig().uploadTimeout).toBe(90_000);

    for (const value of ['999', '3600001', 'never']) {
      clearTestEnv();
      setValidEnv({ FERRUM_UPLOAD_TIMEOUT: value });
      const invalid = await loadModule();
      expect(() => invalid.loadConfig()).toThrow(FERRUM_UPLOAD_TIMEOUT_PATTERN);
    }
  });

  it('bounds the global and large in-flight upload pools', async () => {
    setValidEnv({ FERRUM_MAX_ACTIVE_UPLOADS: '64', FERRUM_MAX_LARGE_UPLOADS: '8' });
    const { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({ maxActiveUploads: 64, maxLargeUploads: 8 });

    for (const value of ['0', '1025', 'many']) {
      clearTestEnv();
      setValidEnv({ FERRUM_MAX_ACTIVE_UPLOADS: value });
      const invalid = await loadModule();
      expect(() => invalid.loadConfig()).toThrow(FERRUM_MAX_ACTIVE_UPLOADS_PATTERN);
    }

    for (const value of ['0', '33']) {
      clearTestEnv();
      setValidEnv({ FERRUM_MAX_LARGE_UPLOADS: value });
      const invalid = await loadModule();
      expect(() => invalid.loadConfig()).toThrow(FERRUM_MAX_LARGE_UPLOADS_PATTERN);
    }
  });

  it('bounds the per-subject shares of both upload pools', async () => {
    setValidEnv({
      FERRUM_MAX_UPLOADS_PER_PRINCIPAL: '4',
      FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL: '2',
      FERRUM_MAX_ACTIVE_UPLOADS: '16',
      FERRUM_MAX_LARGE_UPLOADS: '4',
    });
    const { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({
      maxUploadsPerPrincipal: 4,
      maxLargeUploadsPerPrincipal: 2,
    });

    for (const [env, pattern] of [
      [{ FERRUM_MAX_UPLOADS_PER_PRINCIPAL: '64', FERRUM_MAX_ACTIVE_UPLOADS: '32' }, UPLOADS_PER_PRINCIPAL_EXCEEDS_ACTIVE_PATTERN],
      [{ FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL: '4', FERRUM_MAX_LARGE_UPLOADS: '2' }, LARGE_UPLOADS_PER_PRINCIPAL_EXCEEDS_LARGE_PATTERN],
      [{ FERRUM_MAX_LARGE_UPLOADS_PER_PRINCIPAL: '2', FERRUM_MAX_LARGE_UPLOADS: '4', FERRUM_MAX_UPLOADS_PER_PRINCIPAL: '1' }, LARGE_UPLOADS_PER_PRINCIPAL_EXCEEDS_PER_PRINCIPAL_PATTERN],
      [{ FERRUM_MAX_UPLOADS_PER_PRINCIPAL: '0' }, FERRUM_MAX_UPLOADS_PER_PRINCIPAL_PATTERN],
    ] as const) {
      clearTestEnv();
      setValidEnv(env);
      const invalid = await loadModule();
      expect(() => invalid.loadConfig()).toThrow(pattern);
    }
  });

  it('rejects a large-upload pool wider than the global in-flight upload pool', async () => {
    setValidEnv({ FERRUM_MAX_LARGE_UPLOADS: '8', FERRUM_MAX_ACTIVE_UPLOADS: '4' });
    const { loadConfig } = await loadModule();
    expect(() => loadConfig()).toThrow(LARGE_UPLOADS_EXCEEDS_ACTIVE_PATTERN);
  });

  it('bounds the long-running read pool, its per-subject share, and the namespace scan budget', async () => {
    setValidEnv({
      FERRUM_MAX_ACTIVE_LONG_READS: '64',
      FERRUM_MAX_LONG_READS_PER_PRINCIPAL: '16',
      FERRUM_NAMESPACE_SCAN_MAX_PAGES: '200',
    });
    const { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({
      maxActiveLongReads: 64,
      maxLongReadsPerPrincipal: 16,
      namespaceScanMaxPages: 200,
    });

    for (const [name, value] of [
      ['FERRUM_MAX_ACTIVE_LONG_READS', '0'],
      ['FERRUM_MAX_ACTIVE_LONG_READS', '1025'],
      ['FERRUM_MAX_LONG_READS_PER_PRINCIPAL', '0'],
      ['FERRUM_NAMESPACE_SCAN_MAX_PAGES', '0'],
      ['FERRUM_NAMESPACE_SCAN_MAX_PAGES', '1001'],
      ['FERRUM_NAMESPACE_SCAN_MAX_PAGES', 'all'],
    ]) {
      clearTestEnv();
      setValidEnv({ [name]: value });
      const invalid = await loadModule();
      expect(() => invalid.loadConfig()).toThrow(new RegExp(name));
    }

    clearTestEnv();
    setValidEnv({ FERRUM_MAX_ACTIVE_LONG_READS: '4', FERRUM_MAX_LONG_READS_PER_PRINCIPAL: '8' });
    const wider = await loadModule();
    expect(() => wider.loadConfig()).toThrow(
      LONG_READS_PER_PRINCIPAL_EXCEEDS_ACTIVE_PATTERN,
    );
  });

  it('keeps the gateway connection ceiling above both fail-fast pools', async () => {
    setValidEnv({ FERRUM_MAX_ACTIVE_LONG_READS: '100', FERRUM_MAX_ACTIVE_UPLOADS: '50' });
    const derived = await loadModule();
    // The default follows the pools: their sum plus 64 connections of headroom.
    expect(derived.loadConfig().gatewayMaxConnections).toBe(214);

    clearTestEnv();
    setValidEnv({ FERRUM_MAX_GATEWAY_CONNECTIONS: '80' });
    const exact = await loadModule();
    expect(exact.loadConfig().gatewayMaxConnections).toBe(80);

    for (const value of ['79', '0', '4097', 'many']) {
      clearTestEnv();
      setValidEnv({ FERRUM_MAX_GATEWAY_CONNECTIONS: value });
      const invalid = await loadModule();
      expect(() => invalid.loadConfig()).toThrow(FERRUM_MAX_GATEWAY_CONNECTIONS_PATTERN);
    }
  });

  it('parses role, audience, and exact namespace claims', async () => {
    setValidEnv({
      FERRUM_JWT_ROLE: 'operator',
      FERRUM_JWT_AUDIENCE: 'admin-a, admin-b',
      FERRUM_JWT_NAMESPACES: 'ferrum, tenant-a',
    });
    const { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({
      jwtRole: 'operator',
      jwtAudience: ['admin-a', 'admin-b'],
      jwtNamespaces: ['ferrum', 'tenant-a'],
    });
  });

  it('refuses static mode when FERRUM_JWT_NAMESPACES is unset, naming both options', async () => {
    setValidEnv({ FERRUM_JWT_NAMESPACES: undefined });
    const { loadConfig } = await loadModule();
    expect(() => loadConfig()).toThrow(
      FERRUM_JWT_NAMESPACES_IS_REQUIRED_PATTERN,
    );
  });

  it('grants every namespace only through the lone wildcard', async () => {
    for (const value of ['*', ' * ', '*,*', '*,', ', * ,']) {
      clearTestEnv();
      setValidEnv({ FERRUM_JWT_NAMESPACES: value });
      const { loadConfig, getPublicRuntimeConfig } = await loadModule();
      expect(loadConfig().jwtNamespaces).toBeUndefined();
      expect(getPublicRuntimeConfig().jwtNamespaces).toEqual(['*']);
    }
  });

  it('reports exact static grants', async () => {
    setValidEnv({ FERRUM_JWT_NAMESPACES: ' tenant-a , tenant-b ' });
    const { loadConfig, getPublicRuntimeConfig } = await loadModule();
    expect(loadConfig().jwtNamespaces).toEqual(['tenant-a', 'tenant-b']);
    expect(getPublicRuntimeConfig().jwtNamespaces).toEqual(['tenant-a', 'tenant-b']);
  });

  it('rejects a present namespace setting with no namespace instead of dropping the restriction', async () => {
    for (const authMode of ['static', 'trusted-proxy']) {
      for (const value of ['', ' ', ',', ' , ', ',,', '\t']) {
        clearTestEnv();
        setValidEnv({
          FERRUM_AUTH_MODE: authMode,
          FERRUM_TRUSTED_PROXY_SECRET: 'p'.repeat(40),
          FERRUM_JWT_NAMESPACES: value,
        });
        const { loadConfig } = await loadModule();
        expect(() => loadConfig(), JSON.stringify({ authMode, value }))
          .toThrow(FERRUM_JWT_NAMESPACES_MUST_LIST_PATTERN);
      }
    }
  });

  it('drops empty namespace entries when at least one entry remains', async () => {
    for (const [value, expected] of [
      ['tenant-a,', ['tenant-a']],
      [',tenant-a', ['tenant-a']],
      ['tenant-a,,tenant-b', ['tenant-a', 'tenant-b']],
      [' tenant-a , , tenant-b ,', ['tenant-a', 'tenant-b']],
    ] as const) {
      clearTestEnv();
      setValidEnv({ FERRUM_JWT_NAMESPACES: value });
      const { loadConfig } = await loadModule();
      expect(loadConfig().jwtNamespaces, value).toEqual(expected);
    }
  });

  it('rejects malformed namespace entries and a wildcard mixed with names', async () => {
    for (const [value, message] of [
      ['tenant a', FERRUM_JWT_NAMESPACES_INVALID_PATTERN],
      ['tenant-*', FERRUM_JWT_NAMESPACES_INVALID_PATTERN],
      ['*,tenant-a', FERRUM_JWT_NAMESPACES_MIXED_WILDCARD_PATTERN],
    ] as const) {
      clearTestEnv();
      setValidEnv({ FERRUM_JWT_NAMESPACES: value });
      const { loadConfig } = await loadModule();
      expect(() => loadConfig(), value).toThrow(message);
    }
  });

  it('leaves the trusted-proxy readiness probe unscoped when FERRUM_JWT_NAMESPACES is unset', async () => {
    setValidEnv({
      FERRUM_AUTH_MODE: 'trusted-proxy',
      FERRUM_BFF_AUTH_TOKEN: undefined,
      FERRUM_TRUSTED_PROXY_SECRET: 'p'.repeat(40),
      FERRUM_JWT_NAMESPACES: undefined,
    });
    const { loadConfig } = await loadModule();
    expect(loadConfig().jwtNamespaces).toBeUndefined();
  });

  it('rejects invalid URL forms and schemes', async () => {
    for (const url of ['file:///etc/passwd', 'http://user:pass@example.test', 'http://example.test/admin']) {
      clearTestEnv();
      setValidEnv({ FERRUM_ADMIN_URL: url });
      const { loadConfig } = await loadModule();
      expect(() => loadConfig()).toThrow(FERRUM_ADMIN_URL_PATTERN);
    }
  });

  it('rejects unsafe authentication redirects and malformed CIDR policy', async () => {
    setValidEnv({ FERRUM_AUTH_LOGIN_URL: 'javascript:alert(1)' });
    const redirect = await loadModule();
    expect(() => redirect.loadConfig()).toThrow(FERRUM_AUTH_LOGIN_URL_PATTERN);

    clearTestEnv();
    setValidEnv({ FERRUM_ADMIN_ALLOWED_CIDRS: '10.0.0.0/99' });
    const cidr = await loadModule();
    expect(() => cidr.loadConfig()).toThrow(FERRUM_ADMIN_ALLOWED_CIDRS_PATTERN);
  });

  // The browser navigates to these values, so each must stay on this origin or
  // name an HTTPS identity provider. Browsers read `/\` as `//`.
  it('keeps authentication redirects root-relative or on credential-free HTTPS', async () => {
    for (const name of ['FERRUM_AUTH_LOGIN_URL', 'FERRUM_AUTH_LOGOUT_URL']) {
      for (const value of [
        '//evil.example/login',
        '/\\evil.example/login',
        '/oauth2\\start',
        'http://idp.example/login',
        'https://user@idp.example/login',
        'https://:password@idp.example/login',
        'oauth2/start',
      ]) {
        clearTestEnv();
        setValidEnv({ [name]: value });
        const { loadConfig } = await loadModule();
        expect(() => loadConfig(), `${name}=${value}`)
          .toThrow(`${name} must be a root-relative path or an HTTPS URL`);
      }
    }

    clearTestEnv();
    setValidEnv({
      FERRUM_AUTH_LOGIN_URL: '/oauth2/start?rd=/',
      FERRUM_AUTH_LOGOUT_URL: 'https://idp.example/logout?next=home',
    });
    const { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({
      authLoginUrl: '/oauth2/start?rd=/',
      authLogoutUrl: 'https://idp.example/logout?next=home',
    });
  });

  it('refuses an unknown authentication mode instead of falling back to one', async () => {
    for (const mode of ['none', 'Static', 'trusted_proxy', 'static,trusted-proxy']) {
      clearTestEnv();
      setValidEnv({ FERRUM_AUTH_MODE: mode, FERRUM_TRUSTED_PROXY_SECRET: 'p'.repeat(40) });
      const { loadConfig } = await loadModule();
      expect(() => loadConfig(), mode).toThrow('FERRUM_AUTH_MODE must be static or trusted-proxy');
    }
  });

  it('refuses runtime settings without an origin allowlist at startup', async () => {
    setValidEnv({ FERRUM_ALLOW_RUNTIME_SETTINGS: 'true' });
    const { loadConfig } = await loadModule();
    expect(() => loadConfig()).toThrow('FERRUM_ADMIN_ALLOWED_ORIGINS is required when runtime settings are enabled');
  });

  it('rejects non-integer, non-finite, negative, and out-of-range numeric settings', async () => {
    for (const [name, value] of [
      ['FERRUM_JWT_TTL', 'NaN'],
      ['FERRUM_CONNECT_TIMEOUT', '-1'],
      ['FERRUM_READ_TIMEOUT', '1.5'],
      ['FERRUM_WRITE_TIMEOUT', 'Infinity'],
      ['PORT', '70000'],
    ]) {
      clearTestEnv();
      setValidEnv({ [name]: value });
      const { loadConfig } = await loadModule();
      expect(() => loadConfig()).toThrow(new RegExp(name));
    }
  });

  it('rejects a token TTL above the configured gateway maximum', async () => {
    setValidEnv({ FERRUM_JWT_TTL: '3601', FERRUM_JWT_MAX_TTL: '3600' });
    const { loadConfig } = await loadModule();
    expect(() => loadConfig()).toThrow(MUST_NOT_EXCEED_PATTERN);
  });

  // GHSA-hpqf-v945-35qp: an unedited copy of the starter's .env.example must
  // never start a BFF, in production or anywhere else.
  it('refuses the .env.example placeholder secrets in every mode', async () => {
    const shipped = shippedStarterSecrets();
    expect(Object.keys(shipped).sort()).toEqual(['FERRUM_JWT_SECRET', 'FERRUM_TRUSTED_PROXY_SECRET']);

    for (const [name, value] of Object.entries(shipped)) {
      clearTestEnv();
      setProductionEnv({ [name]: value });
      let { loadConfig } = await loadModule();
      expect(() => loadConfig()).toThrow(STILL_THE_PLACEHOLDER_PATTERN);
      expect(() => loadConfig()).toThrow(new RegExp(name));

      clearTestEnv();
      setValidEnv({
        FERRUM_AUTH_MODE: 'trusted-proxy',
        FERRUM_BFF_AUTH_TOKEN: undefined,
        FERRUM_TRUSTED_PROXY_SECRET: 'p'.repeat(40),
        [name]: value,
      });
      ({ loadConfig } = await loadModule());
      expect(() => loadConfig()).toThrow(STILL_THE_PLACEHOLDER_PATTERN);
    }

    // Any spelling of the placeholder, and the static token too.
    for (const value of ['REPLACE_ME-0123456789abcdef0123456789abcdef', 'xx-replaceme-0123456789abcdef0123456789']) {
      clearTestEnv();
      setValidEnv({ FERRUM_BFF_AUTH_TOKEN: value });
      const { loadConfig } = await loadModule();
      expect(() => loadConfig()).toThrow(STILL_THE_PLACEHOLDER_PATTERN);
    }
  });

  // #819: docs/deployment.md says exactly which secrets the placeholder check
  // reads and that an empty optional variable takes its default.
  it('checks only the active auth mode secret for placeholders, as documented', async () => {
    const placeholder = 'replace-me-with-at-least-32-random-characters';

    clearTestEnv();
    setValidEnv({
      FERRUM_AUTH_MODE: 'trusted-proxy',
      FERRUM_TRUSTED_PROXY_SECRET: 'p'.repeat(40),
      FERRUM_BFF_AUTH_TOKEN: placeholder,
    });
    let { loadConfig } = await loadModule();
    expect(() => loadConfig()).not.toThrow();

    clearTestEnv();
    setValidEnv({ FERRUM_TRUSTED_PROXY_SECRET: placeholder });
    ({ loadConfig } = await loadModule());
    expect(() => loadConfig()).not.toThrow();

    // The secret the active mode reads is always checked.
    clearTestEnv();
    setValidEnv({ FERRUM_BFF_AUTH_TOKEN: placeholder });
    ({ loadConfig } = await loadModule());
    expect(() => loadConfig()).toThrow(STILL_THE_PLACEHOLDER_PATTERN);
  });

  it('treats an empty optional variable as unset, as documented', async () => {
    clearTestEnv();
    setValidEnv({ FERRUM_JWT_ISSUER: '', FERRUM_JWT_ROLE: '   ' });
    const { loadConfig } = await loadModule();
    const config = loadConfig();
    expect(config.jwtIssuer).toBe('ferrum-edge');
    expect(config.jwtRole).toBe('admin');

    // The documented exception: a set-but-empty namespace grant list is
    // malformed in every mode, never the same as unset.
    clearTestEnv();
    setProductionEnv({ FERRUM_JWT_NAMESPACES: '' });
    const { loadConfig: loadTrustedProxy } = await loadModule();
    expect(() => loadTrustedProxy()).toThrow(FERRUM_JWT_NAMESPACES_MUST_LIST_PATTERN);
  });

  it('refuses the published development example secrets in production only', async () => {
    const examples = {
      FERRUM_JWT_SECRET: 'dev-secret-at-least-32-characters-long',
      FERRUM_TRUSTED_PROXY_SECRET: 'dev-bff-token-at-least-32-characters-long',
    };
    for (const [name, value] of Object.entries(examples)) {
      clearTestEnv();
      setProductionEnv({ [name]: value });
      const { loadConfig } = await loadModule();
      expect(() => loadConfig()).toThrow(PUBLISHED_DEVELOPMENT_EXAMPLE_PATTERN);
    }

    // Static auth under the production override is still production.
    clearTestEnv();
    setValidEnv({
      NODE_ENV: 'production',
      FERRUM_ALLOW_INSECURE_STATIC_AUTH: 'true',
      FERRUM_BFF_AUTH_TOKEN: 'dev-bff-token-at-least-32-characters-long',
    });
    let { loadConfig } = await loadModule();
    expect(() => loadConfig()).toThrow(PUBLISHED_DEVELOPMENT_EXAMPLE_PATTERN);

    // The local development instructions keep working.
    clearTestEnv();
    setValidEnv({
      FERRUM_JWT_SECRET: 'dev-secret-at-least-32-characters-long',
      FERRUM_BFF_AUTH_TOKEN: 'dev-bff-token-at-least-32-characters-long',
    });
    ({ loadConfig } = await loadModule());
    expect(loadConfig().authMode).toBe('static');
  });

  it('fails closed on static authentication in production', async () => {
    setValidEnv({ NODE_ENV: 'production' });
    const { loadConfig } = await loadModule();
    expect(() => loadConfig()).toThrow(STATIC_AUTHENTICATION_IS_DISABLED_PATTERN);
  });

  it('allows an explicit development-only static production override', async () => {
    setValidEnv({ NODE_ENV: 'production', FERRUM_ALLOW_INSECURE_STATIC_AUTH: 'true' });
    const { loadConfig } = await loadModule();
    expect(loadConfig().authMode).toBe('static');
  });

  it('supports trusted-proxy production auth without a browser bearer token', async () => {
    setValidEnv({
      NODE_ENV: 'production',
      FERRUM_AUTH_MODE: 'trusted-proxy',
      FERRUM_BFF_AUTH_TOKEN: undefined,
      FERRUM_TRUSTED_PROXY_SECRET: 'p'.repeat(40),
    });
    const { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({ authMode: 'trusted-proxy', bffAuthToken: undefined });
  });

  it('defaults HSTS to on wherever Secure cookies are on (#589)', async () => {
    setProductionEnv();
    let { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({ secureCookies: true, enableHsts: true });

    clearTestEnv();
    setProductionEnv({ FERRUM_ENABLE_HSTS: 'false' });
    ({ loadConfig } = await loadModule());
    expect(loadConfig()).toMatchObject({ secureCookies: true, enableHsts: false });

    // A plain-HTTP production deployment turns Secure cookies off, and HSTS with them.
    clearTestEnv();
    setProductionEnv({ FERRUM_SECURE_COOKIES: 'false' });
    ({ loadConfig } = await loadModule());
    expect(loadConfig()).toMatchObject({ secureCookies: false, enableHsts: false });

    clearTestEnv();
    setValidEnv();
    ({ loadConfig } = await loadModule());
    expect(loadConfig()).toMatchObject({ secureCookies: false, enableHsts: false });

    clearTestEnv();
    setValidEnv({ FERRUM_ENABLE_HSTS: 'true' });
    ({ loadConfig } = await loadModule());
    expect(loadConfig()).toMatchObject({ secureCookies: false, enableHsts: true });
  });

  it('classifies only https and literal loopback plaintext as secure admin origins', async () => {
    const { isSecureAdminOrigin } = await loadModule();
    for (const origin of SECURE_ORIGINS) expect(isSecureAdminOrigin(origin), origin).toBe(true);
    for (const origin of [...REMOTE_PLAINTEXT_ORIGINS, 'ftp://localhost', 'not a url']) {
      expect(isSecureAdminOrigin(origin), origin).toBe(false);
    }
  });

  it('refuses a plaintext admin origin to another host in production', async () => {
    for (const url of REMOTE_PLAINTEXT_ORIGINS) {
      clearTestEnv();
      setProductionEnv({ FERRUM_ADMIN_URL: url });
      const { loadConfig } = await loadModule();
      expect(() => loadConfig(), url).toThrow(FERRUM_ADMIN_URL_HTTPS_UNLESS_LOOPBACK_PATTERN);
    }
  });

  it('accepts https and literal loopback plaintext admin origins in production', async () => {
    for (const url of SECURE_ORIGINS) {
      clearTestEnv();
      setProductionEnv({ FERRUM_ADMIN_URL: url });
      const { loadConfig } = await loadModule();
      expect(loadConfig().adminUrl, url).toBe(new URL(url).origin);
      expect(loadConfig().requireSecureAdminOrigin).toBe(true);
    }
  });

  it('permits remote plaintext in production only through the explicit override', async () => {
    setProductionEnv({
      FERRUM_ADMIN_URL: 'http://gateway.internal:9000',
      FERRUM_ALLOW_INSECURE_ADMIN_HTTP: 'true',
    });
    const allowed = await loadModule();
    expect(allowed.loadConfig()).toMatchObject({
      adminUrl: 'http://gateway.internal:9000',
      requireSecureAdminOrigin: false,
    });

    for (const value of ['false', 'yes', '1']) {
      clearTestEnv();
      setProductionEnv({
        FERRUM_ADMIN_URL: 'http://gateway.internal:9000',
        FERRUM_ALLOW_INSECURE_ADMIN_HTTP: value,
      });
      const { loadConfig } = await loadModule();
      expect(() => loadConfig(), value).toThrow(ADMIN_URL_OR_INSECURE_HTTP_PATTERN);
    }
  });

  it('requires TLS verification for a remote production admin URL', async () => {
    setProductionEnv({
      FERRUM_ADMIN_URL: 'https://gateway.internal:9443',
      FERRUM_TLS_VERIFY: 'false',
    });
    const { loadConfig } = await loadModule();
    expect(() => loadConfig()).toThrow(FERRUM_TLS_VERIFY_REQUIRED_PATTERN);

    clearTestEnv();
    setProductionEnv({ FERRUM_TLS_VERIFY: 'false' });
    const loopback = await loadModule();
    expect(loopback.loadConfig().tlsVerify).toBe(false);

    clearTestEnv();
    setProductionEnv({
      FERRUM_ADMIN_URL: 'https://gateway.internal:9443',
      FERRUM_TLS_VERIFY: 'false',
      FERRUM_ALLOW_INSECURE_ADMIN_HTTP: 'true',
    });
    const overridden = await loadModule();
    expect(overridden.loadConfig().tlsVerify).toBe(false);
  });

  it('leaves plaintext admin origins to the operator outside production', async () => {
    setValidEnv({ FERRUM_ADMIN_URL: 'http://gateway.internal:9000' });
    const { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({
      adminUrl: 'http://gateway.internal:9000',
      requireSecureAdminOrigin: false,
    });
  });

  it('refuses a remote plaintext runtime origin allowlist entry in production', async () => {
    setProductionEnv({
      FERRUM_ALLOW_RUNTIME_SETTINGS: 'true',
      FERRUM_ADMIN_ALLOWED_ORIGINS: 'https://gateway.example,http://gateway.internal:9000',
    });
    const { loadConfig } = await loadModule();
    expect(() => loadConfig()).toThrow(FERRUM_ADMIN_ALLOWED_ORIGINS_HTTPS_PATTERN);
  });

  it('refuses a remote plaintext runtime admin origin in production before the allowlist', async () => {
    setProductionEnv({
      FERRUM_ALLOW_RUNTIME_SETTINGS: 'true',
      FERRUM_ADMIN_ALLOWED_ORIGINS: 'https://gateway.example',
    });
    const { loadConfig, updateRuntimeConfig } = await loadModule();
    await expect(updateRuntimeConfig({ adminUrl: 'http://gateway.internal:9000' }))
      .rejects.toThrow(ADMIN_URL_HTTPS_UNLESS_LOOPBACK_PATTERN);
    expect(loadConfig().adminUrl).toBe('http://127.0.0.1:9000');
    await updateRuntimeConfig({ adminUrl: 'https://gateway.example' });
    expect(loadConfig().adminUrl).toBe('https://gateway.example');
  });

  it('refuses disabling TLS verification for a remote production runtime admin URL', async () => {
    setProductionEnv({
      FERRUM_ADMIN_URL: 'https://gateway.internal:9443',
      FERRUM_ALLOW_RUNTIME_SETTINGS: 'true',
      FERRUM_ADMIN_ALLOWED_ORIGINS: 'https://gateway.internal:9443',
    });
    const { loadConfig, updateRuntimeConfig } = await loadModule();
    await expect(updateRuntimeConfig({ tlsVerify: false }))
      .rejects.toThrow(FERRUM_TLS_VERIFY_REQUIRED_PATTERN);
    expect(loadConfig().tlsVerify).toBe(true);
  });

  it('blocks a remote runtime admin URL when TLS verification is disabled', async () => {
    setProductionEnv({
      FERRUM_TLS_VERIFY: 'false',
      FERRUM_ALLOW_RUNTIME_SETTINGS: 'true',
      FERRUM_ADMIN_ALLOWED_ORIGINS: 'https://gateway.internal:9443',
    });
    const { loadConfig, updateRuntimeConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({
      adminUrl: 'http://127.0.0.1:9000',
      tlsVerify: false,
    });

    await expect(updateRuntimeConfig({ adminUrl: 'https://gateway.internal:9443' }))
      .rejects.toThrow(FERRUM_TLS_VERIFY_REQUIRED_PATTERN);
    expect(loadConfig().adminUrl).toBe('http://127.0.0.1:9000');
  });

  it('allows a remote runtime admin URL with the insecure transport override', async () => {
    setProductionEnv({
      FERRUM_TLS_VERIFY: 'false',
      FERRUM_ALLOW_INSECURE_ADMIN_HTTP: 'true',
      FERRUM_ALLOW_RUNTIME_SETTINGS: 'true',
      FERRUM_ADMIN_ALLOWED_ORIGINS: 'https://gateway.internal:9443',
    });
    const { loadConfig, updateRuntimeConfig } = await loadModule();

    await updateRuntimeConfig({ adminUrl: 'https://gateway.internal:9443' });
    expect(loadConfig()).toMatchObject({
      adminUrl: 'https://gateway.internal:9443',
      tlsVerify: false,
    });
  });

  it('normalizes distinct custom trusted-proxy header names', async () => {
    setProductionEnv({
      FERRUM_TRUSTED_PROXY_USER_HEADER: 'X-Registry-User',
      FERRUM_TRUSTED_PROXY_ROLE_HEADER: 'X-Registry-Role',
      FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER: 'X-Registry-Grants',
    });
    const { loadConfig } = await loadModule();
    expect(loadConfig()).toMatchObject({
      trustedProxyUserHeader: 'x-registry-user',
      trustedProxyRoleHeader: 'x-registry-role',
      trustedProxyNamespacesHeader: 'x-registry-grants',
    });
  });

  it('refuses every pair of colliding identity headers, ignoring case', async () => {
    const collisions: Record<string, string>[] = [
      // The fixed proof header against each configurable assertion.
      { FERRUM_TRUSTED_PROXY_USER_HEADER: 'X-Ferrum-Auth-Secret' },
      { FERRUM_TRUSTED_PROXY_ROLE_HEADER: 'X-FERRUM-AUTH-SECRET' },
      { FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER: 'x-ferrum-auth-SECRET' },
      // Each configurable pair, against a default and with both customized.
      { FERRUM_TRUSTED_PROXY_USER_HEADER: 'X-Ferrum-Role' },
      { FERRUM_TRUSTED_PROXY_USER_HEADER: 'X-Ferrum-Namespaces' },
      { FERRUM_TRUSTED_PROXY_ROLE_HEADER: 'X-Forwarded-User' },
      { FERRUM_TRUSTED_PROXY_ROLE_HEADER: 'X-Ferrum-Namespaces' },
      { FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER: 'X-FORWARDED-USER' },
      { FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER: 'X-Ferrum-ROLE' },
      {
        FERRUM_TRUSTED_PROXY_USER_HEADER: 'X-Team-Assertion',
        FERRUM_TRUSTED_PROXY_ROLE_HEADER: 'x-team-assertion',
      },
      {
        FERRUM_TRUSTED_PROXY_USER_HEADER: 'X-Team-Assertion',
        FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER: 'X-TEAM-ASSERTION',
      },
      {
        FERRUM_TRUSTED_PROXY_ROLE_HEADER: 'X-Team-Assertion',
        FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER: 'x-Team-assertion',
      },
    ];
    for (const overrides of collisions) {
      clearTestEnv();
      setProductionEnv(overrides);
      const { loadConfig } = await loadModule();
      expect(() => loadConfig(), JSON.stringify(overrides)).toThrow(MUST_NOT_REUSE_PATTERN);
    }
  });

  it('refuses identity header names that HTTP or the BFF reserves', async () => {
    const { RESERVED_IDENTITY_HEADERS } = await loadModule();
    const { GATEWAY_TARGET_HEADER } = await import('./gateway-target.js');
    for (const header of [
      'authorization',
      'cookie',
      'host',
      'connection',
      'transfer-encoding',
      'proxy-authorization',
      'content-type',
      'content-length',
      'x-csrf-token',
      'x-ferrum-namespace',
      'if-match',
      GATEWAY_TARGET_HEADER,
    ]) {
      expect(RESERVED_IDENTITY_HEADERS.has(header), header).toBe(true);
    }

    for (const setting of [
      'FERRUM_TRUSTED_PROXY_USER_HEADER',
      'FERRUM_TRUSTED_PROXY_ROLE_HEADER',
      'FERRUM_TRUSTED_PROXY_NAMESPACES_HEADER',
    ]) {
      for (const header of [
        'Authorization',
        'Cookie',
        'X-CSRF-Token',
        'X-Ferrum-Namespace',
        'X-Foundry-Gateway-Target',
      ]) {
        clearTestEnv();
        setProductionEnv({ [setting]: header });
        const { loadConfig } = await loadModule();
        expect(() => loadConfig(), `${setting}=${header}`).toThrow(new RegExp(`${setting} must not be`));
      }
    }
  });

  it('keeps runtime connection mutation disabled by default', async () => {
    setValidEnv();
    const { updateRuntimeConfig } = await loadModule();
    await expect(updateRuntimeConfig({ adminUrl: 'https://gateway.example' })).rejects.toThrow(DISABLED_PATTERN);
  });

  it('allows only pre-authorized runtime gateway origins', async () => {
    setValidEnv({
      FERRUM_ALLOW_RUNTIME_SETTINGS: 'true',
      FERRUM_ADMIN_ALLOWED_ORIGINS: 'https://gateway.example',
    });
    const { loadConfig, updateRuntimeConfig } = await loadModule();
    await updateRuntimeConfig({ adminUrl: 'https://gateway.example' });
    expect(loadConfig().adminUrl).toBe('https://gateway.example');
    await expect(updateRuntimeConfig({ adminUrl: 'http://169.254.169.254' })).rejects.toThrow(ALLOW_PATTERN);
  });

  it('validates a runtime update atomically before changing any field', async () => {
    setValidEnv({
      FERRUM_ALLOW_RUNTIME_SETTINGS: 'true',
      FERRUM_ADMIN_ALLOWED_ORIGINS: 'https://gateway.example',
    });
    const { loadConfig, updateRuntimeConfig } = await loadModule();
    await expect(updateRuntimeConfig({
      adminUrl: 'https://gateway.example',
      readTimeout: -1,
    })).rejects.toThrow(READ_TIMEOUT_PATTERN);
    expect(loadConfig().adminUrl).toBe('http://127.0.0.1:9000');
  });

  // The settings route passes the parsed JSON body through, so every field can
  // arrive with any JSON type.
  it.each([
    ['adminUrl', 7],
    ['adminUrl', null],
    ['jwtIssuer', ' '],
    ['jwtIssuer', 7],
    ['jwtTtl', 3601],
    ['jwtTtl', 0],
    ['jwtTtl', '600'],
    ['jwtRole', 'superuser'],
    ['jwtAudience', { aud: 'edge' }],
    ['jwtAudience', ['edge-admin', 7]],
    ['jwtAudience', null],
    ['tlsCaPath', 7],
    ['tlsCaPath', '/etc/ssl/ca.pem'],
    ['tlsVerify', 'false'],
    ['tlsVerify', null],
    ['connectTimeout', 99],
    ['readTimeout', 3_600_001],
    ['writeTimeout', Number.NaN],
  ])('refuses runtime %s %j and applies nothing else from the update', async (field, value) => {
    setValidEnv({
      FERRUM_ALLOW_RUNTIME_SETTINGS: 'true',
      FERRUM_ADMIN_ALLOWED_ORIGINS: 'https://gateway.example',
      FERRUM_JWT_MAX_TTL: '3600',
    });
    const { getRuntimeConfig, registerRuntimeConfigListener, updateRuntimeConfig } = await loadModule();
    const before = getRuntimeConfig();
    const published = vi.fn();
    registerRuntimeConfigListener(published);
    await expect(updateRuntimeConfig({
      adminUrl: 'https://gateway.example', jwtIssuer: 'must-not-apply', [field]: value,
    })).rejects.toThrow(field === 'tlsCaPath' && typeof value === 'string' ? 'FERRUM_TLS_CA_ROOT' : field);
    expect(getRuntimeConfig()).toEqual(before);
    expect(published).not.toHaveBeenCalled();
  });

  it('returns defensive copies of namespace and network policy arrays', async () => {
    setValidEnv({
      FERRUM_JWT_NAMESPACES: 'tenant-a',
      FERRUM_ADMIN_ALLOWED_CIDRS: '10.0.0.0/8',
    });
    const { loadConfig } = await loadModule();
    const first = loadConfig();
    first.jwtNamespaces?.push('attacker');
    first.adminAllowedCidrs.push('0.0.0.0/0');
    expect(loadConfig().jwtNamespaces).toEqual(['tenant-a']);
    expect(loadConfig().adminAllowedCidrs).toEqual(['10.0.0.0/8']);
  });

  it('never exposes the signing secret or local CA path in public settings', async () => {
    setValidEnv();
    const { getPublicRuntimeConfig } = await loadModule();
    const serialized = JSON.stringify(getPublicRuntimeConfig());
    expect(serialized).not.toContain('j'.repeat(40));
    expect(getPublicRuntimeConfig()).not.toHaveProperty('jwtSecret');
    expect(getPublicRuntimeConfig()).not.toHaveProperty('tlsCaPath');
  });
});
