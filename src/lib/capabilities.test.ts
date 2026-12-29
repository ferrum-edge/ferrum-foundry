import { describe, expect, it } from "vitest";
import type { HealthResponse } from "@/api/types";
import { auditPipeline, detailedHealth } from "@/test/__tests__/healthFixtures";
import {
  auditAloneBlocksWrites,
  CAPABILITY_SURFACES,
  capabilityRequirement,
  isGatewayRole,
  provesAdminReadOnly,
  resolveCapabilities,
  resolveCapability,
  resolveFleetView,
  resolveGatewayWriteState,
  resolveReadOnlyModeState,
  type CapabilityFacts,
  type CapabilitySurface,
  type FleetView,
  type GatewayRole,
} from "./capabilities";

const IS_ARE_UNAVAILABLE_PATTERN = / (is|are) unavailable$/;

/**
 * Surfaces behind `AdminState::admit_write`, observable as
 * `admin_writes_enabled` (ferrum-edge `src/admin/mod.rs:499`).
 */
const CONFIG_STORE_SURFACES: readonly CapabilitySurface[] = [
  "proxies",
  "upstreams",
  "pluginConfigs",
  "consumers",
  "consumerCredentials",
  "apiSpecs",
  "namespaceRegistry",
  "configBackup",
  "gatewayTrust",
];

/**
 * Surfaces behind `admit_non_config_db_write`: refused in a read-only mode,
 * but not covered by the config-DB failover gate `admin_writes_enabled` also
 * folds in (ferrum-edge `src/admin/mod.rs:813`).
 */
const READ_ONLY_MODE_SURFACES: readonly CapabilitySurface[] = ["tlsMaterial"];

/** Surfaces the gateway applies no write gate to at all. */
const UNGATED_SURFACES: readonly CapabilitySurface[] = [
  "tlsRotation",
  "operationalActions",
  "fleetOperations",
  "configExport",
  "bffSettings",
];

/**
 * Fleet-wide writes the BFF refuses to a session holding namespace grants:
 * every TLS route, validation included, the backend-capability refresh, and
 * the mesh egress dry-run (`server/proxy-path.ts`, matching Ferrum Edge
 * v0.9.16+ for an `ns`-claim JWT), and `PUT /api/settings`
 * (`server/routes/settings.ts`).
 */
const FLEET_WIDE_SURFACES: readonly CapabilitySurface[] = [
  "tlsMaterial",
  "tlsRotation",
  "operationalActions",
  "fleetOperations",
  "bffSettings",
];

const FLEET_VIEWS: readonly FleetView[] = ["metrics", "tls", "cluster", "mesh"];

/** Modes that report `read_only: true` unconditionally. */
const READ_ONLY_MODES: readonly string[] = ["file", "dp", "mesh", "node_agent"];
/** The mode phrase each read-only explanation names (see `MODE_EXPLANATIONS`). */
const MODE_PHRASE: Record<string, string> = {
  file: "file mode",
  dp: "data-plane (dp) mode",
  mesh: "mesh mode",
  node_agent: "node-agent mode",
};

function facts(
  role: GatewayRole | null,
  mode: string | null,
  adminWritesEnabled: boolean | null = mode === null ? null : true,
  status: string | null = null,
  namespaceScoped: boolean | null = null,
): CapabilityFacts {
  return { role, namespaceScoped, mode, adminWritesEnabled, status };
}

