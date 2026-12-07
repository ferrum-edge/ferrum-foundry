/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – BFF connection settings form                      */
/* ------------------------------------------------------------------ */

import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, getApiErrorMessage, HANDLED_STATUSES } from "@/api/client";
import { isGatewayTargetRetired } from "@/api/gatewayTarget";
import { validateNamespaceName } from "@/api/namespaces";
import {
  isGatewayHealthSnapshot,
  type GatewayHealthSnapshot,
} from "../../../shared/health-snapshot.js";
import { Card } from "@/components/ui/Card";
import { Input, READ_ONLY_CLASSES } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { useCapabilities } from "@/stores/capabilities";
import { CapabilityNotice } from "@/components/shared/CapabilityGate";
import { isReadDenied, ReadDeniedNotice } from "@/components/shared/ReadState";
import {
  formatCommaList,
  missingNumberError,
  numberDraftFromInput,
  numberDraftText,
  parseCommaList,
  resolveNumberDrafts,
  type WithNumberDrafts,
} from "@/lib/formDrafts";

/* ── Types ─────────────────────────────────────────────────────────── */

interface Settings {
  authMode: "static" | "trusted-proxy";
  adminUrl: string;
  jwtIssuer: string;
  jwtTtl: number;
  jwtRole: "viewer" | "operator" | "admin";
  jwtAudience: string | string[] | undefined;
  /** Exact grants, or `["*"]` for the explicit every-namespace grant. */
  jwtNamespaces: string[];
  tlsCaConfigured: boolean;
  tlsVerify: boolean;
  connectTimeout: number;
  readTimeout: number;
  writeTimeout: number;
  runtimeSettingsEnabled: boolean;
}

// Numeric settings hold `""` while cleared so the input never snaps to `0`;
// save rejects an empty value, and the BFF enforces each field's range.
const SETTINGS_NUMBER_FIELDS = [
  ["jwtTtl", "JWT TTL"],
  ["connectTimeout", "Connect timeout"],
  ["readTimeout", "Read timeout"],
  ["writeTimeout", "Write timeout"],
] as const;
const SETTINGS_NUMBER_KEYS = SETTINGS_NUMBER_FIELDS.map(([key]) => key);
type SettingsDraft = WithNumberDrafts<Settings, (typeof SETTINGS_NUMBER_KEYS)[number]>;

/** The BFF's only spelling of a grant for every namespace. */
const NAMESPACE_WILDCARD = "*";

/**
 * Each comma-separated grant must be a valid namespace name, or the whole
 * list is the lone wildcard. An empty list is never "unrestricted".
 */
function namespaceGrantsError(text: string): string | undefined {
  const grants = parseCommaList(text);
  if (grants.length === 0) {
    return `Enter at least one namespace, or ${NAMESPACE_WILDCARD} for every namespace`;
  }
  if (grants.includes(NAMESPACE_WILDCARD)) {
    return grants.every((grant) => grant === NAMESPACE_WILDCARD)
      ? undefined
      : `${NAMESPACE_WILDCARD} grants every namespace and cannot be combined with names`;
  }
  for (const grant of grants) {
    const error = validateNamespaceName(grant);
    if (error) return `${error} ("${grant}")`;
  }
  return undefined;
}

function errorStatus(error: unknown): number | undefined {
  if (!(error instanceof Error)) return undefined;
  const status = (error as { response?: { status?: unknown } }).response?.status;
  return typeof status === "number" ? status : undefined;
}

/** Whether two grant lists name the same grants, in any order. */
function sameGrantSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((grant) => right.has(grant));
}

interface StatusResult {
  reachable: boolean;
  status?: number;
  body?: unknown;
  error?: string;
}

/**
 * The BFF's `{ reachable, status, body }` envelope for an answer with HTTP
 * `httpStatus`, or `null` when the JSON is not one: the envelope names the
 * status it was sent with, and a `503` claims `reachable` only with the
 * gateway's health snapshot as its body. Anything else at this path (an
 * intermediary's JSON, for one) is a failed test, never a green badge. The
 * result carries only the validated fields, so nothing unchecked (an object
 * `error`, say) is ever rendered.
 */
