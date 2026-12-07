/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – TanStack Query hooks for Plugins                 */
/*                                                                    */
/*  Every hook captures `scope` from the namespace provider and binds */
/*  the whole operation to it. Membership plans bind their listing,   */
/*  preflight, apply, and rollback requests through                   */
/*  `bindPluginMembership(scope, facts.role)`, so a switch mid-plan   */
/*  cannot split the plan (or its compensation) across namespaces.    */
/* ------------------------------------------------------------------ */

import { queryScope } from "@/api/client";
import { isInlineReported } from "./inlineReportedReads";
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as plugins from "@/api/plugins";
import { SUMMARY_SCAN_BUDGET } from "@/api/pagination";
import type { WriteGuard } from "@/api/conditionalWrite";
import type { PaginationParams, PluginConfig, PluginConfigCreate } from "@/api/types";
import { useNamespace } from "@/stores/namespace";
import { useCapabilities } from "@/stores/capabilities";
import {
  bindPluginMembership,
  createPluginWithMembership,
  deletePluginWithMembership,
  updatePluginWithMembership,
} from "@/lib/pluginMembership";
import {
  removeCommitted,
  retireDeletedDetail,
  type DeleteOutcome,
} from "./retireDeletedDetail";

export function useAvailablePlugins() {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: ["plugins", "available", scope.namespace],
    queryFn: () => plugins.listAvailable(queryScope(scope)),
  });
}

export function usePluginConfigs(params: PaginationParams = {}, enabled = true) {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: [
      "pluginConfigs",
      scope.namespace,
      { offset: params.offset, limit: params.limit },
    ],
    queryFn: ({ signal }) =>
      plugins.listConfigs(queryScope(scope), params, signal),
    enabled,
  });
}

/**
 * The complete plugin-configuration collection.
 *
 * Only for conclusions that are wrong if partial — the effective-policy graph
 * and membership. Pass `enabled` to defer it until the view that needs it is
 * actually requested: opening a proxy editor should not traverse the whole
 * namespace before the operator asks a policy question. A summary count uses
 * `useBoundedPluginConfigs` instead.
 */
export function useAllPluginConfigs(enabled = true) {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: ["pluginConfigs", scope.namespace, "all"],
    queryFn: ({ signal }) => plugins.listAllConfigs(queryScope(scope), signal),
    enabled,
  });
}

/**
 * Plugin configurations up to the summary budget.
 *
 * `complete: false` means the namespace is larger than a list column is
 * willing to traverse. The caller must then present the count as unavailable
 * at this size — never as a smaller number, which would under-report what runs
 * on a proxy.
 */
export function useBoundedPluginConfigs(enabled = true) {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: ["pluginConfigs", scope.namespace, "bounded", SUMMARY_SCAN_BUDGET],
    queryFn: ({ signal }) =>
      plugins.listBoundedConfigs(queryScope(scope), signal),
    enabled,
  });
}

/**
 * The proxy-scoped configurations whose `proxy_id` is this proxy, attached or
 * not (`GET /plugins/config?proxy_id=`). Bounded by that proxy's
 * configurations, not the namespace; it is not an effective-policy answer.
 * The key sits under `["pluginConfigs", namespace]`, so every plugin and
 * membership mutation that invalidates the lists refreshes it too.
 */
export function useProxyPluginConfigs(proxyId: string, enabled = true) {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: ["pluginConfigs", scope.namespace, "proxy", proxyId],
    queryFn: ({ signal }) =>
      plugins.listConfigsForProxy(queryScope(scope), proxyId, signal),
    enabled: enabled && !!proxyId,
  });
}

/** The cache key of one plugin configuration's detail read (`usePluginConfig`). */
export function pluginConfigKey(namespace: string, id: string) {
  return ["pluginConfig", namespace, id] as const;
}

export function usePluginConfig(id: string, enabled = true) {
  const { scope } = useNamespace();
  const queryKey = pluginConfigKey(scope.namespace, id);
  return useQuery({
    queryKey,
    // Silent while a mounted page reports this read inline (`useInlineReportedReads`).
    queryFn: () => plugins.getConfig(queryScope(scope), id, isInlineReported(queryKey)),
    enabled: enabled && !!id,
  });
}

/**
 * A membership plan rewrites `plugins` on proxies (and Edge appends the
 * association itself on a proxy-scoped create), so the cached proxy detail is
 * as stale as the list. Run on settle: a plan that failed part-way may still
 * have written some proxies. Editors seed once and never compare `plugins`,
 * so refreshing the detail cannot disturb an open draft.
 */
function invalidateMembership(qc: QueryClient): void {
  qc.invalidateQueries({ queryKey: ["pluginConfigs"] });
  qc.invalidateQueries({ queryKey: ["proxies"] });
  qc.invalidateQueries({ queryKey: ["proxy"] });
}

export function useCreatePluginWithMembership() {
  const qc = useQueryClient();
  const { scope } = useNamespace();
  const { facts } = useCapabilities();
  return useMutation({
    // Discard submitted secret variables as soon as the form resets/unmounts.
    gcTime: 0,
    mutationFn: ({
      data,
      proxyIds = [],
    }: {
      data: PluginConfigCreate;
      proxyIds?: string[];
    }) => createPluginWithMembership(data, proxyIds, bindPluginMembership(scope, facts.role)),
    onSettled: () => invalidateMembership(qc),
  });
}

export function useUpdatePluginWithMembership() {
  const qc = useQueryClient();
  const { scope } = useNamespace();
  const { facts } = useCapabilities();
  return useMutation({
    // Discard submitted secret variables as soon as the form resets/unmounts.
    gcTime: 0,
    mutationFn: ({
      id,
      data,
      proxyIds = [],
      guard,
      observedProxyIds,
    }: {
      id: string;
      data: PluginConfigCreate;
      proxyIds?: string[];
      guard: WriteGuard<PluginConfig | PluginConfigCreate> | null;
      /** The membership the editor showed (`observedMembership`), #630. */
      observedProxyIds: readonly string[];
    }) =>
      updatePluginWithMembership(
        id,
        data,
        proxyIds,
        bindPluginMembership(scope, facts.role),
        guard,
        observedProxyIds,
      ),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["pluginConfig"] });
      invalidateMembership(qc);
    },
  });
}

export function useDeletePluginWithMembership() {
  const qc = useQueryClient();
  const { scope } = useNamespace();
  const { facts } = useCapabilities();
  return useMutation({
    // The guard's baseline can carry secrets: discard it once the page is gone.
    gcTime: 0,
    mutationFn: async ({
      id,
      guard,
      observedProxyIds,
    }: {
      id: string;
      guard: WriteGuard<PluginConfig | PluginConfigCreate> | null;
      /** The membership the page showed (`observedMembership`), #630. */
      observedProxyIds: readonly string[];
    }): Promise<DeleteOutcome> => {
      // A committed-but-not-live answer is a completed delete: its detail
      // cache is retired below exactly as for a 204.
      const committed = await removeCommitted(() =>
        deletePluginWithMembership(id, bindPluginMembership(scope, facts.role), guard, observedProxyIds),
      );
      // Carry the mutation's namespace through completion, even after a switch.
      return { namespace: scope.namespace, id, committed };
    },
    onSuccess: async (retired) => {
      await retireDeletedDetail(qc, [
        "pluginConfig",
        retired.namespace,
        retired.id,
      ]);
    },
    onSettled: () => invalidateMembership(qc),
  });
}
