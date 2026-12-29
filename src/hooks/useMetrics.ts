/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – TanStack Query hooks for Health & Metrics        */
/* ------------------------------------------------------------------ */

import { queryScope } from "@/api/client";
import { useQuery } from "@tanstack/react-query";
import * as metrics from "@/api/metrics";
import { useNamespace } from "@/stores/namespace";

/** 5 minutes in ms. */
const FIVE_MINUTES = 300_000;

export function useHealth(refetchInterval?: number, staleTime = 30_000) {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: ["health", scope.namespace],
    queryFn: () => metrics.getHealth(queryScope(scope)),
    // Each response keeps its own object, so its position among the health
    // reads (`healthPosition`) stays attached to it.
    structuralSharing: false,
    staleTime,
    refetchInterval,
  });
}

export function useAdminMetrics(refreshInterval: number = FIVE_MINUTES) {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: ["adminMetrics", scope.namespace],
    queryFn: ({ signal }) => metrics.getAdminMetrics(queryScope(scope), signal),
    // Each response keeps its own objects, so its recorded request-start
    // time (`adminMetricsRequestStart`) stays attached to it.
    structuralSharing: false,
    refetchInterval: refreshInterval > 0 ? refreshInterval : false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: refreshInterval > 0,
  });
}

export function usePrometheusMetrics(refreshInterval?: number) {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: ["prometheusMetrics", scope.namespace],
    queryFn: () => metrics.getPrometheusMetrics(queryScope(scope)),
    refetchInterval: refreshInterval !== undefined && refreshInterval > 0 ? refreshInterval : false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: refreshInterval === undefined ? undefined : refreshInterval > 0,
  });
}
