/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – Upstream create / edit form                       */
/* ------------------------------------------------------------------ */

import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { CollapsibleSection } from "./CollapsibleSection";
import { FormValidationSummary } from "./FormValidationSummary";
import { TargetForm } from "./TargetForm";
import { useCollapsibleFormValidation } from "@/lib/collapsedFormValidation";
import { BACKEND_TLS_OPERATOR_SCOPE_NOTE } from "@/lib/backendTlsReferences";
import { targetPathsError } from "@/lib/backendPath";
import { targetActionLabels } from "@/lib/upstreamTargets";
import {
  subsetLabelsDraft,
  subsetLabelsForSubmit,
  validateSubsetLabels,
  type SubsetLabelErrors,
  type SubsetLabelsDraft,
} from "@/lib/subsetLabels";
import {
  missingNumberError,
  numberDraftFromInput,
  numberDraftText,
  resolveNumberDrafts,
  resolveStatusCodeListDraft,
  statusCodeListDraft,
  TARGET_WEIGHT_MAX,
  TARGET_WEIGHT_MIN,
  wholeNumberRangeError,
  type NumberDraft,
  type StatusCodeListDraft,
  type WithNumberDrafts,
} from "@/lib/formDrafts";
import { ReadOnlySurface } from "@/components/shared/CapabilityGate";
import { writableSubset } from "@/api/upstreams";
import { isMaskedForRole, isRedactionPlaceholder, MASKED_FIELD_NOTICE } from "@/api/maskedSecrets";
import type { CapabilityVerdict, GatewayRole } from "@/lib/capabilities";
import type {
  Upstream,
  UpstreamCreate,
  UpstreamTarget,
  HealthCheckConfig,
  ActiveHealthCheck,
  PassiveHealthCheck,
  HashOnCookieConfig,
  ServiceDiscoveryConfig,
  SubsetDefinition,
  SubsetTrafficPolicy,
} from "@/api/types";

const UNDERSCORES_PATTERN = /_/g;
const WORD_INITIAL_PATTERN = /\b\w/g;
const HEX_BYTES_PATTERN = /^(?:[0-9a-fA-F]{2})*$/;

const PENDING_TARGET_ADD_ERROR =
  "Finish the target you are adding: click Add Target to keep it, or Cancel to discard it.";
const PENDING_TARGET_EDIT_ERROR =
  "Finish the target you are editing: click Update Target to keep the change, or Cancel to discard it.";

const UPSTREAM_COLLAPSIBLE_SECTIONS = [
  {
    id: "health-checks",
    errorKeys: [
      "active_interval_seconds",
      "active_timeout_ms",
      "active_healthy_threshold",
      "active_unhealthy_threshold",
      "active_http_path",
      "active_udp_probe_payload",
      "healthy_status_codes",
      "unhealthy_status_codes",
      "passive_unhealthy_threshold",
      "passive_unhealthy_window_seconds",
      "passive_healthy_after_seconds",
    ],
  },
  { id: "hash-cookie", errorKeys: ["cookie_ttl_seconds"] },
  {
    id: "service-discovery",
    errorKeys: [
      "consul_address",
      "consul_token",
      "sd_service_name",
      "sd_poll_interval_seconds",
      "sd_default_weight",
    ],
  },
  { id: "subsets", errorKeys: ["subset_labels"] },
  { id: "backend-tls", errorKeys: ["tls_cert_path", "tls_key_path", "tls_ca_path"] },
] as const;

/* ------------------------------------------------------------------ */
/*  Props                                                              */
/* ------------------------------------------------------------------ */

export interface UpstreamFormProps {
  initialData?: Upstream;
  onSubmit: (data: UpstreamCreate) => Promise<void>;
  isLoading: boolean;
  /**
   * Write capability for this surface. When it is denied the form renders
   * read-only with the reason above it and refuses to submit; the gateway
   * still enforces the same rule for anything the UI has not observed.
   */
  capability?: CapabilityVerdict;
  /**
   * The session's gateway role. Only a non-admin read masks the Consul token
   * and stored backend TLS private-key material, so only then does a
   * placeholder there block Save. Unknown (`null` or omitted) is treated as a
   * non-admin role.
   */
  role?: GatewayRole | null;
}

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const ALGORITHMS: Upstream["algorithm"][] = [
  "round_robin",
  "weighted_round_robin",
  "least_connections",
  "least_latency",
  "consistent_hashing",
  "random",
  "passthrough",
];

const ALGORITHM_OPTIONS = ALGORITHMS.map((a) => ({
  value: a,
  label: a.replace(UNDERSCORES_PATTERN, " ").replace(WORD_INITIAL_PATTERN, (c) => c.toUpperCase()),
}));

const SD_PROVIDERS = [
  { value: "dns_sd", label: "DNS Service Discovery" },
  { value: "kubernetes", label: "Kubernetes" },
  { value: "consul", label: "Consul" },
  { value: "mesh", label: "Ferrum Mesh" },
];

// Radix Select cannot hold an empty value, so an unset attribute has its own.
const SAME_SITE_UNSET = "unset";

const SAME_SITE_OPTIONS = [
  { value: SAME_SITE_UNSET, label: "Not set" },
  { value: "Strict", label: "Strict" },
  { value: "Lax", label: "Lax" },
  { value: "None", label: "None" },
];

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

/* ------------------------------------------------------------------ */
/*  Probe targets                                                      */
/* ------------------------------------------------------------------ */

// Ferrum Edge v0.9.7 refuses both at admission (`openapi.yaml`
// `ActiveHealthCheck`): a path not starting with `/` was spliced after
// `host:port` and could probe another host, and a payload that is not whole
// hex bytes was silently replaced by a single zero byte.
const PROBE_TEXT_MAX_LENGTH = 2048;

function httpPathError(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  if (!path.startsWith("/")) return "HTTP path must start with /";
  if (path.length > PROBE_TEXT_MAX_LENGTH) {
    return `HTTP path must be at most ${PROBE_TEXT_MAX_LENGTH} characters`;
  }
  return undefined;
}

