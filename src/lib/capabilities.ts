/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – client-side capability model                      */
/*                                                                     */
/*  Mirrors, never replaces, the gateway's own authorization matrix.   */
/*  Ferrum Edge and the BFF still authorize every request; this model  */
/*  exists so the UI does not present a mutation form whose only       */
/*  possible outcome is a 403.                                         */
/*                                                                     */
/*  Two reads drive it, both of which the UI already makes:            */
/*                                                                     */
/*    * the Foundry session principal: its role (`viewer` /            */
/*      `operator` / `admin`) and whether it holds namespace grants,   */
/*      and                                                            */
/*    * the gateway's operating mode, `admin_writes_enabled`,          */
/*      `status`, and what blocks writes from the authenticated        */
/*      `/health` snapshot.                                            */
/*                                                                     */
/*  Read truthfulness applies: a fact that has not been read is `null` */
/*  and never concludes anything. An unknown role or an unread health  */
/*  snapshot leaves the surface enabled and lets the server answer.    */
/*  Only a positively observed denial renders a surface read-only.     */
/* ------------------------------------------------------------------ */

// Type-only: the capability parity contract loads this file with plain Node.
import type { HealthResponse } from "@/api/types";

export type GatewayRole = "viewer" | "operator" | "admin";

/** Ranking used by both Ferrum Edge and the BFF's own `requireRole`. */
const ROLE_RANK: Record<GatewayRole, number> = {
  viewer: 0,
  operator: 1,
  admin: 2,
};

export function isGatewayRole(value: unknown): value is GatewayRole {
  return value === "viewer" || value === "operator" || value === "admin";
}

/**
 * Gateway operating modes that report `read_only: true` unconditionally, so
 * every admin mutation behind Ferrum Edge's read-only gate is refused with
 * `403 {"error":"Admin API is in read-only mode"}`. The configuration is owned
 * by a config file, by the control plane, by mesh policy sources, or by the
 * node agent rather than by an admin-writable store. `database` and `cp` set
 * the same flag from `FERRUM_ADMIN_READ_ONLY`, which the mode string cannot
 * reveal. There they are observed through `admin_writes_enabled === false`
 * together with a health `status` of `"ok"`.
 */
const READ_ONLY_MODES = new Set(["file", "dp", "mesh", "node_agent"]);

const MODE_EXPLANATIONS: Record<string, string> = {
  file:
    "The gateway runs in file mode: its configuration comes from a config file " +
    "and the admin API is read-only. Edit the gateway's file and reload it instead.",
  dp:
    "The gateway runs in data-plane (dp) mode: its configuration comes from the " +
    "control plane and the admin API is read-only.",
  mesh:
    "The gateway runs in mesh mode: its configuration comes from mesh policy " +
    "sources and the admin API is read-only.",
  node_agent:
    "The gateway runs in node-agent mode: it serves no admin configuration API " +
    "and its admin API is read-only.",
};

const WRITES_DISABLED_EXPLANATION =
  "The gateway reports that admin writes are disabled — a read-only admin API, " +
  "an unavailable configuration database, a failover topology that does not " +
  "allow writes, or an audit pipeline that cannot record events under the " +
  "fail_closed policy.";

const ADMIN_READ_ONLY_FLAG_EXPLANATION =
  "The gateway was started with FERRUM_ADMIN_READ_ONLY, so the admin API is read-only.";

const NAMESPACE_SCOPE_EXPLANATION =
  "Your session holds namespace grants, and this is a fleet-wide surface that " +
  "namespace grants do not scope. Only an administrator without namespace grants " +
  "can change it.";

/**
 * Gateway modes that hold no proxy state: a control plane serves configuration
 * to data planes and proxies nothing itself, and a node agent manages capture.
 * Edge answers their fleet operations after the role check with a typed
 * `503`: the mesh egress dry-run with `{"error":"No proxy state available"}`
 * (`docs/admin_api.md`, `POST /mesh/egress-scope/test`) and the backend
 * capability refresh with `{"error":"proxy_state unavailable in this mode"}`
 * (`handle_backend_capabilities_refresh`), so both are unavailable there
 * whatever the role. The egress scope read answers the same way.
 */
const NO_PROXY_STATE_MODES = new Set(["cp", "node_agent"]);

const NO_PROXY_STATE_EXPLANATION =
  "This gateway holds no proxy state (it runs as a control plane or a node agent), " +
  "so it refuses the mesh egress dry-run and the backend capability refresh with " +
  "503 (\"No proxy state available\", \"proxy_state unavailable in this mode\"). " +
  "Run them against a data plane.";

