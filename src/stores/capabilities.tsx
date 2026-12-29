/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – capability provider                               */
/*                                                                     */
/*  Joins the two reads the UI already makes — the session principal's */
/*  role and namespace grants, and the authenticated gateway health    */
/*  snapshot — into the per-surface capability model in                */
/*  `src/lib/capabilities.ts`.                                         */
/*                                                                     */
/*  One health read serves the whole workspace. A failed or            */
/*  still-loading read is not evidence of anything: the mode, the      */
/*  write flag, and the health status stay `null`, every surface stays */
/*  enabled, and the gateway keeps answering for itself. The same      */
/*  permissive default applies outside the provider, so a surface      */
/*  never claims a denial it has not observed.                         */
/*                                                                     */
/*  The last snapshot that actually loaded is retained for the life of */
/*  the provider, and the next newer one replaces it. A gateway's      */
/*  mode and FERRUM_ADMIN_READ_ONLY are set at startup, but its        */
/*  database, failover and audit state can change while it runs. A     */
/*  proof of FERRUM_ADMIN_READ_ONLY therefore outlives its snapshot,   */
/*  until the gateway reports that admin writes are enabled. An        */
/*  errored background refetch is no reason to hand a user a form that */
/*  flips from read-only to editable and back again. The provider      */
/*  never outlives its gateway target: `GatewayTargetGate` unmounts it */
/*  when the BFF is re-pointed at another gateway.                     */
/* ------------------------------------------------------------------ */

import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";
import { healthPosition } from "@/api/healthOrder";
import { useHealth } from "@/hooks/useMetrics";
import {
  auditAloneBlocksWrites,
  isGatewayRole,
  provesAdminReadOnly,
  resolveCapabilities,
  type CapabilityFacts,
  type CapabilitySet,
} from "@/lib/capabilities";
import { resolveReadState } from "@/lib/readState";
import { useAuth } from "@/stores/auth";

export interface CapabilityContextValue {
  capabilities: CapabilitySet;
  /** The facts the verdicts were derived from, for notices and tests. */
  facts: CapabilityFacts;
}

const NOTHING_KNOWN: CapabilityFacts = {
  role: null,
  namespaceScoped: null,
  mode: null,
  adminWritesEnabled: null,
  status: null,
};

const PERMISSIVE: CapabilityContextValue = {
  capabilities: resolveCapabilities(NOTHING_KNOWN),
  facts: NOTHING_KNOWN,
};

const CapabilityContext = createContext<CapabilityContextValue | null>(null);

export function CapabilityProvider({ children }: { children: ReactNode }) {
  const { principal } = useAuth();
  const healthQuery = useHealth();

  // Only a `loaded` read contributes gateway facts; a stale or errored refetch
  // contributes nothing new. What it observed last, however, is kept: a
  // transient `/health` failure is not evidence that the gateway accepts
  // writes again, so it must not silently re-enable a surface.
  const observed = useRef<Omit<CapabilityFacts, "role" | "namespaceScoped"> & { position: number }>({
    mode: null,
    adminWritesEnabled: null,
    status: null,
    position: 0,
  });
  const health = resolveReadState(healthQuery) === "loaded" ? healthQuery.data : undefined;
  // Health is cached per namespace but describes the whole gateway, so a
  // namespace switch can show a snapshot older than the one observed last.
  if (health && healthPosition(health) >= observed.current.position) {
    const snapshot = {
      mode: typeof health.mode === "string" ? health.mode : null,
      adminWritesEnabled:
        typeof health.admin_writes_enabled === "boolean" ? health.admin_writes_enabled : null,
      status: typeof health.status === "string" ? health.status : null,
    };
    observed.current = {
      ...snapshot,
      adminReadOnly:
        snapshot.adminWritesEnabled !== true &&
        (observed.current.adminReadOnly === true || provesAdminReadOnly(snapshot)),
      auditAloneBlocksWrites: auditAloneBlocksWrites(health),
      position: healthPosition(health),
    };
  }
  const {
    mode,
    adminWritesEnabled,
    status,
    adminReadOnly,
    auditAloneBlocksWrites: auditAlone,
  } = observed.current;
  // `principal.role` arrives over the network, so it is validated rather than
  // trusted: an off-enum role is `null` and concludes nothing.
  const sessionRole: unknown = principal?.role;
  const role = isGatewayRole(sessionRole) ? sessionRole : null;
  // The BFF omits `namespaces` for an unrestricted principal. Grants of any
  // other shape conclude nothing.
  const sessionNamespaces: unknown = principal?.namespaces;
  const namespaceScoped = !principal
    ? null
    : sessionNamespaces === undefined
      ? false
      : Array.isArray(sessionNamespaces)
        ? true
        : null;

  const value = useMemo<CapabilityContextValue>(() => {
    const facts: CapabilityFacts = {
      role,
      namespaceScoped,
      mode,
      adminWritesEnabled,
      status,
      adminReadOnly,
      auditAloneBlocksWrites: auditAlone,
    };
    return { capabilities: resolveCapabilities(facts), facts };
  }, [adminReadOnly, adminWritesEnabled, auditAlone, mode, namespaceScoped, role, status]);

  return <CapabilityContext.Provider value={value}>{children}</CapabilityContext.Provider>;
}

/**
 * Per-surface write capabilities for the current session and gateway.
 *
 * Outside a `CapabilityProvider` nothing has been observed, so every surface
 * is reported available and server-side authorization remains the only
 * enforcement — the same answer the provider gives before its first read.
 */
export function useCapabilities(): CapabilityContextValue {
  return useContext(CapabilityContext) ?? PERMISSIVE;
}