function udpPayloadError(payload: string | null | undefined): string | undefined {
  if (payload == null) return undefined;
  if (!HEX_BYTES_PATTERN.test(payload)) {
    return "UDP probe payload must be hex with two digits per byte, e.g. 0000";
  }
  if (payload.length > PROBE_TEXT_MAX_LENGTH) {
    return `UDP probe payload must be at most ${PROBE_TEXT_MAX_LENGTH} characters`;
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/*  Numeric drafts                                                     */
/* ------------------------------------------------------------------ */

// Required numeric fields hold `""` while cleared so the input never snaps
// to `0`; validate() rejects an empty value before anything is sent.
const ACTIVE_HC_NUMBER_FIELDS = [
  ["interval_seconds", "Interval"],
  ["timeout_ms", "Timeout"],
  ["healthy_threshold", "Healthy threshold"],
  ["unhealthy_threshold", "Unhealthy threshold"],
] as const;
const ACTIVE_HC_NUMBER_KEYS = ACTIVE_HC_NUMBER_FIELDS.map(([key]) => key);
type ActiveHealthCheckDraft = WithNumberDrafts<
  ActiveHealthCheck,
  (typeof ACTIVE_HC_NUMBER_KEYS)[number]
>;

const PASSIVE_HC_NUMBER_FIELDS = [
  ["unhealthy_threshold", "Unhealthy threshold"],
  ["unhealthy_window_seconds", "Unhealthy window"],
  ["healthy_after_seconds", "Auto-recovery delay"],
] as const;
const PASSIVE_HC_NUMBER_KEYS = PASSIVE_HC_NUMBER_FIELDS.map(([key]) => key);
type PassiveHealthCheckDraft = WithNumberDrafts<
  PassiveHealthCheck,
  (typeof PASSIVE_HC_NUMBER_KEYS)[number]
>;

type HashOnCookieConfigDraft = WithNumberDrafts<HashOnCookieConfig, "ttl_seconds">;

/**
 * Which upstream hash settings Edge reads for this draft. Every lane that
 * hashes (the upstream itself, each subset, each projected port override, and
 * each port override applied to a hashing subset) uses its own `hash_on` or
 * falls back to the upstream's, and every cookie
 * lane mints its cookie with the upstream's one `hash_on_cookie_config`.
 * So the two questions are separate: `hashKey` is whether any hashing lane
 * falls back to the upstream key, and `cookie` is whether any hashing lane's
 * effective key is a cookie. A setting no lane reads is neither shown,
 * validated, nor sent, so switching the algorithm away from consistent
 * hashing also clears it on save.
 */
function upstreamHashSettings(
  algorithm: Upstream["algorithm"],
  hashOn: string,
  subsets: readonly {
    name: string;
    source?: SubsetDefinition;
    algorithm: Upstream["algorithm"] | "";
    hashOn: string;
  }[],
  portOverrides: Upstream["port_overrides"],
): { hashKey: boolean; cookie: boolean } {
  const hashing = "consistent_hashing";
  // The key of each hashing lane; `null` when it falls back to the upstream's.
  const laneKeys: (string | null)[] = [];
  if (algorithm === hashing) laneKeys.push(null);
  let subsetHashes = false;
  for (const subset of subsets) {
    if (submittedSubsetName(subset) && (subset.algorithm || algorithm) === hashing) {
      subsetHashes = true;
      laneKeys.push(subset.hashOn.trim() || null);
    }
  }
  for (const override of Object.values(portOverrides ?? {})) {
    const policy = (override ?? {}) as { algorithm?: unknown; hash_on?: unknown };
    const algorithmOverridden = typeof policy.algorithm === "string";
    const ownKey =
      typeof policy.hash_on === "string" && policy.hash_on.trim() ? policy.hash_on.trim() : null;
    // The port's own lane.
    if ((algorithmOverridden ? policy.algorithm : algorithm) === hashing) laneKeys.push(ownKey);
    // A port that does not override the algorithm, serving a hashing subset,
    // hashes on its own key when it has one (Edge's
    // `hash_on_strategy_for_selection`); without one the subset's lane applies.
    if (!algorithmOverridden && subsetHashes && ownKey !== null) laneKeys.push(ownKey);
  }
  const upstreamKey = hashOn.trim();
  return {
    hashKey: laneKeys.includes(null),
    cookie: laneKeys.some((key) => (key ?? upstreamKey).startsWith("cookie:")),
  };
}

/**
 * The upstream `hash_on` a save writes. A key seeded as the effective `ip` of
 * a stored keyless consistent-hashing upstream, and still `ip`, is written
 * back as it was read: omitted for `null` or an absent key, otherwise the
 * stored string. Any other key is trimmed, and a blank one is omitted.
 */
function hashOnForSubmit(
  hashOn: string,
  storedDefault: { value: string | null | undefined } | undefined,
): { hash_on?: string } {
  const key = hashOn.trim();
  if (storedDefault && key === "ip") {
    return typeof storedDefault.value === "string" ? { hash_on: storedDefault.value } : {};
  }
  return key ? { hash_on: key } : {};
}

/**
 * A status-code list resolved for submit. A hidden field (non-HTTP probe)
 * that does not parse keeps its seeded list; validate() has already rejected
 * an invalid visible field.
 */
function statusCodesForSubmit(draft: StatusCodeListDraft): number[] | undefined {
  const result = resolveStatusCodeListDraft(draft);
  return result.ok ? result.codes : draft.seedCodes;
}

/** One subset row. `source` is the subset as read, absent for a row added here. */
interface SubsetRow {
  id: number;
  name: string;
  labels: SubsetLabelsDraft;
  algorithm: Upstream["algorithm"] | "";
  hashOn: string;
  source?: SubsetDefinition;
}

/**
 * The name a subset row is saved with, and whether it is saved at all (an
 * empty result drops the row). Edge matches subset names exactly (a proxy's
 * `upstream_subset` too), and its notion of blank is not JavaScript's
 * `trim()`, so an untouched name is written back exactly as read; only a new
 * or edited name is trimmed. Every decision about a row (whether it is saved,
 * its labels validated, its hash lane counted) uses this one value.
 */
function submittedSubsetName(row: { name: string; source?: SubsetDefinition }): string {
  return row.source && row.name === row.source.name ? row.name : row.name.trim();
}

/**
 * A subset as the settings save writes it. The save replaces `subsets`
 * wholesale, so the row's fields are merged onto the operator-writable part of
 * the subset as read (`writableSubset`): the name, selector, algorithm and
 * hash key come from the form, every other writable field is written back as
 * read, and the mesh-projected `traffic_policy` fields Edge refuses on a write
 * (`SUBSET_TRAFFIC_POLICY_SERVER_OWNED`) are left out.
 */
function subsetForSubmit(row: SubsetRow): SubsetDefinition {
  const source: Partial<SubsetDefinition> = row.source ? writableSubset(row.source) : {};
  const { traffic_policy: readPolicy, ...readSubset } = source;
  const readTrafficPolicy: SubsetTrafficPolicy = readPolicy ?? {};
  const {
    load_balancer_algorithm: _readAlgorithm,
    hash_on: _readHashOn,
    ...unmodelledPolicy
  } = readTrafficPolicy;
  const hashOn = row.hashOn.trim();
  const trafficPolicy: SubsetTrafficPolicy = {
    ...unmodelledPolicy,
    ...(row.algorithm && { load_balancer_algorithm: row.algorithm }),
    ...(hashOn && { hash_on: hashOn }),
  };
  return {
    ...readSubset,
    name: submittedSubsetName(row),
    labels: subsetLabelsForSubmit(row.labels),
    ...(Object.keys(trafficPolicy).length > 0 && { traffic_policy: trafficPolicy }),
  };
}

/* ------------------------------------------------------------------ */
/*  Default builders                                                   */
/* ------------------------------------------------------------------ */

function defaultActiveHealthCheck(): ActiveHealthCheck {
  return {
    http_path: "/health",
    interval_seconds: 10,
    timeout_ms: 5000,
    healthy_threshold: 3,
    unhealthy_threshold: 3,
    healthy_status_codes: [200, 302],
    probe_type: "http",
    use_tls: false,
  };
}

function defaultPassiveHealthCheck(): PassiveHealthCheck {
  return {
    unhealthy_threshold: 3,
    unhealthy_status_codes: [500, 502, 503, 504],
    unhealthy_window_seconds: 30,
    healthy_after_seconds: 30,
  };
}

/* ================================================================== */
/*  UpstreamForm                                                       */
/* ================================================================== */

export function UpstreamForm({
  initialData,
  onSubmit,
  isLoading,
  capability,
  role,
}: UpstreamFormProps) {
  const readOnly = capability !== undefined && !capability.allowed;
  const navigate = useNavigate();
  const isEdit = !!initialData;
  const formRef = useRef<HTMLFormElement>(null);
  const collapsible = useCollapsibleFormValidation(UPSTREAM_COLLAPSIBLE_SECTIONS, readOnly);

  /* ---------- Basic ---------- */
  // Seeded once per editor identity: the parent keys this form on
  // `{ namespace, resourceId }` so a tenant or resource change remounts it,
  // while a background refetch of the same identity never rewrites fields
  // (see the refresh policy in `src/lib/editorIdentity.ts`).
  const [name, setName] = useState(initialData?.name ?? "");
  const [algorithm, setAlgorithm] = useState<Upstream["algorithm"]>(
    initialData?.algorithm ?? "round_robin",
  );
  // A stored consistent-hashing upstream with no key (`null`, omitted or
  // `""`) hashes on the client IP: Edge's schema defaults the key to `ip` and
  // its runtime treats all three alike. Show that effective `ip`, so the
  // required field does not block an unrelated edit (#822), and write the
  // stored representation back while the field still reads `ip`. A new
  // upstream, or one switched to consistent hashing, still asks for a key.
  const [storedDefaultHashOn] = useState<{ value: string | null | undefined } | undefined>(() =>
    initialData?.algorithm === "consistent_hashing" && !(initialData.hash_on ?? "").trim()
      ? { value: initialData.hash_on }
      : undefined,
  );
  const [hashOn, setHashOn] = useState(
    storedDefaultHashOn ? "ip" : initialData?.hash_on ?? "",
  );

  /* ---------- Targets ---------- */
  // Each local target carries a stable id for its row and its open editor, so
  // removing another row neither remounts the editor nor moves it onto a
  // different target (#448).
  const nextTargetId = useRef(0);
  const [targetRows, setTargetRows] = useState<{ id: number; target: UpstreamTarget }[]>(() =>
    (initialData?.targets ?? []).map((target) => ({ id: nextTargetId.current++, target })),
  );
  const targets = targetRows.map((row) => row.target);
  const [showTargetForm, setShowTargetForm] = useState(false);
  const [editingTargetId, setEditingTargetId] = useState<number | null>(null);

  /* ---------- Health Checks ---------- */
  const [activeHcEnabled, setActiveHcEnabled] = useState(!!initialData?.health_checks?.active);
  const [activeHc, setActiveHc] = useState<ActiveHealthCheckDraft>(
    initialData?.health_checks?.active ?? defaultActiveHealthCheck(),
  );
  // Status-code lists keep the operator's raw text (commas and unfinished
  // tokens included) and are parsed on blur and submit, never per keystroke.
  const [healthyCodes, setHealthyCodes] = useState(() =>
    statusCodeListDraft(activeHc.healthy_status_codes),
  );
  const [passiveHcEnabled, setPassiveHcEnabled] = useState(!!initialData?.health_checks?.passive);
  const [passiveHc, setPassiveHc] = useState<PassiveHealthCheckDraft>(
    initialData?.health_checks?.passive ?? defaultPassiveHealthCheck(),
  );
  const [unhealthyCodes, setUnhealthyCodes] = useState(() =>
    statusCodeListDraft(passiveHc.unhealthy_status_codes),
  );

  /* ---------- Hash Cookie Config ---------- */
  // Edge has no SameSite default, so an unset attribute on a stored cookie
  // config stays unset through an unrelated save — `null` or omitted, exactly
  // as it was read (#449). Only a cookie config this form creates starts at
  // Lax.
  const [unsetSameSite] = useState<null | undefined>(() =>
    initialData?.hash_on_cookie_config?.same_site === null ? null : undefined,
  );
  const [cookieConfig, setCookieConfig] = useState<HashOnCookieConfigDraft>({
    path: initialData?.hash_on_cookie_config?.path ?? "/",
    ttl_seconds: initialData?.hash_on_cookie_config?.ttl_seconds ?? 3600,
    domain: initialData?.hash_on_cookie_config?.domain,
    http_only: initialData?.hash_on_cookie_config?.http_only ?? true,
    secure: initialData?.hash_on_cookie_config?.secure ?? false,
    same_site: initialData?.hash_on_cookie_config
      ? initialData.hash_on_cookie_config.same_site ?? null
      : "Lax",
    session_cookie: initialData?.hash_on_cookie_config?.session_cookie ?? false,
  });

  /* ---------- Subsets ---------- */
  // Labels are key/value rows, and a selector left untouched is written back
  // as the exact map that was read (#479). Each row keeps the subset it was
  // read from, so the save keeps the fields the form does not edit.
  const nextSubsetRowId = useRef(0);
  const newSubsetRowId = () => nextSubsetRowId.current++;
  const [subsets, setSubsets] = useState<SubsetRow[]>(() =>
    (initialData?.subsets ?? []).map((s) => ({
      id: newSubsetRowId(),
      name: s.name,
      labels: subsetLabelsDraft(s.labels, newSubsetRowId),
      algorithm: s.traffic_policy?.load_balancer_algorithm ?? "",
      // A stored empty hash key is an explicit client-IP override (Edge parses
      // "" and "ip" alike), not inheritance: seed it as "ip" so a save keeps it.
      hashOn: s.traffic_policy?.hash_on === "" ? "ip" : s.traffic_policy?.hash_on ?? "",
      source: s,
    })),
  );
  const [subsetLabelErrors, setSubsetLabelErrors] = useState<Record<number, SubsetLabelErrors>>({});
  const editSubsetLabels = (
    subsetId: number,
    update: (rows: SubsetLabelsDraft["rows"]) => SubsetLabelsDraft["rows"],
  ) =>
    setSubsets((prev) =>
      prev.map((s) =>
        s.id === subsetId
          ? { ...s, labels: { ...s.labels, rows: update(s.labels.rows), edited: true } }
          : s,
      ),
    );

  /* ---------- Backend TLS ---------- */
  const [tlsCertPath, setTlsCertPath] = useState(initialData?.backend_tls_client_cert_path ?? "");
  const [tlsKeyPath, setTlsKeyPath] = useState(initialData?.backend_tls_client_key_path ?? "");
  const [tlsVerify, setTlsVerify] = useState(initialData?.backend_tls_verify_server_cert ?? true);
  const [tlsCaPath, setTlsCaPath] = useState(initialData?.backend_tls_server_ca_cert_path ?? "");
  const [tlsSni, setTlsSni] = useState(initialData?.backend_tls_sni ?? "");
  const [tlsSanAllowList, setTlsSanAllowList] = useState(
    (initialData?.backend_tls_san_allow_list ?? []).join(", "),
  );

  /* ---------- Service Discovery ---------- */
  const [sdEnabled, setSdEnabled] = useState(!!initialData?.service_discovery);
  const [sdProvider, setSdProvider] = useState(initialData?.service_discovery?.provider ?? "dns_sd");
  const [sdServiceName, setSdServiceName] = useState(() => {
    const sd = initialData?.service_discovery;
    if (!sd) return "";
    // Edge reads only the selected provider's block; another provider's
    // retained block must never supply the name the save writes back (#798).
    return sd[sd.provider]?.service_name ?? "";
  });
  const [sdConfig, setSdConfig] = useState<Record<string, unknown>>(() => {
    const sd = initialData?.service_discovery;
    if (!sd) return {};
    const providerConfig = sd[sd.provider] as Record<string, unknown> | undefined;
    if (!providerConfig) return {};
    const { service_name: _, ...rest } = providerConfig;
    return { ...rest, default_weight: sd.default_weight ?? 1 };
  });
  const [sdMaxStale, setSdMaxStale] = useState<number | "">(
    initialData?.service_discovery?.max_stale_seconds ?? "",
  );
  const [sdStalePolicy, setSdStalePolicy] = useState(
    initialData?.service_discovery?.stale_policy ?? "",
  );

  // An `operator` read shows the Consul ACL token as a placeholder
  // (ferrum-edge#5925). It cannot be written back: Save stays blocked until the
  // token is re-entered or cleared. An admin's read is raw, so for an admin
  // the same string is the stored token, which Edge saves as written.
  const consulTokenIsPlaceholder =
    sdEnabled && sdProvider === "consul" && isRedactionPlaceholder(sdConfig.token);
  const consulTokenMasked = consulTokenIsPlaceholder && role !== "admin";
  // Likewise stored TLS private-key material (inline PEM, or a key block in a
  // certificate field), which a non-admin read shows as `[REDACTED]`
  // (ferrum-edge#7060).
  const maskedTls = {
    tls_cert_path: isMaskedForRole(tlsCertPath, role),
    tls_key_path: isMaskedForRole(tlsKeyPath, role),
    tls_ca_path: isMaskedForRole(tlsCaPath, role),
  };

  /* ---------- Validation ---------- */
  const [errors, setErrors] = useState<Record<string, string>>({});

  const isHttpProbe = (activeHc.probe_type ?? "http") === "http";

  const hashSettings = upstreamHashSettings(
    algorithm,
    hashOn,
    subsets,
    initialData?.port_overrides,
  );

  const validate = (): boolean => {
    const errs: Record<string, string> = {};
    // The target list is built from committed rows only. An open inline add
    // or edit is a draft the save would silently drop (#821), so hold the
    // save until the operator commits or cancels it.
    if (showTargetForm) {
      errs.targets = PENDING_TARGET_ADD_ERROR;
    } else if (editingTargetId !== null) {
      errs.targets = PENDING_TARGET_EDIT_ERROR;
    } else if (targets.length === 0 && !sdEnabled) {
      errs.targets = "At least one target is required (unless service discovery is enabled)";
    } else {
      const pathsError = targetPathsError(targets);
      if (pathsError) errs.targets = pathsError;
    }
    if (algorithm === "consistent_hashing" && !hashOn.trim()) {
      errs.hash_on = "Hash key is required for consistent hashing";
    }
    if (activeHcEnabled) {
      for (const [key, label] of ACTIVE_HC_NUMBER_FIELDS) {
        const error = missingNumberError(activeHc[key], label);
        if (error) errs[`active_${key}`] = error;
      }
      const codes = resolveStatusCodeListDraft(healthyCodes);
      if (isHttpProbe && !codes.ok) errs.healthy_status_codes = codes.error;
      // Both are sent whatever the probe type, so both are checked.
      const pathError = httpPathError(activeHc.http_path);
      if (pathError) errs.active_http_path = pathError;
      const payloadError = udpPayloadError(activeHc.udp_probe_payload);
      if (payloadError) errs.active_udp_probe_payload = payloadError;
    }
    if (passiveHcEnabled) {
      for (const [key, label] of PASSIVE_HC_NUMBER_FIELDS) {
        const error = missingNumberError(passiveHc[key], label);
        if (error) errs[`passive_${key}`] = error;
      }
      const codes = resolveStatusCodeListDraft(unhealthyCodes);
      if (!codes.ok) errs.unhealthy_status_codes = codes.error;
    }
    if (hashSettings.cookie) {
      const error = missingNumberError(cookieConfig.ttl_seconds, "TTL");
      if (error) errs.cookie_ttl_seconds = error;
    }
    if (sdEnabled) {
      const pollError = missingNumberError(
        sdConfig.poll_interval_seconds as NumberDraft | undefined,
        "Poll interval",
      );
      if (pollError) errs.sd_poll_interval_seconds = pollError;
      const weightError = wholeNumberRangeError(
        sdConfig.default_weight as NumberDraft | undefined,
        "Default weight",
        TARGET_WEIGHT_MIN,
        TARGET_WEIGHT_MAX,
      );
      if (weightError) errs.sd_default_weight = weightError;
      // Every provider requires a service name; Edge refuses an empty one.
      if (!sdServiceName.trim()) {
        errs.sd_service_name = sdProvider === "consul"
          ? "Consul service name is required"
          : "Service name is required";
      }
    }
    if (sdEnabled && sdProvider === "consul") {
      if (!String(sdConfig.address ?? "").trim()) {
        errs.consul_address = "Consul address is required";
      }
      if (consulTokenMasked) {
        errs.consul_token = "Re-enter or clear the token before saving.";
      }
    }
    for (const [key, masked] of Object.entries(maskedTls)) {
      if (masked) errs[key] = "Re-enter or clear it before saving.";
    }
    // A subset with a blank name is dropped on save, so only named subsets
    // have selectors to check. Each problem is shown on its own row; the
    // summary counts them as one.
    const labelErrs: Record<number, SubsetLabelErrors> = {};
    for (const subset of subsets) {
      if (!submittedSubsetName(subset)) continue;
      const result = validateSubsetLabels(subset.labels);
      if (result) labelErrs[subset.id] = result;
    }
    setSubsetLabelErrors(labelErrs);
    if (Object.keys(labelErrs).length > 0) {
      errs.subset_labels = "Fix the subset labels";
    }
    setErrors(errs);
    const ok = Object.keys(errs).length === 0;
    if (!ok) {
      collapsible.onValidationFailed(errs, formRef.current);
    } else {
      collapsible.clearValidationSummary();
    }
    return ok;
  };

  /* ---------- Submit ---------- */

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    if (!validate()) return;

    // Only called for an enabled check, whose drafts validate() has checked.
    const buildActive = (): ActiveHealthCheck => {
      const { healthy_status_codes: _seeded, ...active } =
        resolveNumberDrafts(activeHc, ACTIVE_HC_NUMBER_KEYS);
      const codes = statusCodesForSubmit(healthyCodes);
      return { ...active, ...(codes !== undefined && { healthy_status_codes: codes }) };
    };
    const buildPassive = (): PassiveHealthCheck => {
      const { unhealthy_status_codes: _seeded, ...passive } =
        resolveNumberDrafts(passiveHc, PASSIVE_HC_NUMBER_KEYS);
      const codes = statusCodesForSubmit(unhealthyCodes);
      return { ...passive, ...(codes !== undefined && { unhealthy_status_codes: codes }) };
    };
    const healthChecks: HealthCheckConfig | undefined =
      activeHcEnabled || passiveHcEnabled
        ? {
            ...(activeHcEnabled && { active: buildActive() }),
            ...(passiveHcEnabled && { passive: buildPassive() }),
          }
        : undefined;

    const sameSite = cookieConfig.same_site ?? unsetSameSite;
    const hashOnCookie: HashOnCookieConfig | undefined =
      hashSettings.cookie
        ? {
            path: cookieConfig.path,
            ttl_seconds: resolveNumberDrafts(cookieConfig, ["ttl_seconds"]).ttl_seconds,
            ...(cookieConfig.domain && { domain: cookieConfig.domain }),
            http_only: cookieConfig.http_only,
            secure: cookieConfig.secure,
            ...(sameSite !== undefined && { same_site: sameSite }),
            session_cookie: cookieConfig.session_cookie,
          }
        : undefined;

    // `sdConfig` is seeded from the stored provider object and reset when the
    // provider changes. `service_discovery` is replaced wholesale on save, so
    // every key the form does not model is carried through under the modelled
    // ones rather than erased by the next unrelated edit.
    const { default_weight: _defaultWeight, ...providerExtras } = sdConfig;
    const serviceDiscovery: ServiceDiscoveryConfig | undefined = sdEnabled
      ? {
          provider: sdProvider as ServiceDiscoveryConfig["provider"],
          ...(sdProvider === "dns_sd" && {
            dns_sd: {
              ...providerExtras,
              service_name: sdServiceName.trim(),
              poll_interval_seconds: (sdConfig.poll_interval_seconds as number) ?? 30,
            },
          }),
          ...(sdProvider === "kubernetes" && {
            kubernetes: {
              ...providerExtras,
              service_name: sdServiceName.trim(),
              namespace: (sdConfig.namespace as string) || undefined,
              address_type:
                sdConfig.address_type === "IPv4" || sdConfig.address_type === "IPv6"
                  ? sdConfig.address_type
                  : undefined,
              port_name: (sdConfig.port_name as string) || undefined,
              label_selector: (sdConfig.label_selector as string) || undefined,
              poll_interval_seconds: (sdConfig.poll_interval_seconds as number) ?? 30,
            },
          }),
          ...(sdProvider === "consul" && {
            consul: {
              ...providerExtras,
              address: String(sdConfig.address ?? "").trim(),
              service_name: sdServiceName.trim(),
              datacenter: (sdConfig.datacenter as string) || undefined,
              tag: (sdConfig.tag as string) || undefined,
              healthy_only: (sdConfig.healthy_only as boolean) ?? true,
              token: (sdConfig.token as string) || undefined,
              poll_interval_seconds: (sdConfig.poll_interval_seconds as number) ?? 30,
            },
          }),
          ...(sdProvider === "mesh" && {
            mesh: {
              ...providerExtras,
              service_name: sdServiceName.trim(),
              namespace: (sdConfig.namespace as string) || undefined,
              port: (sdConfig.port as number) || undefined,
              poll_interval_seconds: (sdConfig.poll_interval_seconds as number) ?? 30,
              topology: (sdConfig.topology as "ambient" | "sidecar") ?? "ambient",
            },
          }),
          default_weight: (sdConfig.default_weight as number) ?? 1,
          ...(sdMaxStale !== "" && { max_stale_seconds: Number(sdMaxStale) }),
          ...(sdStalePolicy && {
            stale_policy: sdStalePolicy as NonNullable<ServiceDiscoveryConfig["stale_policy"]>,
          }),
        }
      : undefined;

    const parsedSubsets = subsets.filter((s) => submittedSubsetName(s)).map(subsetForSubmit);

    const sanList = tlsSanAllowList
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const data: UpstreamCreate = {
      targets,
      algorithm,
      ...(name.trim() && { name: name.trim() }),
      ...(hashSettings.hashKey && hashOnForSubmit(hashOn, storedDefaultHashOn)),
      ...(hashOnCookie && { hash_on_cookie_config: hashOnCookie }),
      ...(healthChecks && { health_checks: healthChecks }),
      ...(serviceDiscovery && { service_discovery: serviceDiscovery }),
      ...(parsedSubsets.length > 0 && { subsets: parsedSubsets }),
      ...(tlsCertPath && { backend_tls_client_cert_path: tlsCertPath }),
      ...(tlsKeyPath && { backend_tls_client_key_path: tlsKeyPath }),
      backend_tls_verify_server_cert: tlsVerify,
      ...(tlsCaPath && { backend_tls_server_ca_cert_path: tlsCaPath }),
      ...(tlsSni && { backend_tls_sni: tlsSni }),
      ...(sanList.length > 0 && { backend_tls_san_allow_list: sanList }),
    };

    await onSubmit(data);
  };

  /* ---------- Target handlers ---------- */

  // Closing the inline editor (commit or cancel) resolves a "finish the
  // target" error; any other target error is re-checked on the next save.
  const clearPendingTargetError = () => {
    setErrors((prev) => {
      if (prev.targets !== PENDING_TARGET_ADD_ERROR && prev.targets !== PENDING_TARGET_EDIT_ERROR) {
        return prev;
      }
      const { targets: _pending, ...rest } = prev;
      return rest;
    });
  };

  const closeAddTarget = () => {
    setShowTargetForm(false);
    clearPendingTargetError();
  };

  const closeEditTarget = () => {
    setEditingTargetId(null);
    clearPendingTargetError();
  };

  const handleAddTarget = (target: UpstreamTarget) => {
    const id = nextTargetId.current++;
    setTargetRows((prev) => [...prev, { id, target }]);
    closeAddTarget();
  };

  const handleUpdateTarget = (target: UpstreamTarget) => {
    if (editingTargetId === null) return;
    const id = editingTargetId;
    setTargetRows((prev) => prev.map((row) => (row.id === id ? { id, target } : row)));
    closeEditTarget();
  };

  const handleRemoveTarget = (id: number) => {
    setTargetRows((prev) => prev.filter((row) => row.id !== id));
    if (editingTargetId === id) closeEditTarget();
  };

  /* ---------- SD config helpers ---------- */

  const updateSdConfig = (key: string, value: unknown) => {
    setSdConfig((prev) => ({ ...prev, [key]: value }));
  };

  /* ---------- Status-code list helpers ---------- */

  // Validate on blur so a bad token is reported as soon as the operator
  // leaves the field; the text itself is never rewritten.
  const checkStatusCodes = (key: string, draft: StatusCodeListDraft) => {
    const result = resolveStatusCodeListDraft(draft);
    setErrors((prev) => {
      const next = { ...prev };
      if (result.ok) delete next[key];
      else next[key] = result.error;
      return next;
    });
  };

  /* ---------- Helpers ---------- */

  const showHashCookie = hashSettings.cookie;

  /* ================================================================ */
  /*  Render                                                           */
  /* ================================================================ */

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="space-y-0">
      <ReadOnlySurface verdict={capability}>
        {/* ── Basic ── */}
        <div className="border-b border-border/50 py-4">
          <h3 className="text-sm font-semibold text-text-primary mb-4">Basic Configuration</h3>
          <div className="space-y-4">
            <Input
              label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My Upstream"
              helpText="Optional friendly name for this upstream"
            />
            <Select
              label="Algorithm"
              value={algorithm}
              onValueChange={(v) => setAlgorithm(v as Upstream["algorithm"])}
              options={ALGORITHM_OPTIONS}
            />
            {hashSettings.hashKey && (
              <Input
                label="Hash On"
                value={hashOn}
                onChange={(e) => setHashOn(e.target.value)}
                placeholder="ip, header:<name>, cookie:<name>"
                helpText={
                  algorithm === "consistent_hashing"
                    ? "Key used for consistent hashing: ip, header:<name>, or cookie:<name>"
                    : "Fallback key for subsets that use consistent hashing without their own key"
                }
                error={errors.hash_on}
                required={algorithm === "consistent_hashing"}
              />
            )}
          </div>
        </div>

        {/* ── Targets ── */}
        <div className="border-b border-border/50 py-4">
          <h3 className="text-sm font-semibold text-text-primary mb-4">
            Targets
            {targets.length > 0 && (
              <span className="ml-2 text-text-muted font-normal">({targets.length})</span>
            )}
          </h3>

          {errors.targets && (
            <p className="text-danger text-xs mb-3">{errors.targets}</p>
          )}

          {/* Existing targets */}
          {targetRows.length > 0 && (
            <div className="space-y-2 mb-4">
              {targetRows.map(({ id, target }, index) => (
                <div key={id}>
                  {editingTargetId === id ? (
                    <TargetForm
                      initialData={target}
                      onSubmit={handleUpdateTarget}
                      onCancel={closeEditTarget}
                    />
                  ) : (
                    <Card padding="compact" className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <span className="text-sm text-text-primary font-mono">
                          {target.host}:{target.port}
                        </span>
                        <Badge variant="default">weight {target.weight}</Badge>
                        {target.path && (
                          <Badge variant="blue">{target.path}</Badge>
                        )}
                        {target.tags && Object.keys(target.tags).length > 0 && (
                          <div className="flex gap-1">
                            {Object.entries(target.tags).map(([k, v]) => (
                              <Badge key={k} variant="purple">
                                {k}:{v}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={targetActionLabels(targets, index).edit}
                          onClick={() => {
                            setShowTargetForm(false);
                            setEditingTargetId(id);
                          }}
                        >
                          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                          </svg>
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={targetActionLabels(targets, index).remove}
                          onClick={() => handleRemoveTarget(id)}
                        >
                          <svg className="w-4 h-4 text-danger" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                          </svg>
                        </Button>
                      </div>
                    </Card>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Add target form */}
          {showTargetForm ? (
            <TargetForm
              onSubmit={handleAddTarget}
              onCancel={closeAddTarget}
            />
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setEditingTargetId(null);
                setShowTargetForm(true);
              }}
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              Add Target
            </Button>
          )}
        </div>

        {/* ── Health Checks ── */}
        <CollapsibleSection
          title="Health Checks"
          badge={activeHcEnabled || passiveHcEnabled ? "ON" : undefined}
          {...collapsible.sectionProps("health-checks")}
        >
          {/* Active */}
          <Checkbox
            label="Enable active health checks"
            checked={activeHcEnabled}
            onChange={setActiveHcEnabled}
          />
          {activeHcEnabled && (
            <div className="space-y-4 pl-6 border-l-2 border-border/50">
              <Select
                label="Probe Type"
                value={activeHc.probe_type ?? "http"}
                onValueChange={(v) =>
                  setActiveHc({ ...activeHc, probe_type: v as ActiveHealthCheck["probe_type"] })
                }
                options={[
                  { value: "http", label: "HTTP / HTTPS" },
                  { value: "tcp", label: "TCP" },
                  { value: "udp", label: "UDP" },
                  { value: "grpc", label: "gRPC (grpc.health.v1)" },
                ]}
              />
              <Input
                label="Interval (seconds)"
                type="number"
                value={numberDraftText(activeHc.interval_seconds ?? 10)}
                onChange={(e) =>
                  setActiveHc({ ...activeHc, interval_seconds: numberDraftFromInput(e.target.value) })
                }
                error={errors.active_interval_seconds}
              />
              <Input
                label="Timeout (ms)"
                type="number"
                value={numberDraftText(activeHc.timeout_ms ?? 5000)}
                onChange={(e) =>
                  setActiveHc({ ...activeHc, timeout_ms: numberDraftFromInput(e.target.value) })
                }
                error={errors.active_timeout_ms}
              />
              <Input
                label="Healthy Threshold"
                type="number"
                value={numberDraftText(activeHc.healthy_threshold ?? 3)}
                onChange={(e) =>
                  setActiveHc({ ...activeHc, healthy_threshold: numberDraftFromInput(e.target.value) })
                }
                error={errors.active_healthy_threshold}
              />
              <Input
                label="Unhealthy Threshold"
                type="number"
                value={numberDraftText(activeHc.unhealthy_threshold ?? 3)}
                onChange={(e) =>
                  setActiveHc({ ...activeHc, unhealthy_threshold: numberDraftFromInput(e.target.value) })
                }
                error={errors.active_unhealthy_threshold}
              />
              {(activeHc.probe_type ?? "http") === "http" && (
                <>
                  <Input
                    label="HTTP Path"
                    value={activeHc.http_path ?? "/health"}
                    onChange={(e) => setActiveHc({ ...activeHc, http_path: e.target.value })}
                    placeholder="/health"
                    error={errors.active_http_path}
                  />
                  <Input
                    label="Healthy Status Codes"
                    value={healthyCodes.text}
                    onChange={(e) => {
                      const text = e.target.value;
                      setHealthyCodes((prev) => ({ ...prev, text }));
                    }}
                    onBlur={() => checkStatusCodes("healthy_status_codes", healthyCodes)}
                    placeholder="200, 302"
                    helpText="Comma-separated HTTP status codes considered healthy"
                    error={errors.healthy_status_codes}
                  />
                  <Checkbox
                    label="Use HTTPS for health probes"
                    checked={activeHc.use_tls ?? false}
                    onChange={(v) => setActiveHc({ ...activeHc, use_tls: v })}
                  />
                </>
              )}
              {(activeHc.probe_type) === "udp" && (
                <Input
                  label="UDP Probe Payload"
                  value={activeHc.udp_probe_payload ?? ""}
                  onChange={(e) => setActiveHc({ ...activeHc, udp_probe_payload: e.target.value || undefined })}
                  placeholder="0000"
                  helpText="Hex-encoded payload to send for UDP probes. If empty, a single zero byte is sent."
                  error={errors.active_udp_probe_payload}
                />
              )}
              {activeHc.probe_type === "grpc" && (
                <Input
                  label="gRPC Service Name"
                  value={activeHc.grpc_service_name ?? ""}
                  onChange={(e) =>
                    setActiveHc({ ...activeHc, grpc_service_name: e.target.value || undefined })
                  }
                  placeholder="my.package.MyService"
                  helpText="Empty checks overall server health via grpc.health.v1.Health/Check."
                />
              )}
            </div>
          )}

          {/* Passive */}
          <div className="mt-4">
            <Checkbox
              label="Enable passive health checks"
              checked={passiveHcEnabled}
              onChange={setPassiveHcEnabled}
            />
          </div>
          {passiveHcEnabled && (
            <div className="space-y-4 pl-6 border-l-2 border-border/50">
              <Input
                label="Unhealthy Status Codes"
                value={unhealthyCodes.text}
                onChange={(e) => {
                  const text = e.target.value;
                  setUnhealthyCodes((prev) => ({ ...prev, text }));
                }}
                onBlur={() => checkStatusCodes("unhealthy_status_codes", unhealthyCodes)}
                placeholder="500, 502, 503"
                helpText="Comma-separated HTTP status codes"
                error={errors.unhealthy_status_codes}
              />
              <Input
                label="Unhealthy Threshold"
                type="number"
                value={numberDraftText(passiveHc.unhealthy_threshold ?? 3)}
                onChange={(e) =>
                  setPassiveHc({ ...passiveHc, unhealthy_threshold: numberDraftFromInput(e.target.value) })
                }
                error={errors.passive_unhealthy_threshold}
              />
              <Input
                label="Unhealthy Window (seconds)"
                type="number"
                value={numberDraftText(passiveHc.unhealthy_window_seconds ?? 30)}
                onChange={(e) =>
                  setPassiveHc({ ...passiveHc, unhealthy_window_seconds: numberDraftFromInput(e.target.value) })
                }
                error={errors.passive_unhealthy_window_seconds}
              />
              <Input
                label="Auto-recovery After (seconds)"
                type="number"
                value={numberDraftText(passiveHc.healthy_after_seconds ?? 30)}
                onChange={(e) =>
                  setPassiveHc({ ...passiveHc, healthy_after_seconds: numberDraftFromInput(e.target.value) })
                }
                helpText="Seconds until an ejected target is restored to rotation. 0 disables auto-recovery."
                error={errors.passive_healthy_after_seconds}
              />
              <Input
                label="Max Ejection Percent"
                type="number"
                value={passiveHc.max_ejection_percent != null ? String(passiveHc.max_ejection_percent) : ""}
                onChange={(e) =>
                  setPassiveHc({
                    ...passiveHc,
                    max_ejection_percent: e.target.value === "" ? null : Number(e.target.value),
                  })
                }
                placeholder="No cap"
                helpText="Maximum % of targets that may be passively ejected at once."
              />
            </div>
          )}
        </CollapsibleSection>

        {/* ── Hash Cookie Config ── */}
        {showHashCookie && (
          <CollapsibleSection
            title="Hash Cookie Config"
            {...collapsible.sectionProps("hash-cookie")}
          >
            <Input
              label="Path"
              value={cookieConfig.path ?? ""}
              onChange={(e) => setCookieConfig({ ...cookieConfig, path: e.target.value })}
              placeholder="/"
            />
            <Input
              label="TTL (seconds)"
              type="number"
              value={numberDraftText(cookieConfig.ttl_seconds)}
              onChange={(e) =>
                setCookieConfig({ ...cookieConfig, ttl_seconds: numberDraftFromInput(e.target.value) })
              }
              error={errors.cookie_ttl_seconds}
            />
            <Input
              label="Domain"
              value={cookieConfig.domain ?? ""}
              onChange={(e) => setCookieConfig({ ...cookieConfig, domain: e.target.value })}
              placeholder=".example.com"
            />
            <Checkbox
              label="HTTP Only"
              checked={cookieConfig.http_only ?? false}
              onChange={(v) => setCookieConfig({ ...cookieConfig, http_only: v })}
            />
            <Checkbox
              label="Secure"
              checked={cookieConfig.secure ?? false}
              onChange={(v) => setCookieConfig({ ...cookieConfig, secure: v })}
            />
            <Checkbox
              label="Session Cookie"
              checked={cookieConfig.session_cookie ?? false}
              onChange={(v) => setCookieConfig({ ...cookieConfig, session_cookie: v })}
            />
            <Select
              label="SameSite"
              value={cookieConfig.same_site ?? SAME_SITE_UNSET}
              onValueChange={(v) =>
                setCookieConfig({
                  ...cookieConfig,
                  same_site: v === SAME_SITE_UNSET ? null : (v as HashOnCookieConfig["same_site"]),
                })
              }
              options={SAME_SITE_OPTIONS}
            />
          </CollapsibleSection>
        )}

        {/* ── Service Discovery ── */}
        <CollapsibleSection
          title="Service Discovery"
          badge={sdEnabled ? sdProvider.toUpperCase() : undefined}
          {...collapsible.sectionProps("service-discovery")}
        >
          <Checkbox
            label="Enable service discovery"
            checked={sdEnabled}
            onChange={setSdEnabled}
          />
          {sdEnabled && (
            <div className="space-y-4 pl-6 border-l-2 border-border/50">
              <Select
                label="Provider"
                value={sdProvider}
                onValueChange={(v) => {
                  setSdProvider(v as ServiceDiscoveryConfig["provider"]);
                  setSdConfig({});
                }}
                options={SD_PROVIDERS}
              />
              <Input
                label="Service Name"
                value={sdServiceName}
                onChange={(e) => setSdServiceName(e.target.value)}
                placeholder="my-service"
                error={errors.sd_service_name}
                required
              />
              {/* Provider-specific fields */}
              {sdProvider === "dns_sd" && (
                <Input
                  label="Poll Interval (seconds)"
                  type="number"
                  value={numberDraftText((sdConfig.poll_interval_seconds as NumberDraft | undefined) ?? 30)}
                  onChange={(e) =>
                    updateSdConfig("poll_interval_seconds", numberDraftFromInput(e.target.value))
                  }
                  error={errors.sd_poll_interval_seconds}
                />
              )}

              {sdProvider === "kubernetes" && (
                <>
                  <Input
                    label="Namespace"
                    value={String(sdConfig.namespace ?? "")}
                    onChange={(e) => updateSdConfig("namespace", e.target.value)}
                    placeholder="default"
                  />
                  <Select
                    label="Address Family"
                    value={String(sdConfig.address_type ?? "auto")}
                    onValueChange={(v) => updateSdConfig("address_type", v === "auto" ? undefined : v)}
                    options={[
                      { value: "auto", label: "Automatic (IPv4 when available)" },
                      { value: "IPv4", label: "IPv4 only" },
                      { value: "IPv6", label: "IPv6 only" },
                    ]}
                    helpText="EndpointSlice IP family. An explicit family never falls back to the other."
                  />
                  <Input
                    label="Port Name"
                    value={String(sdConfig.port_name ?? "")}
                    onChange={(e) => updateSdConfig("port_name", e.target.value)}
                    placeholder="http"
                  />
                  <Input
                    label="Label Selector"
                    value={String(sdConfig.label_selector ?? "")}
                    onChange={(e) => updateSdConfig("label_selector", e.target.value)}
                    placeholder="app=payments,tier=backend"
                  />
                  <Input
                    label="Poll Interval (seconds)"
                    type="number"
                    value={numberDraftText((sdConfig.poll_interval_seconds as NumberDraft | undefined) ?? 30)}
                    onChange={(e) =>
                      updateSdConfig("poll_interval_seconds", numberDraftFromInput(e.target.value))
                    }
                    error={errors.sd_poll_interval_seconds}
                  />
                </>
              )}

              {sdProvider === "mesh" && (
                <>
                  <Input
                    label="Mesh Namespace"
                    value={String(sdConfig.namespace ?? "")}
                    onChange={(e) => updateSdConfig("namespace", e.target.value)}
                    placeholder="Defaults to upstream namespace"
                  />
                  <Input
                    label="Service Port"
                    type="number"
                    value={sdConfig.port != null ? String(sdConfig.port) : ""}
                    onChange={(e) =>
                      updateSdConfig("port", e.target.value === "" ? undefined : Number(e.target.value))
                    }
                    placeholder="Defaults to first service port"
                  />
                  <Select
                    label="Topology"
                    value={String(sdConfig.topology ?? "ambient")}
                    onValueChange={(v) => updateSdConfig("topology", v)}
                    options={[
                      { value: "ambient", label: "Ambient (HBONE)" },
                      { value: "sidecar", label: "Sidecar (mTLS :15006)" },
                    ]}
                    helpText="Must match the destination mesh topology or dispatch fails closed."
                  />
                  <Input
                    label="Poll Interval (seconds)"
                    type="number"
                    value={numberDraftText((sdConfig.poll_interval_seconds as NumberDraft | undefined) ?? 30)}
                    onChange={(e) =>
                      updateSdConfig("poll_interval_seconds", numberDraftFromInput(e.target.value))
                    }
                    error={errors.sd_poll_interval_seconds}
                  />
                </>
              )}

              {sdProvider === "consul" && (
                <>
                  <Input
                    label="Address"
                    value={String(sdConfig.address ?? "")}
                    onChange={(e) => updateSdConfig("address", e.target.value)}
                    placeholder="http://consul.local:8500"
                    error={errors.consul_address}
                  />
                  <Input
                    label="Datacenter"
                    value={String(sdConfig.datacenter ?? "")}
                    onChange={(e) => updateSdConfig("datacenter", e.target.value)}
                    placeholder="dc1"
                  />
                  <Input
                    label="Tag"
                    value={String(sdConfig.tag ?? "")}
                    onChange={(e) => updateSdConfig("tag", e.target.value)}
                    placeholder="production"
                  />
                  <Checkbox
                    label="Healthy Only"
                    checked={(sdConfig.healthy_only as boolean) ?? true}
                    onChange={(v) => updateSdConfig("healthy_only", v)}
                  />
                  <Input
                    label="Token"
                    value={String(sdConfig.token ?? "")}
                    onChange={(e) => {
                      updateSdConfig("token", e.target.value);
                      setErrors(({ consul_token: _token, ...rest }) => rest);
                    }}
                    placeholder="consul-acl-token"
                    error={errors.consul_token}
                  />
                  {consulTokenMasked && (
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-xs text-warning">{MASKED_FIELD_NOTICE}</p>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          // Omitted on save, which deletes the stored token:
                          // PUT is a full replace.
                          updateSdConfig("token", "");
                          setErrors(({ consul_token: _token, ...rest }) => rest);
                        }}
                      >
                        Clear token
                      </Button>
                    </div>
                  )}
                  {consulTokenIsPlaceholder && !consulTokenMasked && (
                    <p className="text-xs text-text-muted">
                      This token is exactly a redaction placeholder. Your reads are
                      not masked, so it is the stored value, and Ferrum Edge saves
                      it as written.
                    </p>
                  )}
                  <Input
                    label="Poll Interval (seconds)"
                    type="number"
                    value={numberDraftText((sdConfig.poll_interval_seconds as NumberDraft | undefined) ?? 30)}
                    onChange={(e) =>
                      updateSdConfig("poll_interval_seconds", numberDraftFromInput(e.target.value))
                    }
                    error={errors.sd_poll_interval_seconds}
                  />
                </>
              )}

              <Input
                label="Default Weight"
                type="number"
                value={numberDraftText((sdConfig.default_weight as NumberDraft | undefined) ?? 1)}
                onChange={(e) => updateSdConfig("default_weight", numberDraftFromInput(e.target.value))}
                helpText="Default weight for discovered targets"
                error={errors.sd_default_weight}
              />
              <Input
                label="Maximum Stale Age (seconds)"
                type="number"
                value={sdMaxStale === "" ? "" : String(sdMaxStale)}
                onChange={(e) =>
                  setSdMaxStale(e.target.value === "" ? "" : Number(e.target.value))
                }
                placeholder="Gateway default"
              />
              <Select
                label="Stale Endpoint Policy"
                value={sdStalePolicy || "inherit"}
                onValueChange={(value) =>
                  setSdStalePolicy(value === "inherit" ? "" : value as typeof sdStalePolicy)
                }
                options={[
                  { value: "inherit", label: "Inherit gateway default" },
                  { value: "retain", label: "Retain stale endpoints" },
                  { value: "withdraw", label: "Withdraw stale endpoints" },
                  { value: "fail_readiness", label: "Fail readiness" },
                ]}
              />
            </div>
          )}
        </CollapsibleSection>

        {/* ── Subsets ── */}
        <CollapsibleSection
          title="Subsets"
          badge={subsets.length > 0 ? String(subsets.length) : undefined}
          {...collapsible.sectionProps("subsets")}
        >
          <p className="text-text-muted text-xs">
            Named target subsets for DestinationRule-style routing. A proxy's
            "Upstream Subset" selects one by name; a target matches when its tags
            contain every label listed here, compared exactly.
          </p>
          {subsets.map((subset, index) => {
            const subsetLabel = subset.name.trim() || String(index + 1);
            const labelErrors = subsetLabelErrors[subset.id];
            return (
              <div
                key={subset.id}
                role="group"
                aria-label={`Subset ${subsetLabel}`}
                className="flex items-start gap-2 border border-border rounded-lg p-3"
              >
                <div className="flex-1 flex flex-col gap-3">
                  <div className="grid grid-cols-3 gap-2">
                    <Input
                      label="Subset Name"
                      value={subset.name}
                      onChange={(e) =>
                        setSubsets((prev) =>
                          prev.map((s) => (s.id === subset.id ? { ...s, name: e.target.value } : s)),
                        )
                      }
                      placeholder="v2"
                    />
                    <Select
                      label="Subset Algorithm"
                      value={subset.algorithm || "inherit"}
                      onValueChange={(value) =>
                        setSubsets((prev) =>
                          prev.map((s) => s.id === subset.id
                            ? { ...s, algorithm: value === "inherit" ? "" : value as Upstream["algorithm"] }
                            : s),
                        )
                      }
                      options={[
                        { value: "inherit", label: "Inherit upstream algorithm" },
                        ...ALGORITHM_OPTIONS,
                      ]}
                    />
                    <Input
                      label="Subset Hash Key"
                      value={subset.hashOn}
                      onChange={(e) =>
                        setSubsets((prev) =>
                          prev.map((s) => s.id === subset.id ? { ...s, hashOn: e.target.value } : s),
                        )
                      }
                      placeholder="Optional hash key"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <span className="text-text-secondary text-sm font-medium">Labels</span>
                    {subset.labels.rows.map((row, rowIndex) => (
                      <div key={row.id} className="flex items-start gap-2">
                        <div className="flex-1 grid grid-cols-2 gap-2">
                          <Input
                            aria-label={`Subset ${subsetLabel} label ${rowIndex + 1} key`}
                            value={row.key}
                            error={labelErrors?.rows[row.id]}
                            onChange={(e) =>
                              editSubsetLabels(subset.id, (rows) =>
                                rows.map((r) => (r.id === row.id ? { ...r, key: e.target.value } : r)),
                              )
                            }
                            placeholder="version"
                          />
                          <Input
                            aria-label={`Subset ${subsetLabel} label ${rowIndex + 1} value`}
                            value={row.value}
                            onChange={(e) =>
                              editSubsetLabels(subset.id, (rows) =>
                                rows.map((r) => (r.id === row.id ? { ...r, value: e.target.value } : r)),
                              )
                            }
                            placeholder="v2"
                          />
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove label ${row.key || rowIndex + 1} from subset ${subsetLabel}`}
                          onClick={() =>
                            editSubsetLabels(subset.id, (rows) => rows.filter((r) => r.id !== row.id))
                          }
                        >
                          <svg className="w-4 h-4 text-danger" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </Button>
                      </div>
                    ))}
                    {labelErrors?.selector && (
                      <p className="text-danger text-xs">{labelErrors.selector}</p>
                    )}
                    <div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        aria-label={`Add label to subset ${subsetLabel}`}
                        onClick={() =>
                          editSubsetLabels(subset.id, (rows) => [
                            ...rows,
                            { id: newSubsetRowId(), key: "", value: "" },
                          ])
                        }
                      >
                        Add Label
                      </Button>
                    </div>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-7"
                  aria-label={`Remove subset ${subsetLabel}`}
                  onClick={() => setSubsets((prev) => prev.filter((s) => s.id !== subset.id))}
                >
                  <svg className="w-4 h-4 text-danger" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </Button>
              </div>
            );
          })}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setSubsets((prev) => [
              ...prev,
              {
                id: newSubsetRowId(),
                name: "",
                labels: {
                  rows: [{ id: newSubsetRowId(), key: "", value: "" }],
                  original: null,
                  edited: true,
                },
                algorithm: "",
                hashOn: "",
              },
            ])}
          >
            Add Subset
          </Button>
        </CollapsibleSection>

        {/* ── Backend TLS ── */}
        <CollapsibleSection
          title="Backend TLS"
          badge={tlsCertPath || tlsSni ? "ON" : undefined}
          {...collapsible.sectionProps("backend-tls")}
        >
          <p className="text-text-muted text-xs">
            TLS settings for backend connections. When this upstream is linked to
            a proxy, these take precedence over the proxy's backend TLS fields.
          </p>
          <p className="text-text-muted text-xs">{BACKEND_TLS_OPERATOR_SCOPE_NOTE}</p>
          <Input
            label="Client Cert Path (mTLS)"
            value={tlsCertPath}
            onChange={(e) => {
              setTlsCertPath(e.target.value);
              setErrors(({ tls_cert_path: _cleared, ...rest }) => rest);
            }}
            placeholder="/path/to/cert.pem"
            error={errors.tls_cert_path}
          />
          {maskedTls.tls_cert_path && (
            <p className="text-xs text-warning">{MASKED_FIELD_NOTICE}</p>
          )}
          <Input
            label="Client Key Path (mTLS)"
            value={tlsKeyPath}
            onChange={(e) => {
              setTlsKeyPath(e.target.value);
              setErrors(({ tls_key_path: _cleared, ...rest }) => rest);
            }}
            placeholder="/path/to/key.pem"
            error={errors.tls_key_path}
          />
          {maskedTls.tls_key_path && (
            <p className="text-xs text-warning">{MASKED_FIELD_NOTICE}</p>
          )}
          <Checkbox
            label="Verify backend server certificate"
            checked={tlsVerify}
            onChange={setTlsVerify}
          />
          <Input
            label="Server CA Cert Path"
            value={tlsCaPath}
            onChange={(e) => {
              setTlsCaPath(e.target.value);
              setErrors(({ tls_ca_path: _cleared, ...rest }) => rest);
            }}
            placeholder="/path/to/ca.pem or system://"
            error={errors.tls_ca_path}
          />
          {maskedTls.tls_ca_path && (
            <p className="text-xs text-warning">{MASKED_FIELD_NOTICE}</p>
          )}
          <Input
            label="SNI Override"
            value={tlsSni}
            onChange={(e) => setTlsSni(e.target.value)}
            placeholder="backend.internal.example.com"
          />
          <Input
            label="SAN Allow List"
            value={tlsSanAllowList}
            onChange={(e) => setTlsSanAllowList(e.target.value)}
            placeholder="api.internal, spiffe://cluster.local/ns/prod/sa/api"
          />
        </CollapsibleSection>
      </ReadOnlySurface>

      {/* ── Actions ── */}
      <div className="flex flex-col items-end gap-3 pt-6">
        {collapsible.showSummary && (
          <FormValidationSummary count={collapsible.errorCount} />
        )}
        <div className="flex items-center justify-end gap-3 w-full">
        <Button
          type="button"
          variant="secondary"
          onClick={() => navigate({ to: "/upstreams" })}
          disabled={isLoading}
        >
          Cancel
        </Button>
        <Button type="submit" loading={isLoading} disabled={readOnly}>
          {isEdit ? "Update Upstream" : "Create Upstream"}
        </Button>
        </div>
      </div>
    </form>
  );
}
