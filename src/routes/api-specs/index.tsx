import { useSearch } from '@tanstack/react-router';
/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – API spec import & management page                 */
/* ------------------------------------------------------------------ */

import { ReadState } from '@/components/shared/ReadState';
import { resolveReadState, type ReadQuery } from '@/lib/readState';
import { useEffect, useMemo, useRef, useState } from "react";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/Dialog";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/PageHeader";
import { PlusIcon } from "@/components/ui/icons";
import { SearchBar } from "@/components/shared/SearchBar";
import { PaginationControls } from "@/components/shared/PaginationControls";
import { useToast } from "@/components/ui/Toast";
import { committedWriteMessage, getApiErrorMessage, getCommittedWrite } from "@/api/client";
import {
  useApiSpecs,
  useAllApiSpecs,
  useApiSpecsByProxy,
  useImportApiSpec,
  useUpdateApiSpec,
  useDeleteApiSpec,
} from "@/hooks/useApiSpecs";
import { isDefiniteRefusal, MutationOutcomeUnknownError } from '@/api/mutationOutcome';
import * as apiSpecsApi from "@/api/apiSpecs";
import type { ApiSpecSummary } from "@/api/apiSpecs";
import { usePaginationParams } from "@/hooks/usePagination";
import { filterAndPage } from "@/lib/collectionSearch";
import { useNamespace } from "@/stores/namespace";
import { useCapabilities } from "@/stores/capabilities";
import {
  beginWrite,
  getOutcomeLatches,
  isWriteInFlight,
  latchKeys,
  latchOutcome,
  releaseOutcomeLatch,
  useOutcomeLatches,
  useWritesInFlight,
  type OutcomeLatch,
} from "@/stores/outcomeLatches";
import { CapabilityNotice } from "@/components/shared/CapabilityGate";
import { formatDateTime } from "@/lib/format";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const IMPORT_TEMPLATE = `openapi: 3.1.0
info:
  title: My API
  version: 1.0.0
x-ferrum-proxy:
  listen_path: /my-api
  backend_scheme: https
  backend_host: api.internal.example.com
  backend_port: 443
paths:
  /items:
    get:
      responses:
        "200":
          description: OK
`;

/**
 * A list page's editor identity is the namespace alone. The import editor,
 * replace/view/delete targets, and the search box below are pending state
 * for one tenant, so the workspace is keyed on the namespace and remounts
 * on a switch rather than letting a confirmation opened under one tenant
 * act on the same spec id in another (see `src/lib/editorIdentity.ts`).
 */
export default function ApiSpecsPage() {
  const { scope } = useNamespace();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const initialSpec = typeof routeSearch.spec === 'string' ? routeSearch.spec : '';
  const linkedProxy = typeof routeSearch.proxy === 'string' ? routeSearch.proxy : '';
  return (
    <ApiSpecsWorkspace
      key={JSON.stringify([scope.namespace, initialSpec, linkedProxy])}
      initialSpec={initialSpec}
      linkedProxy={linkedProxy}
    />
  );
}