describe("gateway write state", () => {
  it("is unknown until a health snapshot is actually read", () => {
    expect(resolveGatewayWriteState(facts("admin", null))).toEqual({ state: "unknown" });
  });

  it("is enabled on a writable database-mode gateway", () => {
    expect(resolveGatewayWriteState(facts("admin", "database"))).toEqual({ state: "enabled" });
  });

  it.each([...READ_ONLY_MODES, "FILE", " file "])(
    "is read-only in %s mode",
    (mode) => {
      const state = resolveGatewayWriteState(facts("admin", mode));
      expect(state.state).toBe("read-only");
      expect(state.state === "read-only" && state.explanation).toContain("read-only");
    },
  );

  it("is read-only when the gateway reports admin writes disabled", () => {
    const state = resolveGatewayWriteState(facts("admin", "database", false));
    expect(state.state).toBe("read-only");
    expect(state.state === "read-only" && state.explanation).toContain("admin writes are disabled");
    expect(state.state === "read-only" && state.explanation).toContain("audit pipeline");
  });

  it("leaves the write to the gateway when only the audit pipeline blocks it", () => {
    const blocked = { ...facts("admin", "database", false, "degraded"), auditAloneBlocksWrites: true };
    expect(resolveGatewayWriteState(blocked)).toEqual({ state: "unknown" });
    const capabilities = resolveCapabilities(blocked);
    for (const surface of CONFIG_STORE_SURFACES) {
      expect(capabilities[surface].allowed, surface).toBe(true);
    }
  });

  it("still names a read-only mode ahead of the audit pipeline", () => {
    const state = resolveGatewayWriteState({
      ...facts("admin", "file", false, "degraded"),
      auditAloneBlocksWrites: true,
    });
    expect(state.state === "read-only" && state.explanation).toContain("file mode");
  });
});