const NODE_AGENT_EXPORT_EXPLANATION =
  "The gateway runs in node-agent mode: it has neither a configuration database " +
  "nor a cached configuration, so configuration export is unavailable.";

/** Surfaces the UI can present a write for. */
export type CapabilitySurface =
  | "proxies"
  | "upstreams"
  | "pluginConfigs"
  | "consumers"
  | "consumerCredentials"
  | "apiSpecs"
  | "namespaceRegistry"
  | "configExport"
  | "configBackup"
  | "gatewayTrust"
  | "tlsMaterial"
  | "tlsRotation"
  | "operationalActions"
  | "fleetOperations"
  | "bffSettings";

export type CapabilityBlocker = "role" | "namespace-scope" | "gateway-read-only" | "gateway-unavailable";

export interface CapabilityVerdict {
  /** False only when a read fact positively proves the write would be denied. */
  allowed: boolean;
  /** Human-readable surface name, safe to render in a heading. */
  label: string;
  /** Full sentence heading for the read-only notice, e.g. "X is read-only". */
  headline: string;
  blockedBy?: CapabilityBlocker;
  /** A few words naming the block, for a note beside a single action. */
  summary?: string;
  /** One or two sentences naming why, rendered beside the read-only surface. */
  explanation?: string;
}

export type CapabilitySet = Record<CapabilitySurface, CapabilityVerdict>;

export interface CapabilityFacts {
  /** The session principal's role, or `null` while the session is unknown. */
  role: GatewayRole | null;
  /**
   * Whether the session principal holds namespace grants, or `null` while the
   * session is unknown. An unrestricted admin holds none.
   */
  namespaceScoped: boolean | null;
  /** `health.mode`, or `null` when the health snapshot has not been read. */
  mode: string | null;
  /** `health.admin_writes_enabled`, or `null` when it was not observed. */
  adminWritesEnabled: boolean | null;
  /** `health.status`, or `null` when the health snapshot has not been read. */
  status: string | null;
  /**
   * True once a snapshot of this gateway proved `FERRUM_ADMIN_READ_ONLY`
   * (`provesAdminReadOnly`) and no newer one reported
   * `admin_writes_enabled: true`. Absent or false concludes nothing.
   */
  adminReadOnly?: boolean;
  /** `auditAloneBlocksWrites()` of the snapshot. Absent or false concludes nothing. */
  auditAloneBlocksWrites?: boolean;
}

/**
 * Which of Ferrum Edge's write-admission gates a surface passes through, on
 * top of its role requirement. The three kinds are not interchangeable:
 *
 * - `config-store` — `AdminState::admit_write`, reported observably as
 *   `admin_writes_enabled`. It folds read-only mode, an unavailable
 *   configuration database, the sticky failover topology gate
 *   (`FERRUM_DB_FAILOVER_ALLOW_WRITES`) **and** an unavailable `fail_closed`
 *   audit pipeline together.
 * - `read-only-mode` — `AdminState::admit_non_config_db_write`, which the
 *   managed TLS / ACME handlers call. It applies the read-only gate and the
 *   database-availability gate but deliberately **not** the failover-topology
 *   gate, because those stores are independent of the config database. An
 *   observed read-only *mode* denies it. On `database`/`cp`, so does
 *   `admin_writes_enabled === false` together with a health `status` of
 *   `"ok"` (intentional `FERRUM_ADMIN_READ_ONLY`). Gating it on
 *   `admin_writes_enabled` alone would invent a failover-topology denial the
 *   gateway does not make.
 * - `none` — no gateway write gate at all: reads, operational actions
 *   (`admit_audited_operation`: rotate, validate, refresh, dry-run), and
 *   BFF-local writes that never reach the gateway.
 */
export type CapabilityGate = "config-store" | "read-only-mode" | "none";

interface SurfaceDescriptor {
  label: string;
  /** Notice heading. Editing surfaces read "read-only"; actions "unavailable". */
  headline: string;
  /** Verb phrase completing "The <role> role cannot <action>." */
  action: string;
  minimumRole: GatewayRole;
  /** The upstream write-admission gate this surface mirrors. */
  gate: CapabilityGate;
  /**
   * The write is fleet-wide, so the BFF's namespace route ceiling (or its
   * settings route) refuses it to a session that holds namespace grants.
   */
  fleetWide?: true;
}

/**
 * Role requirements follow the upstream contract in `openapi.yaml`: `viewer`
 * reads, `operator` additionally mutates proxies, upstreams, plugin configs
 * and operational endpoints, and `admin` covers consumers, credentials, API
 * specs, TLS material, gateway trust, batch/restore, the namespace registry,
 * and audit.
 */