function statusEnvelope(value: unknown, httpStatus: number): StatusResult | null {
  if (typeof value !== "object" || value === null) return null;
  const { reachable, status, body } = value as Record<string, unknown>;
  if (typeof reachable !== "boolean" || status !== httpStatus) return null;
  if (httpStatus === 503 && reachable && !isGatewayHealthSnapshot(body)) return null;
  return { reachable, status: httpStatus, body };
}

/**
 * The gateway's own health verdict from a test result, when the probe reached
 * it and its (possibly namespace-projected) body still carries one.
 */
function reportedHealth(result: StatusResult): GatewayHealthSnapshot | null {
  return result.reachable && isGatewayHealthSnapshot(result.body) ? result.body : null;
}

function StatusBadge({ result }: { result: StatusResult }) {
  if (!result.reachable) {
    return (
      <Badge variant="red">
        {result.error ||
          (result.status ? `Not reachable (HTTP ${result.status})` : "Not reachable")}
      </Badge>
    );
  }
  const health = reportedHealth(result);
  // Edge answers a reachable gateway that is not ready with `503` and its
  // snapshot: the connection works, but the gateway says it is not serving.
  if (health && !health.ready) {
    return (
      <Badge variant="yellow">
        {`Connected (HTTP ${result.status}), gateway not ready: ${health.status}`}
      </Badge>
    );
  }
  return <Badge variant="green">{`Connected (HTTP ${result.status})`}</Badge>;
}

/* ================================================================== */
/*  SettingsForm                                                       */
/* ================================================================== */