describe("role x mode capability matrix", () => {
  it("lets a viewer read but never write on a writable gateway", () => {
    const capabilities = resolveCapabilities(facts("viewer", "database"));
    for (const surface of CAPABILITY_SURFACES) {
      expect(capabilities[surface].allowed).toBe(false);
      expect(capabilities[surface].blockedBy).toBe("role");
      expect(capabilities[surface].explanation).toContain("viewer role");
    }
  });

  it("grants an operator the operator surfaces and withholds the admin ones", () => {
    const capabilities = resolveCapabilities(facts("operator", "database"));
    expect(capabilities.proxies.allowed).toBe(true);
    expect(capabilities.upstreams.allowed).toBe(true);
    expect(capabilities.pluginConfigs.allowed).toBe(true);
    expect(capabilities.tlsRotation.allowed).toBe(true);
    expect(capabilities.operationalActions.allowed).toBe(true);
    expect(capabilities.fleetOperations.allowed).toBe(true);

    for (const surface of [
      "consumers",
      "consumerCredentials",
      "apiSpecs",
      "namespaceRegistry",
      "configExport",
      "configBackup",
      "gatewayTrust",
      "tlsMaterial",
      "bffSettings",
    ] as const) {
      expect(capabilities[surface].allowed).toBe(false);
      expect(capabilities[surface].blockedBy).toBe("role");
      expect(capabilities[surface].explanation).toContain("admin role");
    }
  });

  it("grants an admin every surface on a writable gateway", () => {
    const capabilities = resolveCapabilities(facts("admin", "database"));
    for (const surface of CAPABILITY_SURFACES) {
      expect(capabilities[surface]).toEqual({
        allowed: true,
        label: capabilities[surface].label,
        headline: capabilities[surface].headline,
      });
    }
  });

  it.each(READ_ONLY_MODES)(
    "withholds every gated write from an admin on a %s-mode gateway",
    (mode) => {
      const capabilities = resolveCapabilities(facts("admin", mode, null));
      // Both gate kinds deny here: `admit_write` and
      // `admit_non_config_db_write` each start with the read-only gate.
      for (const surface of [...CONFIG_STORE_SURFACES, ...READ_ONLY_MODE_SURFACES]) {
        expect(capabilities[surface].allowed).toBe(false);
        expect(capabilities[surface].blockedBy).toBe("gateway-read-only");
        expect(capabilities[surface].explanation).toContain(MODE_PHRASE[mode]);
      }
      expect(capabilities.tlsRotation.allowed).toBe(true);
      expect(capabilities.operationalActions.allowed).toBe(true);
      // A node agent holds no proxy state, so its dry-run answers 503.
      expect(capabilities.fleetOperations.allowed).toBe(mode !== "node_agent");
      expect(capabilities.bffSettings.allowed).toBe(true);
      if (mode === "node_agent") {
        expect(capabilities.fleetOperations.blockedBy).toBe("gateway-unavailable");
        expect(capabilities.configExport.allowed).toBe(false);
        expect(capabilities.configExport.blockedBy).toBe("gateway-read-only");
        expect(capabilities.configExport.explanation).toContain("node-agent mode");
        expect(capabilities.configExport.explanation).toContain("cached configuration");
      } else {
        expect(capabilities.configExport.allowed).toBe(true);
      }
    },
  );

  it("refuses managed TLS material in a read-only mode", () => {
    // ferrum-edge `src/admin/tls_management.rs` routes all 18 managed TLS/ACME
    // mutations through `admit_non_config_db_write`, whose first step is
    // `admit_read_only_gate` (`src/admin/mod.rs:813`).
    const verdict = resolveCapability("tlsMaterial", facts("admin", "file", null));
    expect(verdict.allowed).toBe(false);
    expect(verdict.blockedBy).toBe("gateway-read-only");
    expect(verdict.explanation).toContain("file mode");
  });

  it("keeps managed TLS material off the config-store gate on a writable mode", () => {
    // `admin_writes_enabled` is `!admin_writes_currently_blocked()`, which also
    // folds in the sticky config-DB failover gate. That gate does not reach the
    // independent TLS/ACME stores, so denying them from writes-disabled alone
    // (no `ok` status) would be invented.
    const capabilities = resolveCapabilities(facts("admin", "database", false));
    expect(capabilities.tlsMaterial.allowed).toBe(true);
    expect(capabilities.proxies.allowed).toBe(false);
    expect(capabilities.proxies.blockedBy).toBe("gateway-read-only");
  });

  it("denies configuration export on node_agent because there is no cached config", () => {
    const verdict = resolveCapability("configExport", facts("admin", "node_agent", null));
    expect(verdict.allowed).toBe(false);
    expect(verdict.blockedBy).toBe("gateway-read-only");
    expect(verdict.explanation).toContain("node-agent mode");
    expect(verdict.explanation).toContain("cached configuration");
    expect(resolveCapability("configExport", facts("admin", "file", null)).allowed).toBe(true);
  });

  it("keeps operational actions and BFF settings off every gateway gate", () => {
    for (const mode of [...READ_ONLY_MODES, "database"]) {
      const capabilities = resolveCapabilities(facts("admin", mode, false));
      expect(capabilities.operationalActions.allowed).toBe(true);
      expect(capabilities.bffSettings.allowed).toBe(true);
    }
  });

  it("reports the role denial ahead of the gateway-mode denial", () => {
    const verdict = resolveCapability("proxies", facts("viewer", "file", false));
    expect(verdict.blockedBy).toBe("role");
    expect(verdict.summary).toBe("Requires the operator role");
    expect(verdict.headline).toBe("Proxy configuration is read-only");
  });

  it("concludes nothing while the role and the health snapshot are unknown", () => {
    const capabilities = resolveCapabilities(facts(null, null));
    for (const surface of CAPABILITY_SURFACES) {
      expect(capabilities[surface].allowed).toBe(true);
      expect(capabilities[surface].explanation).toBeUndefined();
    }
  });

  it("still withholds admin surfaces from a viewer whose gateway mode is unknown", () => {
    const capabilities = resolveCapabilities(facts("viewer", null));
    expect(capabilities.proxies.allowed).toBe(false);
    expect(capabilities.proxies.blockedBy).toBe("role");
  });
});

