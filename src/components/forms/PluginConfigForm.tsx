/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – Plugin Config create / edit form                  */
/* ------------------------------------------------------------------ */

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  MCP_GATEWAY_AGGREGATE_ONLY_PATHS,
  MCP_GATEWAY_TRANSPARENT_NOTE,
  readMcpGatewayMode,
  sanitizeMcpGatewayConfigForSubmit,
  switchMcpGatewayMode,
  type McpGatewayMode,
} from "@/lib/mcpGatewayConfig";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select, type SelectOptionGroup } from "@/components/ui/Select";
import { FormValidationSummary } from "./FormValidationSummary";
import { useFormValidationSummary } from "@/lib/collapsedFormValidation";
import { ReadOnlySurface } from "@/components/shared/CapabilityGate";
import type { CapabilityVerdict } from "@/lib/capabilities";
import type {
  PluginConfig,
  PluginConfigCreate,
  PluginScope,
  PluginTrigger,
} from "@/api/types";
import {
  formatPluginConfigDefault,
  formatPluginName,
  getPluginMeta,
  isInternalPlugin,
  oidcEncryptionSecretProblem,
} from "@/lib/pluginConfigDefaults";
import { ProxySearchPicker } from "@/components/forms/ProxySearchPicker";
import { PluginGuidedConfig } from "@/components/forms/PluginGuidedConfig";
import { getGuidedSchema } from "@/lib/pluginSchemas";
import { unmodelledEnumSpelling, type FieldIssue, type JsonObject } from "@/lib/pluginGuidedConfig";
import { MASKED_FIELD_NOTICE, PLUGIN_CONFIG_POINTER, removeAtPointer } from "@/api/maskedSecrets";
import {
  pluginConfigPlaceholderSites,
  pluginTriggerPlaceholderSites,
  type PlaceholderSites,
} from "@/api/maskedSecretSites";
import type { GatewayRole } from "@/lib/capabilities";

/* ------------------------------------------------------------------ */
/*  Props                                                              */
/* ------------------------------------------------------------------ */

export interface PluginFormDefaults {
  pluginName?: string;
  scope?: PluginScope;
  proxyId?: string;
  /** Pre-selected proxy IDs for proxy_group scope */
  proxyGroupIds?: string[];
}

/** What an edit form's fields were seeded from when they mounted (`onSeeded`). */
export interface PluginFormSeed {
  plugin: PluginConfig;
  proxyGroupIds: readonly string[];
}

export interface PluginConfigFormProps {
  initialData?: PluginConfig;
  defaults?: PluginFormDefaults;
  onSubmit: (data: PluginConfigCreate, proxyGroupIds?: string[]) => Promise<void>;
  isLoading: boolean;
  availablePlugins: string[];
  /** Pre-loaded proxy IDs that currently reference this plugin (edit mode, proxy_group) */
  initialProxyGroupIds?: string[];
  /** True only after all membership pages succeed; [] can then mean empty. */
  initialProxyGroupIdsLoaded?: boolean;
  /**
   * Write capability for this surface. When it is denied the form renders
   * read-only with the reason above it and refuses to submit; the gateway
   * still enforces the same rule for anything the UI has not observed.
   */
  capability?: CapabilityVerdict;
  /**
   * The page is replacing this form (a reload is in flight): every field is
   * disabled and nothing submits, so no edit is made that the reload's remount
   * would silently erase.
   */
  locked?: boolean;
  /**
   * The session's gateway role, which decides where a masked-secret
   * placeholder blocks Save (`pluginConfigPlaceholderSites`,
   * `pluginTriggerPlaceholderSites`). Unknown (`null`
   * or omitted) is treated as a non-admin role.
   */
  role?: GatewayRole | null;
  /**
   * Edit mode: called with the plugin and proxy-group membership the fields
   * were seeded from when they mount, and with `null` when they unmount. The
   * plugin page sends the membership the operator sees as a save's or
   * delete's `expected_proxy_ids` (#630), so it takes it from the seed that
   * actually mounted rather than from a read that may have changed before the
   * form appeared. Pass a stable callback: a new one reports the mount's seed
   * again.
   */
  onSeeded?: (seed: PluginFormSeed | null) => void;
}

/** A JSON draft read once. A valid `null` or non-object stays distinct from text that does not parse. */
type JsonDraft =
  | { readonly valid: true; readonly value: unknown }
  | { readonly valid: false };

