/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – TanStack Query hooks for Namespaces              */
/* ------------------------------------------------------------------ */

import { getCommittedWrite, queryScope } from "@/api/client";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import * as namespaces from "@/api/namespaces";
import type { NamespaceCreate, NamespaceUpdate } from "@/api/namespaces";
import { useNamespace } from "@/stores/namespace";
import { removeCommitted } from "./retireDeletedDetail";

/**
 * Reconcile the query cache after a namespace mutation.
 *
 * `nextName` is the name the namespace now has, or `null` when it was
 * deleted. A retired name (renamed away, or deleted) has its detail key
 * *removed* rather than invalidated: invalidating would refetch a name the
 * gateway no longer resolves and surface a spurious 404 to the user.
 *
 * Everything cached *under* a retired name goes with it. A cascade delete
 * destroyed those resources, and editors seed once per identity, so a
 * namespace recreated and re-seeded with the same operator-chosen ids would
 * otherwise open its editors on the deleted resources. Scoped keys carry the
 * namespace second (`[kind, namespace, …]`); over-retiring costs a refetch.
 */
export function reconcileNamespaceCache(
  qc: QueryClient,
  previousName: string,
  nextName: string | null,
): void {
  qc.invalidateQueries({ queryKey: ["namespaces"] });

  if (nextName !== previousName) {
    qc.removeQueries({
      predicate: (query) =>
        query.queryKey[0] !== "namespaces" && query.queryKey[1] === previousName,
    });
  }
  if (nextName) {
    qc.invalidateQueries({ queryKey: ["namespace", nextName] });
  }
}

// The registry is global, so its cache keys carry no namespace; each request
// is still bound to the scope current when it started, because the BFF
// authorizes every gateway call against the caller's namespace grants.

export function useNamespaces() {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: ["namespaces"],
    queryFn: ({ signal }) => namespaces.list(queryScope(scope), signal),
    refetchOnWindowFocus: false,
  });
}

export function useNamespaceDetail(name: string) {
  const { scope } = useNamespace();
  return useQuery({
    queryKey: ["namespace", name],
    queryFn: () => namespaces.get(queryScope(scope), name),
    enabled: !!name,
    refetchOnWindowFocus: false,
  });
}

/**
 * Count what a cascade delete of `name` would destroy. Disabled until the
 * gateway has actually refused an unconfirmed delete, so opening the delete
 * dialog costs no requests.
 */
export function useNamespaceOccupancy(name: string | null) {
  return useQuery({
    queryKey: ["namespace-occupancy", name],
    queryFn: () => namespaces.getOccupancy(name!),
    enabled: !!name,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useCreateNamespace() {
  const qc = useQueryClient();
  const { scope } = useNamespace();
  return useMutation({
    mutationFn: (data: NamespaceCreate) => namespaces.create(scope, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["namespaces"] });
    },
  });
}

export function useUpdateNamespace() {
  const qc = useQueryClient();
  const { scope } = useNamespace();
  return useMutation({
    mutationFn: ({ name, data }: { name: string; data: NamespaceUpdate }) =>
      namespaces.update(scope, name, data),
    onSuccess: (updated, { name }) => {
      reconcileNamespaceCache(qc, name, updated.name);
    },
    // A committed-but-not-live `503` is a durable update: a rename already
    // retired the old name, so its caches go exactly as on success. Without
    // this the blanket committed-write refresh would leave the retired detail
    // cached and stale, and the next observer would refetch it into a 404.
    onError: (error, { name, data }) => {
      if (getCommittedWrite(error)) reconcileNamespaceCache(qc, name, data.name ?? name);
    },
  });
}

export function useDeleteNamespace() {
  const qc = useQueryClient();
  const { scope } = useNamespace();
  return useMutation({
    // A committed-but-not-live `503` is a durable delete: it resolves as one
    // (with the commit, for the dialog's warning) so the retired name's
    // caches go exactly as on success and the dialog never offers another
    // DELETE for a namespace that is already gone.
    mutationFn: ({ name, confirm }: { name: string; confirm?: string }) =>
      removeCommitted(() => namespaces.remove(scope, name, { confirm })),
    onSuccess: (_committed, { name }) => {
      reconcileNamespaceCache(qc, name, null);
    },
  });
}