describe("namespace-scoped sessions", () => {
  it("withholds every fleet-wide write from a scoped admin and keeps the rest", () => {
    const capabilities = resolveCapabilities(facts("admin", "database", true, "ok", true));
    for (const surface of CAPABILITY_SURFACES) {
      const verdict = capabilities[surface];
      if (FLEET_WIDE_SURFACES.includes(surface)) {
        expect(verdict.allowed, surface).toBe(false);
        expect(verdict.blockedBy, surface).toBe("namespace-scope");
        expect(verdict.summary).toBe("Requires an administrator without namespace grants");
        expect(verdict.explanation).toContain("namespace grants do not scope");
      } else {
        expect(verdict.allowed, surface).toBe(true);
      }
    }
    // Validation is stateless, but a fleet-global TLS route all the same.
    expect(capabilities.operationalActions.blockedBy).toBe("namespace-scope");
  });

  it("names TLS validation as a fleet-wide action an operator otherwise holds", () => {
    const scoped = resolveCapability("operationalActions", facts("operator", "file", null, null, true));
    expect(scoped.allowed).toBe(false);
    expect(scoped.blockedBy).toBe("namespace-scope");
    expect(resolveCapability("operationalActions", facts("operator", "file", null, null, false)).allowed)
      .toBe(true);
  });

  it.each(FLEET_VIEWS)("withholds the fleet-wide %s view from a scoped session of any role", (view) => {
    for (const role of ["viewer", "operator", "admin"] as const) {
      const verdict = resolveFleetView(view, facts(role, "database", true, "ok", true));
      expect(verdict.allowed).toBe(false);
      expect(verdict.blockedBy).toBe("namespace-scope");
      expect(verdict.headline).toMatch(IS_ARE_UNAVAILABLE_PATTERN);
      expect(verdict.summary).toBe("Requires a session without namespace grants");
      expect(verdict.explanation).toContain("namespace grants do not scope");
    }
  });

  it.each([false, null])("offers every fleet-wide view when namespace grants are %s", (namespaceScoped) => {
    for (const view of FLEET_VIEWS) {
      // Role and mode never decide a view: each page reports a withheld read.
      expect(resolveFleetView(view, facts("viewer", "file", false, "ok", namespaceScoped)).allowed).toBe(true);
    }
  });

  it("names TLS rotation as a fleet-wide action an operator otherwise holds", () => {
    const scoped = resolveCapability("tlsRotation", facts("operator", "file", null, null, true));
    expect(scoped.allowed).toBe(false);
    expect(scoped.blockedBy).toBe("namespace-scope");
    expect(scoped.headline).toBe("TLS rotation is unavailable");
    expect(resolveCapability("tlsRotation", facts("operator", "file", null, null, false)).allowed)
      .toBe(true);
  });

  it("names the backend-capability refresh and egress dry-run as fleet-wide", () => {
    const scoped = resolveCapability(
      "fleetOperations",
      facts("operator", "database", true, "ok", true),
    );
    expect(scoped.allowed).toBe(false);
    expect(scoped.blockedBy).toBe("namespace-scope");
    expect(scoped.headline).toBe("Fleet operational actions are unavailable");
    const unscoped = resolveCapability(
      "fleetOperations",
      facts("operator", "database", true, "ok", false),
    );
    expect(unscoped.allowed).toBe(true);
  });

  it("withholds fleet operational actions from a gateway without proxy state, with Edge's reason", () => {
    for (const mode of ["cp", "node_agent"] as const) {
      const verdict = resolveCapability("fleetOperations", facts("operator", mode, true, "ok", false));
      expect(verdict.allowed).toBe(false);
      expect(verdict.blockedBy).toBe("gateway-unavailable");
      expect(verdict.explanation).toContain("No proxy state available");
    }
    // A viewer is still told about the role first, as Edge checks it first.
    expect(resolveCapability("fleetOperations", facts("viewer", "cp", true, "ok", false)).blockedBy)
      .toBe("role");
    expect(resolveCapability("fleetOperations", facts("operator", "dp", null, "ok", false)).allowed)
      .toBe(true);
  });

  it("reports the role denial ahead of the namespace-scope denial", () => {
    const verdict = resolveCapability("tlsMaterial", facts("operator", "database", true, "ok", true));
    expect(verdict.blockedBy).toBe("role");
    expect(verdict.summary).toBe("Requires the admin role");
  });

  it("reports the namespace-scope denial ahead of the gateway-mode denial", () => {
    const verdict = resolveCapability("tlsMaterial", facts("admin", "file", null, null, true));
    expect(verdict.blockedBy).toBe("namespace-scope");
  });

  it.each([false, null])("concludes nothing from namespace grants that are %s", (namespaceScoped) => {
    const capabilities = resolveCapabilities(facts("admin", "database", true, "ok", namespaceScoped));
    for (const surface of FLEET_WIDE_SURFACES) {
      expect(capabilities[surface].allowed, surface).toBe(true);
    }
  });

  it("concludes nothing when a caller supplies no namespace fact", () => {
    // The parity contract passes role and health facts only.
    const unscopedFacts = { role: "admin", mode: "database", adminWritesEnabled: true, status: "ok" };
    const verdict = resolveCapability("tlsMaterial", unscopedFacts as unknown as CapabilityFacts);
    expect(verdict.allowed).toBe(true);
  });
});