function parseJsonDraft(text: string): JsonDraft {
  try {
    return { valid: true, value: JSON.parse(text) as unknown };
  } catch {
    return { valid: false };
  }
}

const NO_PLACEHOLDERS: PlaceholderSites = { blocking: [], sources: [], reserved: [], other: [] };

const ADMIN_PLACEHOLDER_NOTE =
  "These values are exactly a redaction placeholder. Your reads are not masked, " +
  "so this is what is stored, and Ferrum Edge saves it as written.";
const UNMASKED_PLACEHOLDER_NOTE =
  "These values are exactly a redaction placeholder, but your role's read does not " +
  "mask these fields, so Ferrum Edge saves them as written.";

/* ------------------------------------------------------------------ */
/*  Helper: Checkbox                                                   */
/* ------------------------------------------------------------------ */

function Checkbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="inline-flex items-center gap-2 cursor-pointer select-none has-[:disabled]:cursor-not-allowed">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="w-4 h-4 rounded border-border bg-bg-input text-orange accent-orange cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
      />
      <span className="text-sm text-text-secondary">{label}</span>
    </label>
  );
}

/* ================================================================== */
/*  PluginConfigForm                                                   */
/* ================================================================== */

export function PluginConfigForm(props: PluginConfigFormProps) {
  const membershipLoaded =
    props.initialProxyGroupIdsLoaded ?? props.initialProxyGroupIds !== undefined;

  // Mount fresh when this plugin's complete membership first arrives. Do not
  // key on the IDs themselves: refetches must preserve subsequent user edits.
  return (
    <PluginConfigFormFields
      key={JSON.stringify([props.initialData?.id, membershipLoaded])}
      {...props}
    />
  );
}

