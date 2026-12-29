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
/*  until the gateway reports that admin writes are enabled. An outage */
/*  in the first snapshot can hide the flag. An errored background     */
/*  refetch is no reason to hand a user a form that flips from         */
/*  read-only to editable and back again. The provider never outlives  */
/*  its gateway target: `GatewayTargetGate` unmounts it when the BFF   */
/*  is re-pointed at another gateway.                                  */
/* ------------------------------------------------------------------ */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { healthPosition } from "@/api/healthOrder";
import type { HealthResponse } from "@/api/types";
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
  /** The snapshot the gateway facts come from; `null` until one has loaded. */
  health: HealthResponse | null;
  /** When that snapshot arrived, as React Query's `dataUpdatedAt`; `0` until one has loaded. */
  healthUpdatedAt: number;
  /** The newest failure observed, if its read started after that snapshot's; otherwise `null`. */
  healthError: Error | null;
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
  health: null,
  healthUpdatedAt: 0,
  healthError: null,
};

const CapabilityContext = createContext<CapabilityContextValue | null>(null);

export function CapabilityProvider({ children }: { children: ReactNode }) {
  const { principal } = useAuth();
  const healthQuery = useHealth();

  // Only a `loaded` read contributes gateway facts; a stale or errored refetch
  // contributes nothing new. What it observed last, however, is kept: a
  // transient `/health` failure is not evidence that the gateway accepts
  // writes again, so it must not silently re-enable a surface.
  const observed = useRef<
    Omit<CapabilityFacts, "role" | "namespaceScoped"> &
      Pick<CapabilityContextValue, "health" | "healthUpdatedAt">
  >({
    mode: null,
    adminWritesEnabled: null,
    status: null,
    health: null,
    healthUpdatedAt: 0,
  });
  const health = resolveReadState(healthQuery) === "loaded" ? healthQuery.data : undefined;
  // Health is cached per namespace but describes the whole gateway, so a
  // namespace switch can show a snapshot older than the one observed last.
  if (health && healthPosition(health) >= healthPosition(observed.current.health)) {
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
      health,
      healthUpdatedAt: healthQuery.dataUpdatedAt,
    };
  }
  const {
    mode,
    adminWritesEnabled,
    status,
    adminReadOnly,
    auditAloneBlocksWrites: auditAlone,
    health: observedHealth,
    healthUpdatedAt,
  } = observed.current;
  // A failure changes no fact. It is kept as well, because the next namespace's
  // read says nothing about it until that read ends.
  const lastFailure = useRef<Error | null>(null);
  const failure = healthQuery.isError ? healthQuery.error : null;
  if (healthPosition(failure) > healthPosition(lastFailure.current)) lastFailure.current = failure;
  const healthError =
    healthPosition(lastFailure.current) > healthPosition(observedHealth)
      ? lastFailure.current
      : null;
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

  const model = useMemo(() => {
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
  const value = useMemo<CapabilityContextValue>(
    () => ({ ...model, health: observedHealth, healthUpdatedAt, healthError }),
    [healthError, healthUpdatedAt, model, observedHealth],
  );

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

/**
 * The newest health read of any namespace, for a page that describes the
 * gateway itself, so that the page and the forms agree. After a namespace
 * switch, the selected namespace has no snapshot yet or an older one than the
 * facts come from. The kept one is then shown with its own age. The provider
 * sees only the reads of the selected namespace. A failure it saw makes the
 * snapshot uncertain, also after a switch, until a read that started later
 * succeeds.
 */
export function useNewestHealth(refetchInterval?: number, staleTime = 30_000) {
  const { data, dataUpdatedAt, error, isError, isFetching, isLoading, isStale, refetch } =
    useHealth(refetchInterval, staleTime);
  const { health: kept, healthUpdatedAt: keptAt, healthError } = useCapabilities();
  const showsKept = kept !== null && !(data && healthPosition(data) >= healthPosition(kept));

  // React Query tracks only the age of the selected namespace's snapshot, and
  // its read can stay pending past the moment at which the kept one expires.
  // The clock can be set back, so `keptAt` does not identify a snapshot.
  const [expired, setExpired] = useState<HealthResponse | null>(null);
  useEffect(() => {
    if (!showsKept) return;
    const timer = setTimeout(() => setExpired(kept), keptAt + staleTime - Date.now());
    return () => clearTimeout(timer);
  }, [kept, keptAt, showsKept, staleTime]);

  if (!showsKept) {
    // Without a snapshot there is nothing that a failure for another namespace
    // could make uncertain.
    const failure = error ?? (data ? healthError : null);
    return {
      data,
      dataUpdatedAt,
      error: failure,
      isError: isError || failure !== null,
      isFetching,
      isLoading,
      isStale,
      refetch,
    };
  }
  return {
    data: kept,
    dataUpdatedAt: keptAt,
    error: healthError,
    isError: healthError !== null,
    // The notice of a failed read offers a retry. Otherwise the read in flight
    // is the selected namespace's, and does not make this snapshot uncertain.
    isFetching: healthError !== null && isFetching,
    isLoading: false,
    isStale: expired === kept || Date.now() - keptAt >= staleTime,
    refetch,
  };
}