export function SettingsForm() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { capabilities } = useCapabilities();
  const canWrite = capabilities.bffSettings;

  // `null` until a successful read: an unobserved response is never rendered
  // as an editable server snapshot or an invented default configuration.
  const [settings, setSettings] = useState<SettingsDraft | null>(null);
  // Namespace grants keep the operator's raw text (commas included) and are
  // parsed on save; `settings.jwtNamespaces` stays the last server value.
  const [namespaceText, setNamespaceText] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  // A terminal failed read is either a permission denial or unavailable data;
  // both render an explicit read state, never a fabricated configuration.
  const [readFailed, setReadFailed] = useState<"denied" | "unavailable" | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<StatusResult | null>(null);

  /* ── Fetch current settings ─────────────────────────────────────── */

  const adoptSettings = useCallback((data: Settings) => {
    setSettings(data);
    setNamespaceText(formatCommaList(data.jwtNamespaces));
    setErrors({});
    queryClient.setQueryData(["settings"], data);
  }, [queryClient]);

  const fetchSettings = useCallback(async () => {
    try {
      const data = await api
        .get("api/settings", {
          // A 403 renders ReadDeniedNotice inline; the global popup must not report it again.
          context: { [HANDLED_STATUSES]: [403] },
        })
        .json<Settings>();
      adoptSettings(data);
      setReadFailed(null);
    } catch (error) {
      setReadFailed(isReadDenied(error) ? "denied" : "unavailable");
    } finally {
      setLoading(false);
    }
  }, [adoptSettings]);

  async function retry() {
    setRetrying(true);
    try {
      await fetchSettings();
    } finally {
      setRetrying(false);
    }
  }

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  /* ── Field helpers ──────────────────────────────────────────────── */

  function update<K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) {
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  function checkNamespaceGrants() {
    const error = namespaceGrantsError(namespaceText);
    setErrors((prev) => {
      const next = { ...prev };
      if (error) next.jwtNamespaces = error;
      else delete next.jwtNamespaces;
      return next;
    });
  }

  /**
   * Untouched grants are omitted from the save, which leaves them unchanged.
   * Grants are a set, so text naming the same grants in another order or
   * spacing is untouched too.
   */
  function namespaceGrantsTouched(): boolean {
    if (settings === null) return false;
    return !sameGrantSet(parseCommaList(namespaceText), settings.jwtNamespaces);
  }

  function validate(): boolean {
    if (!settings) return false;
    const errs: Record<string, string> = {};
    for (const [key, label] of SETTINGS_NUMBER_FIELDS) {
      const error = missingNumberError(settings[key], label);
      if (error) errs[key] = error;
    }
    if (settings.authMode === "static" && namespaceGrantsTouched()) {
      const error = namespaceGrantsError(namespaceText);
      if (error) errs.jwtNamespaces = error;
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }

  /* ── Test connection ────────────────────────────────────────────── */

  async function handleTest() {
    setTesting(true);
    setStatus(null);
    // The status of the answer whose body is being read, for the badge.
    let httpStatus: number | undefined;
    const failed = (code: number): StatusResult => ({
      reachable: false,
      status: code,
      error: `Connection test failed (HTTP ${code})`,
    });
    try {
      // The BFF relays the gateway's HTTP status. A `503` is still an answer
      // to classify from its envelope (Edge reports a reachable gateway that
      // is not ready that way), so it is neither retried nor thrown; every
      // other failure keeps the client's retry and error handling. The body
      // is read through ky, so its timeout bounds a stalled body as well.
      const result = await api
        .get("api/settings/status", {
          throwHttpErrors: (code) => code !== 503,
          hooks: {
            afterResponse: [
              ({ response }) => {
                httpStatus = response.status;
              },
            ],
          },
        })
        .json<unknown>();
      const code = httpStatus ?? 0;
      setStatus(statusEnvelope(result, code) ?? failed(code));
    } catch (err) {
      setStatus(
        err instanceof SyntaxError && httpStatus !== undefined
          ? failed(httpStatus)
          : {
              reachable: false,
              error: err instanceof Error ? err.message : "Connection test failed",
            },
      );
    } finally {
      setTesting(false);
    }
  }

  /* ── Save settings ──────────────────────────────────────────────── */

  async function handleSave() {
    if (!settings) return;
    if (!canWrite.allowed) return;
    if (!validate()) return;
    setSaving(true);
    try {
      const {
        authMode,
        jwtRole,
        jwtNamespaces: _seededNamespaces,
        tlsCaConfigured: _tlsCaConfigured,
        runtimeSettingsEnabled: _runtimeSettingsEnabled,
        ...updates
      } = resolveNumberDrafts(settings, SETTINGS_NUMBER_KEYS);
      // Omitted grants stay unchanged on the server.
      const identity = namespaceGrantsTouched()
        ? { jwtRole, jwtNamespaces: parseCommaList(namespaceText) }
        : { jwtRole };
      const data = await api
        .put("api/settings", {
          json: authMode === "static" ? { ...updates, ...identity } : updates,
          // A 403 becomes this form's toast; the popup does not report it again.
          context: { [HANDLED_STATUSES]: [403] },
        })
        .json<Settings>();
      // A save that re-pointed the BFF retired this workspace; the gateway
      // target gate reports it and nothing here may repopulate the cache.
      if (isGatewayTargetRetired()) return;
      adoptSettings(data);
      toast("success", "Settings saved successfully");
    } catch (error) {
      // A save refused because this tab's target was replaced is not a
      // failure of the save; the gateway target gate explains it.
      if (isGatewayTargetRetired()) return;
      if (errorStatus(error) === 403) {
        toast("error", await getApiErrorMessage(error, "Failed to save settings"));
        return;
      }
      toast("error", "Failed to save settings");
    } finally {
      setSaving(false);
    }
  }

  /* ── Loading state ──────────────────────────────────────────────── */

  if (loading) {
    return (
      <Card>
        <div className="animate-pulse space-y-4">
          <div className="h-5 w-2/5 bg-bg-card-hover rounded" />
          <div className="h-10 w-full bg-bg-card-hover rounded" />
          <div className="h-10 w-full bg-bg-card-hover rounded" />
        </div>
      </Card>
    );
  }

  if (settings === null) {
    if (readFailed === "denied") {
      return <ReadDeniedNotice label="Connection settings" />;
    }
    return (
      <Card className="border-warning/40" role="status">
        <p className="text-sm text-warning">Unable to load settings</p>
        <p className="text-xs text-text-muted mt-1">
          No settings response has loaded, so the current configuration is
          unknown. No configuration values are shown here.
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="mt-3"
          loading={retrying}
          onClick={() => void retry()}
        >
          Retry
        </Button>
      </Card>
    );
  }

  /* ── Render ─────────────────────────────────────────────────────── */

  // Environment/secret-mounted configuration: shown as values, not as
  // greyed-out controls, and explained once above the fields it covers.
  const immutable = !settings.runtimeSettingsEnabled;
  // A session the capability model denies (a namespace-scoped admin) sees the
  // same values read-only; the notice above them says why.
  const locked = immutable || !canWrite.allowed;
  // Static grants are captured at login and overrides last until restart, so
  // saving exact grants leaves every later login unable to change settings.
  const scopesLaterLogins =
    !locked &&
    settings.authMode === "static" &&
    namespaceGrantsTouched() &&
    namespaceGrantsError(namespaceText) === undefined &&
    !parseCommaList(namespaceText).includes(NAMESPACE_WILDCARD);

  return (
    <div className="space-y-6">
      <CapabilityNotice verdict={canWrite} />
      {immutable && (
        <div
          role="note"
          className="flex flex-col gap-2 rounded-lg border border-border bg-bg-card px-4 py-3 sm:flex-row sm:items-center sm:gap-3"
        >
          <Badge variant="default" className="self-start whitespace-nowrap sm:self-auto">
            Read-only · set via environment
          </Badge>
          <p className="text-text-muted text-xs">
            Connection and signing settings are immutable environment/secret-mounted configuration.
          </p>
        </div>
      )}
      {/* Admin URL + TLS */}
      <Card>
        <h2 className="text-sm font-semibold text-text-primary mb-4">
          Connection
        </h2>
        <div className="space-y-4">
          <Input
            label="Admin URL"
            value={settings.adminUrl}
            onChange={(e) => update("adminUrl", e.target.value)}
            placeholder="http://localhost:9876"
            helpText="The Ferrum Admin API URL that this BFF server connects to"
            disabled={locked}
            readOnly={locked}
          />

          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-text-secondary text-sm font-medium">
              JWT Secret
            </span>
            <div className={`rounded-lg border px-3 py-2 text-sm ${READ_ONLY_CLASSES}`}>
              Configured via the <code className="font-mono text-text-secondary">FERRUM_JWT_SECRET</code> environment variable.
            </div>
            <p className="text-text-muted text-xs">
              The HS256 signing secret cannot be changed at runtime. Restart the
              BFF with an updated <code className="font-mono">FERRUM_JWT_SECRET</code> to rotate it.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="JWT Issuer"
              value={settings.jwtIssuer}
              onChange={(e) => update("jwtIssuer", e.target.value)}
              placeholder="ferrum-edge"
              helpText="JWT 'iss' claim. Must match gateway's FERRUM_ADMIN_JWT_ISSUER."
              disabled={locked}
              readOnly={locked}
            />
            <Input
              label="JWT TTL (seconds)"
              type="number"
              min={1}
              value={numberDraftText(settings.jwtTtl)}
              onChange={(e) => update("jwtTtl", numberDraftFromInput(e.target.value))}
              error={errors.jwtTtl}
              helpText="Token lifetime in seconds. Maps to FERRUM_JWT_TTL."
              disabled={locked}
              readOnly={locked}
            />
          </div>
          {settings.authMode === "trusted-proxy" && (
            <p className="text-text-secondary text-sm">
              Your identity proxy manages gateway roles and namespace grants.
              Change access there; these static login defaults do not affect
              trusted-proxy sessions.
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select
              label="Default gateway role"
              helpText="Applies to new static logins. Trusted-proxy roles come from the identity proxy."
              value={settings.jwtRole}
              onValueChange={(value) => update("jwtRole", value as Settings["jwtRole"])}
              options={[
                { value: "viewer", label: "Viewer" },
                { value: "operator", label: "Operator" },
                { value: "admin", label: "Admin" },
              ]}
              disabled={locked || settings.authMode !== "static"}
              readOnly={locked}
            />
            <Input
              label="JWT Audience"
              value={Array.isArray(settings.jwtAudience) ? settings.jwtAudience.join(", ") : settings.jwtAudience ?? ""}
              onChange={(event) => update("jwtAudience", event.target.value)}
              helpText="Optional comma-separated aud claim; leave empty unless the gateway requires it."
              placeholder={locked ? "Not set" : undefined}
              disabled={locked}
              readOnly={locked}
            />
          </div>
          <Input
            label="Namespace grants"
            value={namespaceText}
            onChange={(event) => setNamespaceText(event.target.value)}
            onBlur={checkNamespaceGrants}
            helpText="Applies to new static logins: exact comma-separated namespace grants, or * for every namespace."
            error={errors.jwtNamespaces}
            disabled={locked || settings.authMode !== "static"}
            readOnly={locked}
          />
          {scopesLaterLogins && (
            <p role="note" data-testid="scoped-login-warning" className="text-warning text-xs">
              Saving exact grants scopes every new static login to these namespaces, and a
              namespace-scoped session cannot change BFF settings, including restoring{" "}
              <code className="font-mono">{NAMESPACE_WILDCARD}</code>. Only this session, other
              sessions created before the save, or a BFF restart can change them again.
            </p>
          )}
        </div>
      </Card>

      {/* TLS */}
      {settings.adminUrl.startsWith("https") && (
        <Card>
          <h2 className="text-sm font-semibold text-text-primary mb-4">
            TLS
          </h2>
          <div className="space-y-4">
            <div className={`rounded-lg border px-3 py-2 text-sm ${READ_ONLY_CLASSES}`}>
              Custom CA bundle: {settings.tlsCaConfigured ? "configured by the server" : "not configured"}
            </div>
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.tlsVerify}
                onChange={(e) => update("tlsVerify", e.target.checked)}
                className="h-4 w-4 rounded border-border bg-bg-input accent-orange"
                disabled={locked}
              />
              <div>
                <span className="text-sm font-medium text-text-secondary">
                  TLS Verify
                </span>
                <p className="text-xs text-text-muted">
                  Verify TLS certificates when connecting to the Admin API
                </p>
              </div>
            </label>
          </div>
        </Card>
      )}

      {/* Timeouts */}
      <Card>
        <h2 className="text-sm font-semibold text-text-primary mb-4">
          Timeouts
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Input
            label="Connect Timeout (ms)"
            type="number"
            min={0}
            value={numberDraftText(settings.connectTimeout)}
            onChange={(e) => update("connectTimeout", numberDraftFromInput(e.target.value))}
            error={errors.connectTimeout}
            disabled={locked}
            readOnly={locked}
          />
          <Input
            label="Read Timeout (ms)"
            type="number"
            min={0}
            value={numberDraftText(settings.readTimeout)}
            onChange={(e) => update("readTimeout", numberDraftFromInput(e.target.value))}
            error={errors.readTimeout}
            disabled={locked}
            readOnly={locked}
          />
          <Input
            label="Write Timeout (ms)"
            type="number"
            min={0}
            value={numberDraftText(settings.writeTimeout)}
            onChange={(e) => update("writeTimeout", numberDraftFromInput(e.target.value))}
            error={errors.writeTimeout}
            disabled={locked}
            readOnly={locked}
          />
        </div>
      </Card>

      {/* Connection test */}
      <Card>
        <h2 className="text-sm font-semibold text-text-primary mb-4">
          Connection Test
        </h2>
        <div className="flex items-center gap-4 flex-wrap">
          <Button
            variant="secondary"
            onClick={handleTest}
            loading={testing}
          >
            Test Connection
          </Button>

          {status && <StatusBadge result={status} />}
        </div>
      </Card>

      {/* Actions */}
      {!immutable && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <p className="text-text-muted text-xs max-w-md">
            Overrides reset to environment values on BFF restart and are restricted to the server allowlist.
          </p>
          <Button onClick={handleSave} loading={saving} disabled={!canWrite.allowed}>
            Save Settings
          </Button>
        </div>
      )}
    </div>
  );
}