function PluginConfigFormFields({
  initialData,
  defaults,
  onSubmit,
  isLoading,
  availablePlugins,
  initialProxyGroupIds,
  capability,
  locked = false,
  role,
  onSeeded,
}: PluginConfigFormProps) {
  const denied = capability !== undefined && !capability.allowed;
  // Denied or locked: no handler may change a field or submit.
  const readOnly = denied || locked;
  const navigate = useNavigate();
  const isEdit = !!initialData;
  const formRef = useRef<HTMLFormElement>(null);
  const validationSummary = useFormValidationSummary();

  /* ---------- State ---------- */
  // Seeded once per editor identity: the parent keys this form on
  // `{ namespace, resourceId }` so a tenant or resource change remounts it,
  // while a background refetch of the same identity never rewrites fields
  // (see the refresh policy in `src/lib/editorIdentity.ts`).
  const [pluginName, setPluginName] = useState(initialData?.plugin_name ?? defaults?.pluginName ?? "");
  const [scope, setScope] = useState<PluginScope>(initialData?.scope ?? defaults?.scope ?? "global");
  const [proxyId, setProxyId] = useState(initialData?.proxy_id ?? defaults?.proxyId ?? "");
  const [proxyGroupIds, setProxyGroupIds] = useState<string[]>(
    initialProxyGroupIds ?? defaults?.proxyGroupIds ?? [],
  );
  // What this mount's fields were seeded from, reported once per mount.
  const [seed] = useState<PluginFormSeed | null>(() =>
    initialData
      ? { plugin: initialData, proxyGroupIds: initialProxyGroupIds ?? defaults?.proxyGroupIds ?? [] }
      : null,
  );
  useEffect(() => {
    if (!seed || !onSeeded) return;
    const report = onSeeded;
    report(seed);
    return () => report(null);
  }, [seed, onSeeded]);
  const [enabled, setEnabled] = useState(initialData?.enabled ?? true);
  const [priorityOverride, setPriorityOverride] = useState<number | "">(
    initialData?.priority_override ?? "",
  );
  const [configJson, setConfigJson] = useState(() =>
    initialData
      ? JSON.stringify(initialData.config, null, 2)
      : formatPluginConfigDefault(defaults?.pluginName ?? ""),
  );
  // Every reader below shares this one parse of the draft, and none may
  // change it: an edit writes new text.
  const configDraft = useMemo(() => parseJsonDraft(configJson), [configJson]);
  // Track whether the user has manually edited the config textarea
  const [userEditedConfig, setUserEditedConfig] = useState(false);
  // Guided editing is opt-out, not opt-in: an operator who wants JSON gets it
  // with one click, and the raw editor remains the complete surface.
  const [configMode, setConfigMode] = useState<"guided" | "json">("guided");
  const [guidedIssues, setGuidedIssues] = useState<FieldIssue[]>([]);
  // Remount the guided fields when the plugin changes or the operator returns
  // from the JSON editor, so they re-read the configuration as it now stands.
  const [guidedGeneration, setGuidedGeneration] = useState(0);
  // Aggregate-only state captured when the config leaves aggregate mode;
  // `null` until something has been captured (see `switchMcpGatewayMode`).
  const mcpAggregateStashRef = useRef<Record<string, unknown> | null>(null);

  /* ---------- Trigger (optional per-instance execution predicate) --- */
  const [triggerEnabled, setTriggerEnabled] = useState(!!initialData?.trigger);
  const [triggerJson, setTriggerJson] = useState(() =>
    initialData?.trigger
      ? JSON.stringify(initialData.trigger, null, 2)
      : JSON.stringify(
          { when: { match: { path: { prefix: ["/api/"] } } } },
          null,
          2,
        ),
  );
  // `null` while the trigger is off: its text is then neither read nor sent.
  const triggerDraft = useMemo(
    () => (triggerEnabled ? parseJsonDraft(triggerJson) : null),
    [triggerEnabled, triggerJson],
  );

  /* ---------- Validation ---------- */
  const [errors, setErrors] = useState<Record<string, string>>({});

  const validate = (): boolean => {
    const errs: Record<string, string> = {};
    if (!pluginName) errs.plugin_name = "Plugin name is required";
    if (scope === "proxy" && !proxyId.trim()) errs.proxy_id = "A proxy is required for proxy scope";
    if (scope === "proxy_group" && proxyGroupIds.length === 0) {
      errs.proxy_group = "Select at least one proxy for proxy group scope";
    }
    if (priorityOverride !== "" && (Number(priorityOverride) < 0 || Number(priorityOverride) > 10000)) {
      errs.priority_override = "Must be between 0 and 10000";
    }
    if (!configDraft.valid) {
      errs.config = "Invalid JSON";
    } else if (pluginName === "oidc_relying_party" && enabled) {
      const secretProblem = oidcEncryptionSecretProblem(configDraft.value);
      if (secretProblem) errs.config = secretProblem;
    }
    // Guided validation is assistance before submission; the gateway is still
    // the authority. Blocking here keeps a value the schema rejects — a
    // half-typed number, an out-of-range window — from becoming a 400.
    if (guidedActive && guidedIssues.length > 0) {
      errs.config = `${guidedIssues.length} field${
        guidedIssues.length === 1 ? "" : "s"
      } need attention before this can be saved`;
    }
    // A placeholder from a masked read cannot be written back: Edge refuses it
    // (ferrum-edge#5925), and an older gateway would store it as the secret.
    if (!errs.config && blockingSites.length > 0) {
      const count = blockingSites.length;
      errs.config = maskedSites.length === count
        ? `${count} field${count === 1 ? " is" : "s are"} hidden from your role. Re-enter or ` +
          `clear ${count === 1 ? "it" : "each"} before this can be saved.`
        : `${count} field${count === 1 ? " carries" : "s carry"} the [REDACTED] placeholder, ` +
          "which Ferrum Edge refuses from your role. Enter a real value for each (or clear " +
          "a hidden secret where offered) before this can be saved.";
    }
    if (triggerDraft) {
      if (!triggerDraft.valid) {
        errs.trigger = "Invalid JSON";
      } else {
        const parsed = triggerDraft.value as PluginTrigger | null;
        if (!parsed || typeof parsed !== "object" || !parsed.when) {
          errs.trigger = 'Trigger must be an object with a "when" predicate node';
        }
      }
      // A trigger operand masked by the read (Edge main withholds header,
      // query and cookie values from non-admin roles) cannot be written back.
      if (!errs.trigger && triggerBlockingSites.length > 0) {
        const count = triggerBlockingSites.length;
        errs.trigger =
          `${count} trigger value${count === 1 ? " is" : "s are"} hidden from your role. ` +
          `Re-enter ${count === 1 ? "it" : "each"}, or turn the trigger off, before this ` +
          "can be saved.";
      }
    }
    setErrors(errs);
    const ok = Object.keys(errs).length === 0;
    if (!ok) {
      validationSummary.onValidationFailed(errs, formRef.current);
    } else {
      validationSummary.clearValidationSummary();
    }
    return ok;
  };

  /* ---------- Submit ---------- */

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    // validate() has refused a draft that does not parse.
    if (!validate() || !configDraft.valid) return;

    const config = pluginName === "mcp_gateway"
      ? sanitizeMcpGatewayConfigForSubmit(configDraft.value)
      : (configDraft.value as Record<string, unknown>);

    const data: PluginConfigCreate = {
      plugin_name: pluginName,
      scope,
      config,
      enabled,
      ...(scope === "proxy" && proxyId && { proxy_id: proxyId }),
      ...(priorityOverride !== "" && { priority_override: Number(priorityOverride) }),
      trigger: triggerDraft?.valid ? (triggerDraft.value as PluginTrigger) : null,
    };

    await onSubmit(data, scope === "proxy_group" ? proxyGroupIds : undefined);
  };

  /* ---------- Helpers ---------- */

  // Group by category so the picker reads like a catalog instead of one flat
  // ~80-entry list; the group heading carries the category, so an option label
  // is just the plugin's display name. Internal (__-prefixed) plugins are
  // gateway-injected and never user-configurable.
  const pluginGroups = useMemo<SelectOptionGroup[]>(() => {
    const byCategory = new Map<string, SelectOptionGroup>();
    for (const plugin of availablePlugins) {
      if (isInternalPlugin(plugin)) continue;
      const { category } = getPluginMeta(plugin);
      let group = byCategory.get(category);
      if (!group) {
        group = { label: category, options: [] };
        byCategory.set(category, group);
      }
      group.options.push({ value: plugin, label: formatPluginName(plugin) });
    }
    const groups = [...byCategory.values()].sort((a, b) =>
      a.label.localeCompare(b.label),
    );
    for (const group of groups) {
      group.options.sort((a, b) => a.label.localeCompare(b.label));
    }
    return groups;
  }, [availablePlugins]);

  const selectedMeta = pluginName ? getPluginMeta(pluginName) : undefined;

  /* ---------- Guided configuration ---------- */
  const guidedSchema = pluginName ? getGuidedSchema(pluginName) : undefined;
  const parsedConfig = useMemo<JsonObject | null>(() => {
    if (!configDraft.valid) return null;
    const { value } = configDraft;
    // `null` is a valid config for plugins whose schema admits it; the
    // guided view edits it as the empty object it stands for.
    if (value === null) return {};
    return typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
  }, [configDraft]);
  // A configuration the descriptors cannot represent is a supported outcome,
  // not a failure: the editor says why and keeps the raw JSON surface.
  const guidedUnsupported = useMemo(() => {
    if (!guidedSchema) return null;
    if (parsedConfig === null) return "This configuration is not a JSON object.";
    return (
      guidedSchema.unsupported(parsedConfig) ??
      unmodelledEnumSpelling(guidedSchema, parsedConfig)
    );
  }, [guidedSchema, parsedConfig]);
  const guidedAvailable = Boolean(guidedSchema) && guidedUnsupported === null;
  const guidedActive = guidedAvailable && configMode === "guided";

  /* ---------- Masked secrets (ferrum-edge#5925) ---------- */
  // A non-admin read puts a placeholder where a stored secret is withheld, and
  // the editors are seeded from that read. A placeholder at a site Edge would
  // refuse for this role blocks Save. A masked secret may be re-entered or
  // cleared. A TLS source the gateway loads material from, and the exact
  // `[REDACTED]` Edge main reserves in any string (ferrum-edge#7054), can only
  // be re-entered: clearing would drop a source, or a value that was never a
  // secret, from the full-replacement save. A URL-shaped placeholder anywhere
  // else is only pointed out, since Edge stores it as written.
  const placeholderSites = useMemo(() => {
    if (!configDraft.valid) return NO_PLACEHOLDERS;
    try {
      return pluginConfigPlaceholderSites(pluginName, configDraft.value, role);
    } catch {
      return NO_PLACEHOLDERS;
    }
  }, [configDraft, pluginName, role]);
  const blockingSites = placeholderSites.blocking;
  // The trigger's header, query and cookie operands, which Edge main masks
  // for a non-admin role. Only re-entered: an `exact` or `prefix` entry left
  // out is not a predicate Edge accepts. Turning the trigger off removes it.
  const triggerPlaceholderSites = useMemo(() => {
    if (!triggerDraft?.valid) return NO_PLACEHOLDERS;
    try {
      return pluginTriggerPlaceholderSites(triggerDraft.value, role);
    } catch {
      return NO_PLACEHOLDERS;
    }
  }, [triggerDraft, role]);
  const triggerBlockingSites = triggerPlaceholderSites.blocking;
  const sourceSites = placeholderSites.sources;
  const reservedSites = placeholderSites.reserved;
  const maskedSites = blockingSites.filter(
    (pointer) => !sourceSites.includes(pointer) && !reservedSites.includes(pointer),
  );

  // PUT is a full replace, so omitting the field deletes the stored secret.
  const clearMaskedSite = (pointer: string) => {
    if (readOnly || !configDraft.valid) return;
    const next = removeAtPointer(configDraft.value, pointer.slice(PLUGIN_CONFIG_POINTER.length)) ?? {};
    setConfigJson(JSON.stringify(next, null, 2));
    setUserEditedConfig(true);
    // The guided fields keep their own draft; remount them on the result.
    setGuidedGeneration((value) => value + 1);
    setErrors(({ config: _config, ...rest }) => rest);
  };

  const numVal = (v: number | ""): string => (v === "" ? "" : String(v));

  const currentDefault = useMemo(() => formatPluginConfigDefault(pluginName), [pluginName]);
  const configMatchesDefault = configJson === currentDefault;

  const resetConfigToPluginDefault = () => {
    mcpAggregateStashRef.current = null;
    setConfigJson(currentDefault);
    setUserEditedConfig(false);
    // The guided fields keep their own local draft and validation state;
    // remount them so they reflect the default config immediately.
    setGuidedGeneration((value) => value + 1);
    setErrors(({ config: _config, ...remainingErrors }) => remainingErrors);
  };

  const parsedMcpGatewayConfig = pluginName === "mcp_gateway" && configDraft.valid
    ? (configDraft.value as Record<string, unknown> | null)
    : null;

  const mcpGatewayMode = parsedMcpGatewayConfig
    ? readMcpGatewayMode(parsedMcpGatewayConfig)
    : "aggregate_router";

  const handleMcpGatewayModeChange = (nextMode: McpGatewayMode) => {
    if (!parsedMcpGatewayConfig || nextMode === mcpGatewayMode) return;
    const { config, stash } = switchMcpGatewayMode(
      parsedMcpGatewayConfig,
      nextMode,
      mcpAggregateStashRef.current,
    );
    mcpAggregateStashRef.current = stash;
    setConfigJson(JSON.stringify(config, null, 2));
    setUserEditedConfig(true);
    setErrors(({ config: _config, ...remainingErrors }) => remainingErrors);
  };

  // An aggregate-only field typed in transparent mode stays in the textarea as
  // written: submit strips it (`sanitizeMcpGatewayConfigForSubmit`), and a
  // switch back to aggregate mode merges it over the stash.

  // Picking a plugin in create mode reseeds its default config in the same
  // update, so the guided editor (keyed on the plugin name) never mounts
  // against the previous plugin's config and captures that as its base.
  const selectPlugin = (next: string) => {
    setPluginName(next);
    if (isEdit || !next) return;
    mcpAggregateStashRef.current = null;
    setConfigJson(formatPluginConfigDefault(next));
    setUserEditedConfig(false);
  };

  /* ================================================================ */
  /*  Render                                                           */
  /* ================================================================ */

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="space-y-0">
      <ReadOnlySurface verdict={capability}>
        <fieldset disabled={locked} aria-busy={locked || undefined} className="contents">
        {/* ── Basic Fields ── */}
        <div className="border-b border-border/50 py-4">
          <h3 className="text-sm font-semibold text-text-primary mb-4">Plugin Configuration</h3>
          <div className="space-y-4">
            <Select
              label="Plugin Name"
              value={pluginName}
              onValueChange={selectPlugin}
              groups={pluginGroups}
              placeholder="Select a plugin..."
              error={errors.plugin_name}
              helpText={selectedMeta?.description}
              disabled={isEdit}
            />

            <Select
              label="Scope"
              value={scope}
              disabled={readOnly}
              onValueChange={(v) => {
                if (readOnly) return;
                const next = v as PluginScope;
                setScope(next);
                // Editing another scope must not discard the existing draft.
                // Submit includes only the selections for the chosen scope.
                if (!isEdit) {
                  if (next !== "proxy") setProxyId("");
                  if (next !== "proxy_group") setProxyGroupIds([]);
                }
              }}
              options={[
                { value: "global", label: "Global" },
                { value: "proxy", label: "Proxy" },
                { value: "proxy_group", label: "Proxy Group" },
              ]}
            />

            {scope === "proxy" && (
              <ProxySearchPicker
                mode="single"
                label="Proxy"
                value={proxyId}
                onChange={setProxyId}
                error={errors.proxy_id}
                helpText="The single proxy this plugin applies to."
              />
            )}

            {scope === "proxy_group" && (
              <ProxySearchPicker
                mode="multi"
                label="Proxies"
                value={proxyGroupIds}
                onChange={setProxyGroupIds}
                error={errors.proxy_group}
                helpText="Select proxies that will share this plugin instance. Stateful plugins (e.g. rate limiting) share counters across the group."
              />
            )}

            <Checkbox label="Enabled" checked={enabled} onChange={setEnabled} />

            <Input
              label="Priority Override"
              type="number"
              value={numVal(priorityOverride)}
              onChange={(e) => {
                const raw = e.target.value;
                setPriorityOverride(raw === "" ? "" : Number(raw));
              }}
              placeholder="Optional (0-10000)"
              helpText="Lower values execute first. Leave empty for default."
              error={errors.priority_override}
            />
          </div>
        </div>

        {pluginName === "mcp_gateway" && parsedMcpGatewayConfig && (
          <div className="border-b border-border/50 py-4">
            <h3 className="text-sm font-semibold text-text-primary mb-4">MCP Gateway Mode</h3>
            <div className="space-y-3">
              <Select
                label="Mode"
                value={mcpGatewayMode}
                disabled={readOnly}
                onValueChange={(value) => {
                  if (!readOnly) handleMcpGatewayModeChange(value as McpGatewayMode);
                }}
                options={[
                  { value: "aggregate_router", label: "Aggregate router" },
                  { value: "transparent_proxy", label: "Transparent proxy" },
                ]}
                helpText="Aggregate mode exposes a merged catalog with policy controls. Transparent mode proxies upstream MCP servers directly."
              />
              {mcpGatewayMode === "transparent_proxy" && (
                <p className="text-xs text-text-muted">{MCP_GATEWAY_TRANSPARENT_NOTE}</p>
              )}
              {mcpGatewayMode === "transparent_proxy" && (
                <p className="text-xs text-text-muted">
                  Omitted in transparent mode:{" "}
                  {MCP_GATEWAY_AGGREGATE_ONLY_PATHS.join(", ")}.
                </p>
              )}
            </div>
          </div>
        )}

        {/* ── Config ── */}
        <div className="border-b border-border/50 py-4">
          {pluginName === "oidc_relying_party" && (
            <p className="mb-4 text-xs text-warning">
              Set <code className="font-mono">session.encryption_secret</code> to a unique,
              randomly generated secret before enabling this plugin. Keep the value private.
            </p>
          )}
          <div className="flex items-center justify-between gap-3 mb-4">
            <h3 className="text-sm font-semibold text-text-primary">
              {guidedActive ? "Configuration" : "Config (JSON)"}
            </h3>
            <div className="flex items-center gap-3">
              {guidedAvailable && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setConfigMode(guidedActive ? "json" : "guided");
                    if (!guidedActive) setGuidedGeneration((value) => value + 1);
                  }}
                >
                  {guidedActive ? "Edit as JSON" : "Guided fields"}
                </Button>
              )}
              {!isEdit && pluginName && userEditedConfig && !configMatchesDefault && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={resetConfigToPluginDefault}
                >
                  Reset Defaults
                </Button>
              )}
            </div>
          </div>

          {maskedSites.length > 0 && (
            <div
              role="status"
              aria-label="Fields hidden from your role"
              className="mb-4 space-y-2 rounded-lg border border-warning/30 p-3"
            >
              <p className="text-xs text-warning">
                Your role&apos;s read of this configuration shows a placeholder in
                place of each stored secret below. Saving is blocked until every
                one is re-entered or cleared. Clearing omits the field; a save
                replaces the whole configuration, so that deletes the stored
                secret.
              </p>
              <ul className="space-y-2">
                {maskedSites.map((pointer) => (
                  <li key={pointer} className="flex flex-wrap items-center gap-2 text-xs">
                    <code className="font-mono text-text-primary">{pointer}</code>
                    <span className="text-text-secondary">{MASKED_FIELD_NOTICE}</span>
                    {!denied && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        aria-label={`Clear ${pointer}`}
                        onClick={() => clearMaskedSite(pointer)}
                      >
                        Clear
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {sourceSites.length > 0 && (
            <div
              role="status"
              aria-label="TLS sources held by the gateway"
              className="mb-4 space-y-2 rounded-lg border border-warning/30 p-3"
            >
              <p className="text-xs text-warning">
                Each field below is a certificate or private-key source the gateway
                loads its TLS material from. Your role&apos;s read withholds it because
                it carries private-key material, so it shows a placeholder. Saving is
                blocked until you enter the source again: a file path, a reference
                such as k8s:// or vault://, or the PEM. It cannot be cleared here,
                because a save replaces the whole configuration and leaving it out
                would remove the source the gateway uses. Or have an admin make the
                change.
              </p>
              <ul className="space-y-2">
                {sourceSites.map((pointer) => (
                  <li key={pointer} className="text-xs">
                    <code className="font-mono text-text-primary">{pointer}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {reservedSites.length > 0 && (
            <div
              role="status"
              aria-label="Reserved placeholder values"
              className="mb-4 space-y-2 rounded-lg border border-warning/30 p-3"
            >
              <p className="text-xs text-warning">
                Ferrum Edge refuses the literal &quot;[REDACTED]&quot; anywhere in a
                plugin configuration saved by your role. Each field below holds it:
                either the stored value is that literal, or your read withheld
                private-key material there. Saving is blocked until each one holds a
                real value. It cannot be cleared here, since the field may be an
                ordinary setting the save would otherwise drop; an admin can save the
                literal.
              </p>
              <ul className="space-y-2">
                {reservedSites.map((pointer) => (
                  <li key={pointer} className="text-xs">
                    <code className="font-mono text-text-primary">{pointer}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {placeholderSites.other.length > 0 && (
            <div
              role="note"
              aria-label="Values that look like placeholders"
              className="mb-4 space-y-2 rounded-lg border border-border p-3"
            >
              <p className="text-xs text-text-secondary">
                {role === "admin" ? ADMIN_PLACEHOLDER_NOTE : UNMASKED_PLACEHOLDER_NOTE}{" "}
                If one was copied from a masked read, replace it with the real value.
              </p>
              <ul className="space-y-1">
                {placeholderSites.other.map((pointer) => (
                  <li key={pointer} className="text-xs">
                    <code className="font-mono text-text-primary">{pointer}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {guidedSchema && guidedUnsupported && (
            <p className="text-warning text-xs mb-4">
              Guided fields are unavailable for this configuration: {guidedUnsupported}{" "}
              Nothing has been changed &mdash; edit it as JSON below.
            </p>
          )}

          {guidedActive && guidedSchema && parsedConfig && (
            <>
              <PluginGuidedConfig
                key={`${pluginName}:${guidedGeneration}`}
                schema={guidedSchema}
                config={parsedConfig}
                readOnly={readOnly}
                role={role}
                onChange={(next) => {
                  setUserEditedConfig(true);
                  setConfigJson(next);
                  setErrors(({ config: _config, ...rest }) => rest);
                }}
                onIssuesChange={setGuidedIssues}
              />
              <p className="text-xs text-text-muted mt-4">
                Fields come from the pinned {guidedSchema.components.join(" and ")}{" "}
                schema. Anything this view does not model is preserved untouched
                &mdash; switch to JSON to see the whole configuration. The gateway
                still validates on save.
              </p>
              {errors.config && (
                <p role="alert" className="text-danger text-xs mt-2">
                  {errors.config}
                </p>
              )}
            </>
          )}

          {!guidedActive && (
          <div className="flex flex-col gap-1.5">
            <textarea
              aria-label="Plugin config JSON"
              value={configJson}
              onChange={(e) => {
                setUserEditedConfig(true);
                setConfigJson(e.target.value);
              }}
              rows={12}
              aria-invalid={errors.config ? true : undefined}
              aria-describedby={errors.config ? "plugin-config-error" : undefined}
              className={`bg-code-bg border rounded-lg px-3 py-2 text-text-primary text-sm font-mono placeholder:text-text-muted transition-colors duration-150 resize-y min-h-[120px] ${
                errors.config
                  ? "border-danger focus:border-danger focus:ring-1 focus:ring-danger/30"
                  : "border-border focus:border-orange focus:ring-1 focus:ring-orange/30"
              }`}
              spellCheck={false}
            />
            {!isEdit && (
              <p className="text-xs text-text-muted">
                Defaults are editable templates for the selected plugin.
              </p>
            )}
            {errors.config && (
              <p id="plugin-config-error" className="text-danger text-xs">
                {errors.config}
              </p>
            )}
          </div>
          )}
        </div>

        {/* ── Execution Trigger ── */}
        <div className="border-b border-border/50 py-4">
          <div className="flex items-center justify-between gap-3 mb-2">
            <h3 className="text-sm font-semibold text-text-primary">Execution Trigger</h3>
            <Checkbox label="Enabled" checked={triggerEnabled} onChange={setTriggerEnabled} />
          </div>
          <p className="text-xs text-text-muted mb-3">
            Optional per-instance predicate deciding when this plugin runs.
            Combine <code className="font-mono">all</code> / <code className="font-mono">any</code> /{" "}
            <code className="font-mono">not</code> nodes with <code className="font-mono">match</code>{" "}
            leaves on method, path, host, SNI, header, query, cookie, protocol,
            source CIDR, consumer, and more.
          </p>
          {triggerBlockingSites.length > 0 && (
            <div
              role="status"
              aria-label="Trigger values hidden from your role"
              className="mb-3 space-y-2 rounded-lg border border-warning/30 p-3"
            >
              <p className="text-xs text-warning">
                Your role&apos;s read of this trigger shows a placeholder in place of
                each header, query or cookie value below. Saving is blocked until
                every one is re-entered in the trigger JSON, or the trigger is turned
                off, which removes it. Or have an admin make the change.
              </p>
              <ul className="space-y-2">
                {triggerBlockingSites.map((pointer) => (
                  <li key={pointer} className="text-xs">
                    <code className="font-mono text-text-primary">{pointer}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {triggerPlaceholderSites.other.length > 0 && (
            <div
              role="note"
              aria-label="Trigger values that look like placeholders"
              className="mb-3 space-y-2 rounded-lg border border-border p-3"
            >
              <p className="text-xs text-text-secondary">
                {role === "admin" ? ADMIN_PLACEHOLDER_NOTE : UNMASKED_PLACEHOLDER_NOTE}{" "}
                If one was copied from a masked read, replace it with the real value.
              </p>
              <ul className="space-y-1">
                {triggerPlaceholderSites.other.map((pointer) => (
                  <li key={pointer} className="text-xs">
                    <code className="font-mono text-text-primary">{pointer}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {triggerEnabled && (
            <div className="flex flex-col gap-1.5">
              <textarea
                aria-label="Execution trigger JSON"
                value={triggerJson}
                onChange={(e) => setTriggerJson(e.target.value)}
                rows={8}
                aria-invalid={errors.trigger ? true : undefined}
                aria-describedby={errors.trigger ? "plugin-trigger-error" : undefined}
                className={`bg-code-bg border rounded-lg px-3 py-2 text-text-primary text-sm font-mono placeholder:text-text-muted transition-colors duration-150 resize-y min-h-[100px] ${
                  errors.trigger
                    ? "border-danger focus:border-danger focus:ring-1 focus:ring-danger/30"
                    : "border-border focus:border-orange focus:ring-1 focus:ring-orange/30"
                }`}
                spellCheck={false}
              />
              {errors.trigger && (
                <p id="plugin-trigger-error" className="text-danger text-xs">
                  {errors.trigger}
                </p>
              )}
            </div>
          )}
        </div>
        </fieldset>
      </ReadOnlySurface>

      {/* ── Actions ── */}
      <div className="flex flex-col items-end gap-3 pt-6">
        {validationSummary.showSummary && (
          <FormValidationSummary count={validationSummary.errorCount} />
        )}
        <div className="flex items-center justify-end gap-3 w-full">
        <Button
          type="button"
          variant="secondary"
          onClick={() => navigate({ to: "/plugins" })}
          disabled={isLoading}
        >
          Cancel
        </Button>
        <Button type="submit" loading={isLoading} disabled={readOnly}>
          {isEdit ? "Update Plugin" : "Create Plugin"}
        </Button>
        </div>
      </div>
    </form>
  );
}