describe("read-only-mode gate", () => {
  it.each(READ_ONLY_MODES)("reports %s mode read-only", (mode) => {
    const state = resolveReadOnlyModeState(facts("admin", mode, true));
    expect(state.state).toBe("read-only");
  });

  it("stays unknown on a writable mode when writes are disabled without a status", () => {
    // `FERRUM_ADMIN_READ_ONLY` on a database/cp gateway is invisible in the
    // mode string. Without an observed health status the third case cannot
    // distinguish it from failover, so this gate concludes nothing.
    expect(resolveReadOnlyModeState(facts("admin", "database", false))).toEqual({
      state: "unknown",
    });
    expect(resolveReadOnlyModeState(facts("admin", null))).toEqual({ state: "unknown" });
  });

  it("treats writes-disabled plus status ok as admin read-only on database/cp", () => {
    // handle_health never answers status: "ok" when writes are blocked and the
    // process is not read-only. status: "ok" with admin_writes_enabled: false
    // on a writable mode is therefore FERRUM_ADMIN_READ_ONLY.
    for (const mode of ["database", "cp"] as const) {
      const state = resolveReadOnlyModeState(facts("admin", mode, false, "ok"));
      expect(state.state).toBe("read-only");
      expect(state.state === "read-only" && state.explanation).toContain("FERRUM_ADMIN_READ_ONLY");
      const capabilities = resolveCapabilities(facts("admin", mode, false, "ok"));
      for (const surface of READ_ONLY_MODE_SURFACES) {
        expect(capabilities[surface].allowed).toBe(false);
        expect(capabilities[surface].blockedBy).toBe("gateway-read-only");
        expect(capabilities[surface].explanation).toContain("FERRUM_ADMIN_READ_ONLY");
      }
      expect(capabilities.proxies.allowed).toBe(false);
      expect(capabilities.operationalActions.allowed).toBe(true);
    }
  });

  it("does not treat writes-disabled plus status degraded as read-only mode", () => {
    // Failover / DB-unavailable: handle_health forces degraded when writes are
    // blocked and the process is not read-only. That is a different gate.
    const state = resolveReadOnlyModeState(facts("admin", "database", false, "degraded"));
    expect(state).toEqual({ state: "unknown" });
    const capabilities = resolveCapabilities(facts("admin", "database", false, "degraded"));
    expect(capabilities.tlsMaterial.allowed).toBe(true);
    expect(capabilities.proxies.allowed).toBe(false);
  });

  it.each(["unavailable", "starting", "draining"])(
    "does not read writes-disabled plus status %s as read-only mode",
    (status) => {
      // A gateway that is not ready reports its readiness in place of the
      // "degraded" that the write block set.
      const notReady = facts("admin", "database", false, status);
      expect(resolveReadOnlyModeState(notReady)).toEqual({ state: "unknown" });
      expect(resolveCapabilities(notReady).tlsMaterial.allowed).toBe(true);
      expect(resolveCapabilities(notReady).proxies.allowed).toBe(false);
      expect(resolveCapabilities({ ...notReady, auditAloneBlocksWrites: true }).proxies.allowed).toBe(true);
    },
  );

  it("keeps an earlier read-only proof ahead of the audit pipeline", () => {
    const later = {
      ...facts("admin", "database", false, "degraded"),
      adminReadOnly: true,
      auditAloneBlocksWrites: true,
    };
    const state = resolveReadOnlyModeState(later);
    expect(state.state === "read-only" && state.explanation).toContain("FERRUM_ADMIN_READ_ONLY");
    expect(resolveCapabilities(later).proxies.allowed).toBe(false);
    expect(resolveCapabilities(later).tlsMaterial.allowed).toBe(false);
  });

  it("proves the flag from an ok snapshot only, and never on a read-only mode", () => {
    expect(provesAdminReadOnly({ mode: "database", adminWritesEnabled: false, status: "ok" })).toBe(true);
    expect(provesAdminReadOnly({ mode: "database", adminWritesEnabled: true, status: "ok" })).toBe(false);
    expect(provesAdminReadOnly({ mode: "database", adminWritesEnabled: false, status: "unavailable" })).toBe(false);
    expect(provesAdminReadOnly({ mode: "file", adminWritesEnabled: false, status: "ok" })).toBe(false);
  });

  it("still reports file mode read-only regardless of health status", () => {
    expect(resolveReadOnlyModeState(facts("admin", "file", false, "ok")).state).toBe("read-only");
    expect(resolveReadOnlyModeState(facts("admin", "file", false, "degraded")).state).toBe(
      "read-only",
    );
    const capabilities = resolveCapabilities(facts("admin", "file", false, "ok"));
    expect(capabilities.tlsMaterial.allowed).toBe(false);
    expect(capabilities.tlsMaterial.explanation).toContain("file mode");
  });
});