function ApiSpecsWorkspace({ initialSpec, linkedProxy }: { initialSpec: string; linkedProxy: string }) {
  const { toast } = useToast();
  const { scope } = useNamespace();
  const [search, setSearch] = useState(initialSpec);
  const pagination = usePaginationParams();
  const searching = search.trim().length > 0;
  const pageQuery = useApiSpecs(pagination.paginationParams, !searching);
  // A proxy's link names both the spec and its proxy, so one filtered read
  // answers it. Editing the search box makes it an ordinary text search.
  const linked = initialSpec.trim() !== "" && linkedProxy !== "";
  const [linkOpen, setLinkOpen] = useState(linked);
  const linkQuery = useApiSpecsByProxy(linkedProxy, linkOpen);
  const linkedSpecs = linkQuery.data?.filter((spec) => spec.id === initialSpec) ?? [];
  const linkSettled = linkQuery.fetchStatus === "idle";
  const linkInconsistent = linkQuery.error instanceof apiSpecsApi.ApiSpecBindingInconsistentError;
  // The proxy does not hold that spec (it was deleted, replaced or moved), or
  // the gateway listed several for it: search the whole list by id instead of
  // concluding anything about the spec from this proxy. Only a finished read
  // says so, never cached data under a refresh or a failed one.
  const linkMissed =
    linked && linkSettled && (linkInconsistent || (linkQuery.isSuccess && linkedSpecs.length === 0));
  const linkMissedAt = linkMissed
    ? (linkInconsistent ? linkQuery.errorUpdatedAt : linkQuery.dataUpdatedAt)
    : undefined;
  const linkUnmatched = linkOpen && linkMissed;
  const linkResolves = linkOpen && !linkMissed;
  // The list must be read after the lookup it answers for, or it could still
  // show a spec the lookup has just found gone. Editing the search keeps it.
  const [editedListAfter, setEditedListAfter] = useState<number>();
  const allQuery = useAllApiSpecs(
    searching && !linkResolves,
    linkOpen ? linkMissedAt : editedListAfter,
  );
  const importSpec = useImportApiSpec();
  const updateSpec = useUpdateApiSpec();
  const deleteSpec = useDeleteApiSpec();
  const { capabilities } = useCapabilities();
  const canWrite = capabilities.apiSpecs;

  // The outcome-unknown latch outlives this workspace (a namespace switch or
  // leaving the route remounts it). No read can prove what an unanswered spec
  // write did (Edge generates the spec id, and matching content is not an
  // operation id), so it ends only on the operator's deliberate re-arm, after
  // checking the gateway, or with the page.
  const writeLatchKey = latchKeys.apiSpecWrite(scope.namespace);
  const writeLatch = useOutcomeLatches().get(writeLatchKey);
  const unknownWrite = writeLatch?.kind === "api_spec_write" ? writeLatch.message : null;
  // The latch the re-arm confirmation was opened for, and so the only one it
  // may release.
  const [rearmTarget, setRearmTarget] = useState<OutcomeLatch | null>(null);
  // Any import or replace for this namespace still running, including one
  // started by an earlier mount of this workspace whose observers are gone.
  const writePending = useWritesInFlight().has(writeLatchKey);
  const [importOpen, setImportOpen] = useState(false);
  const [importDoc, setImportDoc] = useState("");
  const [importLoading, setImportLoading] = useState(false);
  const importGeneration = useRef(0);
  const viewGeneration = useRef(0);
  useEffect(() => () => {
    importGeneration.current += 1;
    viewGeneration.current += 1;
  }, []);
  const [replaceTarget, setReplaceTarget] = useState<ApiSpecSummary | null>(null);
  const [viewTarget, setViewTarget] = useState<ApiSpecSummary | null>(null);
  const [viewDoc, setViewDoc] = useState<string>("");
  const [deleteTarget, setDeleteTarget] = useState<ApiSpecSummary | null>(null);

  const searchPage = useMemo(
    () =>
      filterAndPage(
        allQuery.data ?? [],
        search,
        (spec, query) =>
          (spec.title ?? "").toLowerCase().includes(query) ||
          spec.id.toLowerCase().includes(query) ||
          spec.proxy_id.toLowerCase().includes(query) ||
          spec.tags.some((tag) => tag.toLowerCase().includes(query)),
        pagination.offset,
        pagination.limit,
      ),
    [allQuery.data, pagination.limit, pagination.offset, search],
  );
  const specs = linkResolves
    ? linkedSpecs
    : searching ? searchPage.items : (pageQuery.data?.items ?? []);
  const total = linkResolves
    ? linkedSpecs.length
    : searching ? searchPage.total : (pageQuery.data?.total ?? 0);
  // A cached match under a refresh stays visible, but the spec may have moved to
  // another proxy: nothing is replaced or deleted until the lookup settles.
  const linkUnsettled = linkResolves && !linkSettled;
  // While a cached answer without the spec is being refreshed, nothing is known.
  const linkRefreshing = linkUnsettled && linkedSpecs.length === 0;
  const collectionQuery: ReadQuery = linkRefreshing
    ? {
        data: undefined, isError: false, isLoading: true, isFetching: true,
        dataUpdatedAt: 0, error: null, refetch: linkQuery.refetch,
      }
    : linkResolves ? linkQuery : searching ? allQuery : pageQuery;
  const collectionAvailable = !linkUnsettled && resolveReadState(collectionQuery) === 'loaded';

  // Each opening is a new session, even when the same spec is reopened.
  const closeImport = () => {
    importGeneration.current += 1;
    setImportOpen(false);
    setImportLoading(false);
  };

  const openReplace = async (spec: ApiSpecSummary) => {
    if (!canWrite.allowed) return;
    const generation = ++importGeneration.current;
    setReplaceTarget(spec);
    setImportDoc("");
    setImportLoading(true);
    setImportOpen(true);
    try {
      const doc = await apiSpecsApi.getDocument(scope, spec.id);
      if (generation === importGeneration.current) setImportDoc(doc);
    } catch (err) {
      const message = await getApiErrorMessage(err, "Failed to load document");
      if (generation === importGeneration.current) toast("error", message);
    } finally {
      if (generation === importGeneration.current) setImportLoading(false);
    }
  };

  const handleImport = async () => {
    if (!canWrite.allowed) return;
    if (
      importLoading ||
      getOutcomeLatches().has(writeLatchKey) ||
      isWriteInFlight(writeLatchKey) ||
      (replaceTarget && !collectionAvailable)
    ) {
      return;
    }
    if (!importDoc.trim()) {
      toast("error", "Paste an OpenAPI document first");
      return;
    }
    const generation = importGeneration.current;
    const namespace = scope.namespace;
    // Released in `finally`, whatever became of this workspace meanwhile.
    const release = beginWrite(writeLatchKey);
    try {
      let message: string;
      if (replaceTarget) {
        await updateSpec.mutateAsync({ id: replaceTarget.id, document: importDoc });
        message = `Spec ${replaceTarget.title ?? replaceTarget.id} replaced`;
      } else {
        const created = await importSpec.mutateAsync(importDoc);
        message = `Spec imported — proxy ${created.proxy_id} created`;
      }
      // The result is reported even if the dialog was closed meanwhile; only
      // the dialog it was submitted from is closed.
      toast("success", message);
      if (generation !== importGeneration.current) return;
      closeImport();
      setImportDoc("");
      setReplaceTarget(null);
    } catch (err) {
      // A recognized committed-but-not-live answer saved the document: report
      // it as saved and close the dialog, so the same import is not submitted
      // a second time. Cached reads are refreshed by the mutation cache.
      const committed = getCommittedWrite(err);
      if (committed) {
        toast(
          "warning",
          committedWriteMessage(
            replaceTarget
              ? `Spec ${replaceTarget.title ?? replaceTarget.id} replaced`
              : "Spec imported",
            committed,
          ),
        );
        if (generation !== importGeneration.current) return;
        closeImport();
        setImportDoc("");
        setReplaceTarget(null);
        return;
      }
      // Retain the warning even if the operator closed/reopened the dialog.
      // It is installed before the write is released, so the namespace is
      // never briefly both idle and unlatched.
      if (err instanceof MutationOutcomeUnknownError) {
        latchOutcome({ kind: "api_spec_write", namespace, message: err.message });
      }
      const message = await getApiErrorMessage(err, "Spec import failed");
      // The gateway's refusal of the write is reported, as its success is, even
      // if the dialog was closed meanwhile.
      if (generation === importGeneration.current || isDefiniteRefusal(err)) toast("error", message);
    } finally {
      release();
    }
  };

  const closeView = () => {
    viewGeneration.current += 1;
    setViewTarget(null);
  };

  const openView = async (spec: ApiSpecSummary) => {
    const generation = ++viewGeneration.current;
    setViewTarget(spec);
    setViewDoc("Loading…");
    try {
      const doc = await apiSpecsApi.getDocument(scope, spec.id);
      if (generation === viewGeneration.current) setViewDoc(doc);
    } catch (err) {
      const message = await getApiErrorMessage(err, "Failed to load document");
      if (generation === viewGeneration.current) setViewDoc(message);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="API Specs"
        description="Import OpenAPI documents to declaratively create proxies, upstreams, and plugins. Replacing a spec re-syncs its owned resources; deleting it cascades."
        actions={
          <Button
            disabled={!canWrite.allowed}
            onClick={() => {
              importGeneration.current += 1;
              setImportLoading(false);
              setReplaceTarget(null);
              setImportDoc(IMPORT_TEMPLATE);
              setImportOpen(true);
            }}
          >
            <PlusIcon />
            Import Spec
          </Button>
        }
      />

      <CapabilityNotice verdict={canWrite} />

      {unknownWrite && (
        <div
          role="alert"
          className="rounded-lg border border-warning/40 bg-warning/5 p-4 space-y-3"
        >
          <div>
            <p className="text-sm font-semibold text-warning">
              Spec write outcome unknown — imports and replacements are disarmed
            </p>
            <p className="text-sm text-text-secondary mt-1">{unknownWrite}</p>
          </div>
          <p className="text-xs text-text-muted">
            Foundry cannot tell from the spec list whether that write ran: the gateway
            assigns the spec id, and a spec holding the same document may already have
            existed. Check the spec list below, and the proxy, upstream, and plugins the
            document declares, before allowing another import or replacement.
          </p>
          <Button
            size="sm"
            variant="secondary"
            disabled={writePending}
            onClick={() => setRearmTarget(writeLatch ?? null)}
          >
            Allow another import or replacement
          </Button>
        </div>
      )}

      <SearchBar
        value={search}
        onChange={(value) => {
          setSearch(value);
          if (linkOpen) {
            setEditedListAfter(linkMissedAt);
            setLinkOpen(false);
          }
          pagination.setParams({ offset: 0, limit: pagination.limit });
        }}
        placeholder="Search by title, ID, proxy, or tag..."
        className="max-w-md"
      />

      {linkUnmatched && !linkInconsistent && (
        <p role="status" className="text-sm text-warning break-all">
          Spec {initialSpec} is not bound to proxy {linkedProxy} in this namespace.
          {linkQuery.data?.[0]
            ? ` That proxy is bound to spec ${linkQuery.data[0].id}.`
            : " That proxy has no bound spec."}{" "}
          The list below is a search of every spec for this ID.
        </p>
      )}

      <ReadState queries={[collectionQuery]} label="API specs" optionalFeature>
        <Card padding="none" className="overflow-hidden">
          {specs.length === 0 && (
            <EmptyState
              title={total > 0 ? "No results on this page" : search ? "No matching specs" : "No API specs yet"}
              description={
                total > 0
                  ? "Use Go to last page below to return to the available results."
                  : search
                  ? "Try adjusting your search terms."
                  : "Import an OpenAPI document with an x-ferrum-proxy extension to create a spec-managed proxy."
              }
            />
          )}
          {specs.map((spec) => (
            <div
              key={spec.id}
              className="px-4 py-3 border-b border-border/50 last:border-b-0 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-text-primary">
                    {spec.title ?? spec.id}
                  </span>
                  {spec.info_version && <Badge variant="blue">v{spec.info_version}</Badge>}
                  <Badge variant="default">OpenAPI {spec.spec_version}</Badge>
                  <Badge variant="orange">{spec.operation_count} ops</Badge>
                  {spec.tags.slice(0, 4).map((tag) => (
                    <Badge key={tag} variant="purple">{tag}</Badge>
                  ))}
                </div>
                <p
                  className="text-xs text-text-muted mt-1 font-mono truncate"
                  title={`proxy: ${spec.proxy_id} · ${formatBytes(spec.uncompressed_size)} · updated ${formatDateTime(spec.updated_at)}`}
                >
                  proxy: {spec.proxy_id} · {formatBytes(spec.uncompressed_size)} ·
                  updated {formatDateTime(spec.updated_at)}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button variant="secondary" size="sm" onClick={() => void openView(spec)}>
                  View
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canWrite.allowed || linkUnsettled}
                  onClick={() => void openReplace(spec)}
                >
                  Replace
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canWrite.allowed || linkUnsettled}
                  onClick={() => setDeleteTarget(spec)}
                  aria-label={`Delete spec ${spec.title ?? spec.id}`}
                  title="Delete spec"
                >
                  <svg className="w-4 h-4 text-danger" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </Button>
              </div>
            </div>
          ))}
        </Card>

        {total > 0 && (
          <PaginationControls
            offset={linkResolves ? 0 : pagination.offset}
            limit={pagination.limit}
            total={total}
            onChange={pagination.setParams}
          />
        )}
      </ReadState>

      {/* Import / replace dialog */}
      <Dialog open={importOpen} onOpenChange={(open) => !open && closeImport()}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogTitle>
            {replaceTarget
              ? `Replace ${replaceTarget.title ?? replaceTarget.id}`
              : "Import OpenAPI Spec"}
          </DialogTitle>
          <div className="space-y-4 mt-4">
            <p className="text-xs text-text-muted">
              YAML or JSON. The document must carry an{" "}
              <code className="font-mono">x-ferrum-proxy</code> extension;{" "}
              <code className="font-mono">x-ferrum-upstream</code>,{" "}
              <code className="font-mono">x-ferrum-plugins</code>, and{" "}
              <code className="font-mono">x-ferrum-validate</code> are optional.
            </p>
            {unknownWrite && (
              <p role="alert">
                {unknownWrite} Close this dialog and check the spec list; once you have,
                use “Allow another import or replacement” on the page.
              </p>
            )}
            <textarea
              aria-label="OpenAPI document"
              disabled={importLoading || Boolean(unknownWrite)}
              placeholder={importLoading ? "Loading current document…" : "Paste an OpenAPI document"}
              value={importDoc}
              onChange={(e) => setImportDoc(e.target.value)}
              rows={18}
              className="w-full bg-code-bg border border-border rounded-lg px-3 py-2 text-text-primary text-xs font-mono placeholder:text-text-muted focus:border-orange focus:ring-1 focus:ring-orange/30 resize-y"
              spellCheck={false}
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={closeImport}>
                Cancel
              </Button>
              <Button
                onClick={handleImport}
                disabled={
                  importLoading ||
                  Boolean(unknownWrite) ||
                  writePending ||
                  (!!replaceTarget && !collectionAvailable)
                }
                loading={writePending}
              >
                {replaceTarget ? "Replace Spec" : "Import Spec"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* View dialog */}
      <Dialog open={!!viewTarget} onOpenChange={(open) => !open && closeView()}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogTitle>{viewTarget?.title ?? viewTarget?.id ?? "Spec"}</DialogTitle>
          <pre className="mt-4 text-xs font-mono text-text-secondary bg-code-bg rounded-lg p-4 overflow-x-auto whitespace-pre-wrap max-h-[60vh]">
            {viewDoc}
          </pre>
        </DialogContent>
      </Dialog>

      {/* Deliberate re-arm of an outcome-unknown spec write */}
      <ConfirmDialog
        open={rearmTarget !== null && unknownWrite !== null}
        onOpenChange={(open) => !open && setRearmTarget(null)}
        title="Allow another spec import or replacement?"
        description={`The earlier write in namespace "${scope.namespace}" may already have run. Confirm only after reading the spec list and the resources it manages back from the gateway; another import or replacement is sent as a new request.`}
        confirmLabel="I've checked — allow writes"
        variant="primary"
        onConfirm={() => {
          if (!rearmTarget || isWriteInFlight(writeLatchKey)) return;
          setRearmTarget(null);
          if (!releaseOutcomeLatch(writeLatchKey, rearmTarget)) {
            toast("warning", "Another spec write's outcome became unknown meanwhile; review it before allowing writes again.");
          }
        }}
      />

      {/* Delete confirm */}
      <ConfirmDialog
        open={!!deleteTarget && collectionAvailable}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={`Delete spec ${deleteTarget?.title ?? deleteTarget?.id}?`}
        description="This cascades: the spec's proxy, ALL of that proxy's plugins, and any spec-owned upstream are deleted."
        confirmLabel="Delete Spec"
        loading={deleteSpec.isPending}
        onConfirm={async () => {
          if (!deleteTarget || !collectionAvailable || !canWrite.allowed) return;
          try {
            const deleted = await deleteSpec.mutateAsync(deleteTarget.id);
            if (deleted.committed) {
              toast("warning", committedWriteMessage("Spec and owned resources deleted", deleted.committed));
            } else {
              toast("success", "Spec and owned resources deleted");
            }
          } catch (err) {
            toast("error", await getApiErrorMessage(err, "Delete failed"));
          } finally {
            setDeleteTarget(null);
          }
        }}
      />
    </div>
  );
}