const SURFACES: Record<CapabilitySurface, SurfaceDescriptor> = {
  proxies: {
    label: "Proxy configuration",
    headline: "Proxy configuration is read-only",
    action: "create, edit, or delete proxies",
    minimumRole: "operator",
    gate: "config-store",
  },
  upstreams: {
    label: "Upstream configuration",
    headline: "Upstream configuration is read-only",
    action: "create, edit, or delete upstreams and their targets",
    minimumRole: "operator",
    gate: "config-store",
  },
  pluginConfigs: {
    label: "Plugin configuration",
    headline: "Plugin configuration is read-only",
    action: "create, edit, or delete plugin configurations",
    minimumRole: "operator",
    gate: "config-store",
  },
  consumers: {
    label: "Consumer configuration",
    headline: "Consumer configuration is read-only",
    action: "create, edit, or delete consumers",
    minimumRole: "admin",
    gate: "config-store",
  },
  consumerCredentials: {
    label: "Consumer credentials",
    headline: "Consumer credentials are read-only",
    action: "add, rotate, or revoke consumer credentials",
    minimumRole: "admin",
    gate: "config-store",
  },
  apiSpecs: {
    label: "API spec import",
    headline: "API spec import is unavailable",
    action: "import, replace, or delete API specs",
    minimumRole: "admin",
    gate: "config-store",
  },
  namespaceRegistry: {
    label: "Namespace registry",
    headline: "The namespace registry is read-only",
    action: "create, rename, or delete namespaces",
    minimumRole: "admin",
    gate: "config-store",
  },
  configExport: {
    label: "Configuration export",
    headline: "Configuration export is unavailable",
    action: "export the gateway configuration",
    minimumRole: "admin",
    // `GET /backup` is a read: `handle_backup` applies no write gate. file, dp,
    // and mesh populate `cached_config` and serve that when there is no
    // database. `node_agent` is the exception: it builds AdminState with
    // `db: None` and `cached_config: None`, so export returns 503.
    gate: "none",
  },
  configBackup: {
    label: "Configuration restore",
    headline: "Configuration restore is unavailable",
    action: "restore a configuration backup",
    minimumRole: "admin",
    gate: "config-store",
  },
  gatewayTrust: {
    label: "Gateway trust bundle",
    headline: "The gateway trust bundle is read-only",
    action: "create, edit, or delete the gateway trust bundle",
    minimumRole: "admin",
    gate: "config-store",
  },
  tlsMaterial: {
    label: "Managed TLS material",
    headline: "Managed TLS material is read-only",
    action: "upload, rotate, or delete managed TLS material",
    minimumRole: "admin",
    // `admit_non_config_db_write`: the managed TLS / ACME stores are refused in
    // a read-only mode but are not subject to the config-DB failover gate that
    // `admin_writes_enabled` also folds in.
    gate: "read-only-mode",
    // Every `/admin/tls/*` route is refused to a scoped session by the BFF's
    // namespace route ceiling (`server/proxy-path.ts`) and by Ferrum Edge
    // v0.9.16+ for an `ns`-claim JWT.
    fleetWide: true,
  },
  tlsRotation: {
    label: "TLS rotation",
    headline: "TLS rotation is unavailable",
    action: "rotate TLS surfaces",
    minimumRole: "operator",
    // `admit_audited_operation`: an operational reload, available in every
    // mode, but a fleet TLS mutation the BFF refuses to a scoped session.
    gate: "none",
    fleetWide: true,
  },
  operationalActions: {
    label: "Operational gateway actions",
    headline: "Operational gateway actions are unavailable",
    action: "run operational gateway actions",
    minimumRole: "operator",
    // TLS validation: stateless, but a fleet-global `/admin/tls/*` route, so
    // refused to a scoped session like the rest of TLS.
    gate: "none",
    fleetWide: true,
  },
  fleetOperations: {
    label: "Fleet operational actions",
    headline: "Fleet operational actions are unavailable",
    action: "refresh backend capabilities or test mesh egress",
    minimumRole: "operator",
    // Role-checked only, with no write gate: the backend-capability refresh
    // and the mesh egress dry-run. The BFF's namespace route ceiling refuses
    // `/backend-capabilities/*` and `/mesh/*` to a scoped session.
    gate: "none",
    fleetWide: true,
  },
  bffSettings: {
    label: "BFF connection settings",
    headline: "BFF connection settings are read-only",
    action: "change the Foundry BFF connection settings",
    minimumRole: "admin",
    gate: "none",
    // `PUT /api/settings` refuses a scoped session (`server/routes/settings.ts`).
    fleetWide: true,
  },
};