describe("writes blocked by the audit pipeline alone", () => {
  const blocked: HealthResponse = {
    ...detailedHealth,
    status: "degraded",
    admin_writes_enabled: false,
    database: { status: "connected" },
    audit_pipeline: { ...auditPipeline, available: false, last_unavailable_reason: "spool_io_error" },
  };
  const failover = {
    primary_active: false,
    allow_writes: false,
    opt_in_writes_enabled_during_window: false,
    primary_failback_fenced: false,
  };

  it("is the only cause the snapshot shows", () => {
    expect(auditAloneBlocksWrites(blocked)).toBe(true);
    // A failover topology that allows writes does not block them.
    expect(auditAloneBlocksWrites({
      ...blocked,
      database: { status: "connected", failover_topology: { ...failover, allow_writes: true } },
    })).toBe(true);
  });

  it.each<[string, Partial<HealthResponse>]>([
    ["writes are enabled", { admin_writes_enabled: true }],
    ["the snapshot has no audit section", { audit_pipeline: undefined }],
    ["the pipeline is available", { audit_pipeline: auditPipeline }],
    ["the policy lets writes through", { audit_pipeline: { ...auditPipeline, available: false, policy: "fail_open" } }],
    ["the database is unavailable", { database: { status: "disconnected" } }],
    ["the failover topology refuses writes", { database: { status: "connected", failover_topology: failover } }],
  ])("is not when %s", (_cause, change) => {
    expect(auditAloneBlocksWrites({ ...blocked, ...change })).toBe(false);
  });
});

describe("surface gate lists", () => {
  it("partitions every capability surface across the three gate lists", () => {
    expect(
      [...CONFIG_STORE_SURFACES, ...READ_ONLY_MODE_SURFACES, ...UNGATED_SURFACES].sort(),
    ).toEqual([...CAPABILITY_SURFACES].sort());
  });
});

describe("capability requirements", () => {
  it("reports each surface's gate consistently with the gate lists", () => {
    for (const surface of CONFIG_STORE_SURFACES) {
      expect(capabilityRequirement(surface).gate).toBe("config-store");
    }
    for (const surface of READ_ONLY_MODE_SURFACES) {
      expect(capabilityRequirement(surface).gate).toBe("read-only-mode");
    }
    for (const surface of UNGATED_SURFACES) {
      expect(capabilityRequirement(surface).gate).toBe("none");
    }
  });

  it("reports the role the resolver actually enforces", () => {
    for (const surface of CAPABILITY_SURFACES) {
      const { minimumRole } = capabilityRequirement(surface);
      const verdict = resolveCapability(surface, facts("viewer", "database"));
      expect(verdict.allowed).toBe(minimumRole === "viewer");
      if (!verdict.allowed) expect(verdict.summary).toBe(`Requires the ${minimumRole} role`);
      expect(resolveCapability(surface, facts(minimumRole, "database")).allowed).toBe(true);
    }
  });
});

describe("role parsing", () => {
  it("accepts only the three gateway roles", () => {
    expect(isGatewayRole("viewer")).toBe(true);
    expect(isGatewayRole("operator")).toBe(true);
    expect(isGatewayRole("admin")).toBe(true);
    expect(isGatewayRole("root")).toBe(false);
    expect(isGatewayRole(undefined)).toBe(false);
  });
});