export const CAPABILITY_SURFACES = Object.keys(SURFACES) as CapabilitySurface[];

/**
 * The role and write gate a surface mirrors. Exposed so the capability parity
 * contract (`scripts/capability-parity-contract.mjs`) can compare this model
 * with the role a real gateway names in its `403`, instead of a second copy.
 */
export function capabilityRequirement(
  surface: CapabilitySurface,
): { minimumRole: GatewayRole; gate: CapabilityGate } {
  const { minimumRole, gate } = SURFACES[surface];
  return { minimumRole, gate };
}

export type GatewayWriteState =
  | { state: "enabled" }
  | { state: "read-only"; explanation: string }
  | { state: "unknown" };

function observedMode(facts: Pick<CapabilityFacts, "mode">): string | null {
  return typeof facts.mode === "string" ? facts.mode.trim().toLowerCase() : null;
}

function observedStatus(facts: Pick<CapabilityFacts, "status">): string | null {
  return typeof facts.status === "string" ? facts.status.trim().toLowerCase() : null;
}

/**
 * Whether one snapshot proves `FERRUM_ADMIN_READ_ONLY` on a mode that is not
 * read-only by itself. `/health` never answers `"ok"` when anything else
 * blocks writes or while the gateway is not ready. Every other status can have
 * another cause, so only `"ok"` is proof. The reverse does not hold: a
 * read-only gateway with an audit outage, for example, reports `"degraded"`.
 */
export function provesAdminReadOnly(
  facts: Pick<CapabilityFacts, "mode" | "adminWritesEnabled" | "status">,
): boolean {
  if (READ_ONLY_MODES.has(observedMode(facts) ?? "")) return false;
  return facts.adminWritesEnabled === false && observedStatus(facts) === "ok";
}

/**
 * Whether the unavailable `fail_closed` audit pipeline is the only cause this
 * snapshot shows for `admin_writes_enabled: false`. Read-only mode is the
 * caller's to exclude (`resolveReadOnlyModeState`): the snapshot does not
 * always show it.
 */
export function auditAloneBlocksWrites(health: HealthResponse): boolean {
  const pipeline = health.audit_pipeline;
  const topology = health.database?.failover_topology;
  return (
    health.admin_writes_enabled === false &&
    pipeline?.enabled === true &&
    pipeline.policy === "fail_closed" &&
    pipeline.available === false &&
    health.database?.status !== "disconnected" &&
    !(topology?.primary_active === false && topology.allow_writes !== true)
  );
}

/**
 * Classify only the read-only-mode gate — the one Ferrum Edge applies to every
 * admin mutation, including the independent managed TLS / ACME stores.
 *
 * `unknown` when neither an unconditional read-only mode nor
 * `FERRUM_ADMIN_READ_ONLY` has been observed. On `database`/`cp` the mode
 * string cannot reveal that flag; see `provesAdminReadOnly`.
 */
export function resolveReadOnlyModeState(facts: CapabilityFacts): GatewayWriteState {
  const mode = observedMode(facts);
  if (mode && READ_ONLY_MODES.has(mode)) {
    return {
      state: "read-only",
      explanation:
        MODE_EXPLANATIONS[mode] ??
        `The gateway runs in ${mode} mode, where the admin API is read-only.`,
    };
  }
  if (facts.adminReadOnly === true || provesAdminReadOnly(facts)) {
    return { state: "read-only", explanation: ADMIN_READ_ONLY_FLAG_EXPLANATION };
  }
  return { state: "unknown" };
}

/**
 * Classify whether the gateway will accept configuration-store writes at all.
 * `unknown` is the honest answer whenever neither signal was observed, or when
 * the audit pipeline is the only block a snapshot shows: the next write may be
 * accepted, unless the outage hides `FERRUM_ADMIN_READ_ONLY`.
 */
export function resolveGatewayWriteState(facts: CapabilityFacts): GatewayWriteState {
  const readOnlyMode = resolveReadOnlyModeState(facts);
  // The mode check runs first because it names a cause the operator can act on.
  if (readOnlyMode.state === "read-only") return readOnlyMode;
  // The flag repeats the result of the last audit handoff, while Edge retries
  // the handoff for every mutation that nothing else blocks. After a spool
  // error only such a mutation clears it, so a form that sent none would keep
  // the gateway blocked.
  if (facts.adminWritesEnabled === false && facts.auditAloneBlocksWrites === true) {
    return { state: "unknown" };
  }
  if (facts.adminWritesEnabled === false) {
    return { state: "read-only", explanation: WRITES_DISABLED_EXPLANATION };
  }
  if (facts.adminWritesEnabled === true) return { state: "enabled" };
  return { state: "unknown" };
}

/**
 * Fleet-wide *views*: pages that only read fleet-global routes. The BFF's
 * namespace route ceiling refuses those routes to a session holding namespace
 * grants, and so does Ferrum Edge v0.9.16+ for an `ns`-claim JWT
 * (ferrum-edge#6093), so such a session is never offered them. Unlike a write
 * surface there is no role or mode verdict here: each page keeps reporting a
 * role-withheld read as a denial (`ReadDeniedNotice`).
 */
export type FleetView = "metrics" | "tls" | "cluster" | "mesh";

const FLEET_VIEWS: Record<FleetView, { label: string; headline: string }> = {
  metrics: { label: "Gateway metrics", headline: "Gateway metrics are unavailable" },
  tls: { label: "TLS management", headline: "TLS management is unavailable" },
  cluster: { label: "Cluster status", headline: "Cluster status is unavailable" },
  mesh: { label: "Mesh status", headline: "Mesh status is unavailable" },
};

const FLEET_VIEW_EXPLANATION =
  "Your session holds namespace grants, and this view reports on the whole " +
  "gateway, which namespace grants do not scope. Foundry and Ferrum Edge " +
  "refuse its fleet-wide routes to a namespace-scoped session; only a session " +
  "without namespace grants can open it.";

/** Resolve a fleet-wide view. Only an observed grant denies it. */
export function resolveFleetView(view: FleetView, facts: CapabilityFacts): CapabilityVerdict {
  const { label, headline } = FLEET_VIEWS[view];
  if (facts.namespaceScoped !== true) return { allowed: true, label, headline };
  return {
    allowed: false,
    label,
    headline,
    blockedBy: "namespace-scope",
    summary: "Requires a session without namespace grants",
    explanation: FLEET_VIEW_EXPLANATION,
  };
}

/**
 * Resolve one surface. Role denials are reported ahead of namespace-scope
 * denials, and both ahead of mode denials.
 */
export function resolveCapability(
  surface: CapabilitySurface,
  facts: CapabilityFacts,
): CapabilityVerdict {
  const descriptor = SURFACES[surface];
  const { label, headline, action, minimumRole } = descriptor;

  if (facts.role && ROLE_RANK[facts.role] < ROLE_RANK[minimumRole]) {
    return {
      allowed: false,
      label,
      headline,
      blockedBy: "role",
      summary: `Requires the ${minimumRole} role`,
      explanation:
        `Your session has the ${facts.role} role, which cannot ${action}. ` +
        `Ferrum Edge requires the ${minimumRole} role for this surface.`,
    };
  }

  // Only an observed grant concludes anything: an unknown session, or a fact
  // a caller did not supply, leaves the surface to the server.
  if (descriptor.fleetWide && facts.namespaceScoped === true) {
    return {
      allowed: false,
      label,
      headline,
      blockedBy: "namespace-scope",
      summary: "Requires an administrator without namespace grants",
      explanation: NAMESPACE_SCOPE_EXPLANATION,
    };
  }

  if (surface === "fleetOperations" && NO_PROXY_STATE_MODES.has(observedMode(facts) ?? "")) {
    return {
      allowed: false,
      label,
      headline,
      blockedBy: "gateway-unavailable",
      summary: "The gateway holds no proxy state",
      explanation: NO_PROXY_STATE_EXPLANATION,
    };
  }

  if (surface === "configExport" && observedMode(facts) === "node_agent") {
    return {
      allowed: false,
      label,
      headline,
      blockedBy: "gateway-read-only",
      summary: "The gateway has no cached configuration",
      explanation: NODE_AGENT_EXPORT_EXPLANATION,
    };
  }

  if (descriptor.gate !== "none") {
    const writeState =
      descriptor.gate === "config-store"
        ? resolveGatewayWriteState(facts)
        : resolveReadOnlyModeState(facts);
    if (writeState.state === "read-only") {
      return {
        allowed: false,
        label,
        headline,
        blockedBy: "gateway-read-only",
        summary: "The gateway admin API is read-only",
        explanation: writeState.explanation,
      };
    }
  }

  return { allowed: true, label, headline };
}

/** Resolve every surface at once; the hook memoizes this per fact change. */
export function resolveCapabilities(facts: CapabilityFacts): CapabilitySet {
  const set = {} as CapabilitySet;
  for (const surface of CAPABILITY_SURFACES) {
    set[surface] = resolveCapability(surface, facts);
  }
  return set;
}
