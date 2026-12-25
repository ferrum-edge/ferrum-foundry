import { ResourceLabels } from "@/components/shared/ResourceLabels";
/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – Consumer detail / edit page                       */
/* ------------------------------------------------------------------ */

import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { GeneratedResourceNotice } from "@/components/shared/GeneratedResource";
import { isAddressableResourceId } from "@/lib/resourceId";
import {
  useConsumer,
  useUpdateConsumer,
  useDeleteConsumer,
} from "@/hooks/useConsumers";
import { useAllProxies } from "@/hooks/useProxies";
import { useAllPluginConfigs } from "@/hooks/usePlugins";
import { ReadState, ReadStateNotice } from '@/components/shared/ReadState';
import { resolveReadState } from '@/lib/readState';
import { useToast } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { GRID_HEADER_CLASS, GRID_ROW_CLASS, ResourceGrid } from "@/components/ui/ResourceGrid";
import { PageHeader } from "@/components/shared/PageHeader";
import { LocalPagination } from "@/components/shared/LocalPagination";
import { TrashIcon } from "@/components/ui/icons";
import { Badge } from "@/components/ui/Badge";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/Tabs";
import { ConsumerForm } from "@/components/forms/ConsumerForm";
import {
  CredentialForm,
  CREDENTIAL_TYPES,
} from "@/components/forms/CredentialForm";
import { committedWriteMessage, getApiErrorMessage, getCommittedWrite } from "@/api/client";
import { analyzeProxyPolicy } from "@/lib/effectivePolicy";
import { STALE_EDITOR_MESSAGE } from "@/lib/editorIdentity";
import { useEditorIdentity, type EditorSession } from "@/hooks/useEditorIdentity";
import { useCapabilities } from "@/stores/capabilities";
import { ReadOnlySurface, WriteAction } from "@/components/shared/CapabilityGate";
import type { CapabilityVerdict } from "@/lib/capabilities";
import type { ConsumerCreate, Consumer } from "@/api/types";
import * as consumersApi from "@/api/consumers";
import { isStaleResourceError, validatorOf, type StaleResourceDetail } from "@/api/conditionalWrite";
import { StaleWriteDialog } from "@/components/shared/StaleWriteDialog";
import { useDraftReload } from "@/hooks/useDraftReload";
import { useLocalPage } from "@/hooks/useLocalPage";
import { reseedAfterCommit, useEditBaseline } from "@/hooks/useEditBaseline";
import { formatDateTime } from "@/lib/format";

const UNDERSCORES_PATTERN = /_/g;

/* ================================================================== */
/*  ConsumerDetailPage                                                 */
/* ================================================================== */

/**
 * The route component survives a namespace switch; the editor below it does
 * not. Everything that can hold tenant data or a pending action — the form,
 * credential drafts, the ACL input, the delete confirmation — lives in
 * `ConsumerEditor`, which is keyed on `{ namespace, consumerId }` so a switch
 * remounts it against the newly selected tenant instead of carrying the
 * previous tenant's fields across (see `src/lib/editorIdentity.ts`).
 */
export default function ConsumerDetailPage() {
  const { consumerId } = useParams({ strict: false }) as {
    consumerId: string;
  };
  const { toast } = useToast();
  const session = useEditorIdentity(consumerId, {
    onStale: () => toast("warning", STALE_EDITOR_MESSAGE),
  });

  if (!isAddressableResourceId(consumerId)) return <GeneratedResourceNotice kind="Consumer" id={consumerId} />;
  return <ConsumerEditor key={session.key} session={session} />;
}

function ConsumerEditor({ session }: { session: EditorSession }) {
  const consumerId = session.identity.resourceId;
  const navigate = useNavigate();
  const { toast } = useToast();

  const { capabilities } = useCapabilities();
  const capability = capabilities.consumers;
  const credentialCapability = capabilities.consumerCredentials;
  const updateConsumer = useUpdateConsumer();
  const deleteConsumer = useDeleteConsumer();
  const detailLive = !deleteConsumer.isPending && !deleteConsumer.isSuccess;
  const resourceQuery = useConsumer(consumerId, detailLive);
  const { data: consumer, isLoading, isFetching, dataUpdatedAt } = resourceQuery;

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [conflict, setConflict] = useState<StaleResourceDetail | null>(null);
  // Bumped only by an explicit "discard my draft and reload".
  const [formGeneration, setFormGeneration] = useState(0);

  // The Details form's baseline: the consumer it was seeded with, advanced
  // only by an accepted response. See `docs/concurrent-edits.md`.
  const baseline = useEditBaseline(consumer, consumersApi.consumerWriteGuard);

  // The matched-proxy answer needs every proxy and plugin config in the
  // namespace. Opening a consumer to edit its username must not pay for
  // that, so both traversals start when the Matched Proxies tab is first
  // opened and stay enabled afterwards (docs/data-loading.md).
  const [policyRequested, setPolicyRequested] = useState(false);
  const openTab = (tab: string) => {
    if (tab === "proxies") setPolicyRequested(true);
  };
  const proxiesQuery = useAllProxies(policyRequested);
  const pluginsQuery = useAllPluginConfigs(policyRequested);
  const { data: allProxies } = proxiesQuery;
  const { data: allPluginConfigs } = pluginsQuery;
  const policyQueries = [resourceQuery, proxiesQuery, pluginsQuery];
  const policyKnown =
    policyRequested && policyQueries.every((query) => resolveReadState(query) === 'loaded');

  const authorizedProxies = useMemo(() => {
    if (!policyKnown || !consumer || !allProxies || !allPluginConfigs) return [];

    return allProxies
      .map((proxy) => {
        // A consumer's access depends on nobody else, so analyze this one
        // consumer rather than every consumer in the namespace per proxy.
        // `analyzeProxyPolicy` resolves each proxy from a plugin-attachment
        // index memoized on the plugin collection's identity, so this loop
        // does not rescan every configuration per proxy (#454).
        const analysis = analyzeProxyPolicy(proxy, allPluginConfigs, [consumer]);
        const result = analysis.consumers[0];
        if (!result || (result.decision !== "allowed" && result.decision !== "conditional")) {
          return null;
        }
        return {
          proxy,
          authTypes: analysis.authPlugins.map((plugin) => plugin.plugin_name),
          result,
          evaluatedAt: analysis.evaluatedAt,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [consumer, allProxies, allPluginConfigs, policyKnown]);
  // Every proxy is evaluated; only one page of the matches is mounted.
  const proxyPage = useLocalPage(authorizedProxies, policyKnown);
  const proxyResultsRef = useRef<HTMLDivElement>(null);

  /* ---------- Handlers ---------- */

  // Both handlers are bound to the identity this editor opened for; a call
  // that outlives it is discarded with a toast rather than acting on the
  // consumer now on screen.
  const handleSubmit = session.bind(async (data: ConsumerCreate) => {
    if (!consumer || !capability.allowed) return;
    try {
      const updated = await updateConsumer.mutateAsync({
        id: consumerId,
        data,
        guard: baseline.current(),
      });
      baseline.adopt(updated);
      toast("success", "Consumer updated successfully");
    } catch (err: unknown) {
      if (isStaleResourceError(err)) {
        setConflict(err.detail);
        return;
      }
      const committed = getCommittedWrite(err);
      if (committed) {
        // Saved, only not yet live: reseed from the gateway, as on the proxy
        // detail page.
        const reseeded = await reseedAfterCommit(resourceQuery.refetch, baseline, () =>
          setFormGeneration((generation) => generation + 1),
        );
        toast(
          "warning",
          committedWriteMessage("Consumer saved", committed) +
            (reseeded ? "" : " Foundry could not re-read the consumer; reload it before saving again."),
        );
        return;
      }
      const message = await getApiErrorMessage(err, "Failed to update consumer");
      toast("error", message);
    }
  });

  /**
   * Deliberate restart: drop the draft and reseed the form from the gateway.
   * The dialog and draft stay until the fresh read lands (`useDraftReload`).
   */
  const draftReload = useDraftReload();
  const handleDiscardAndReload = () => draftReload.reload(
    () => resourceQuery.refetch(),
    (fresh) => {
      baseline.adopt(fresh);
      setFormGeneration((generation) => generation + 1);
      setConflict(null);
    },
    () => toast("error", "Could not re-read the consumer; your draft was kept. Try again."),
  );

  const handleDelete = session.bind(async () => {
    if (!consumer || !capability.allowed) return;
    try {
      // Judged against the consumer this page is displaying — see the proxy
      // detail page.
      const deleted = await deleteConsumer.mutateAsync({
        id: consumerId,
        guard: consumersApi.consumerDeleteGuard(consumer),
      });
      if (deleted.committed) {
        toast("warning", committedWriteMessage("Consumer deleted", deleted.committed));
      } else {
        toast("success", "Consumer deleted successfully");
      }
      // The delete reconciled its own resource either way; only the
      // editor still on screen may leave for the collection.
      if (session.isCurrent()) navigate({ to: "/consumers" });
    } catch (err: unknown) {
      if (isStaleResourceError(err)) {
        setDeleteOpen(false);
        setConflict(err.detail);
        return;
      }
      const message = await getApiErrorMessage(err, "Failed to delete consumer");
      toast("error", message);
    }
  });

  /* ---------- Loading / Error states ---------- */

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-3xl">
        <SkeletonCard />
        <SkeletonCard />
      </div>
    );
  }

  if (!consumer) {
    if (deleteConsumer.isPending || deleteConsumer.isSuccess) {
      return null;
    }
    return (
      <div className="max-w-2xl space-y-4">
        {/* Denied, unavailable or gone: the shared notice says which, instead
            of a fixed failure line (#680). */}
        <ReadStateNotice query={resourceQuery} label="Consumer configuration" />
        <Button
          variant="secondary"
          onClick={() => navigate({ to: "/consumers" })}
        >
          Back to Consumers
        </Button>
      </div>
    );
  }

  /* ---------- Render ---------- */

  return (
    <div className="space-y-6 max-w-3xl">
      {resourceQuery.isError && (
        <ReadStateNotice query={resourceQuery} label="Consumer configuration" />
      )}
      <PageHeader
        title={consumer.username}
        meta={consumer.id}
        breadcrumbs={[
          { label: "Consumers", to: "/consumers" },
          { label: consumer.username },
        ]}
        actions={
          <WriteAction verdict={capability}>
            <Button variant="danger" onClick={() => setDeleteOpen(true)}>
              <TrashIcon />
              Delete
            </Button>
          </WriteAction>
        }
      />

      <ResourceLabels labels={consumer.labels} />

      {/* Tabs */}
      <Tabs defaultValue="details" onValueChange={openTab}>
        <TabsList>
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="credentials">Credentials</TabsTrigger>
          <TabsTrigger value="acl">ACL Groups</TabsTrigger>
          <TabsTrigger value="proxies">
            Matched Proxies ({policyKnown ? authorizedProxies.length : 'unknown'})
          </TabsTrigger>
        </TabsList>

        {/* ── Details Tab ── */}
        <TabsContent value="details" keepMounted>
          <Card>
            <ConsumerForm
              key={formGeneration}
              initialData={consumer}
              onSubmit={handleSubmit}
              isLoading={updateConsumer.isPending}
              capability={capability}
            />
          </Card>
        </TabsContent>

        {/* ── Credentials Tab ── */}
        <TabsContent value="credentials" keepMounted>
          <div className="space-y-6">
            <ReadOnlySurface
              verdict={credentialCapability}
              noticeClassName=""
              contentClassName="space-y-6"
            >
              {CREDENTIAL_TYPES.map((credType) => (
                <Card key={credType}>
                  <CredentialForm
                    session={session}
                    credentialType={credType}
                    existingCredentials={consumer.credentials?.[credType]}
                    consumerEtag={validatorOf(consumer)}
                    revision={dataUpdatedAt}
                    isRefreshing={isFetching}
                    capability={credentialCapability}
                  />
                </Card>
              ))}
            </ReadOnlySurface>
          </div>
        </TabsContent>

        {/* ── ACL Groups Tab ── */}
        <TabsContent value="acl">
          <Card>
            <AclGroupsManager
              session={session}
              consumer={consumer}
              capability={capability}
              onConflict={setConflict}
            />
          </Card>
        </TabsContent>

        {/* ── Authorized Proxies Tab ── */}
        <TabsContent value="proxies">
          <ReadState queries={policyQueries} label="Authorized proxies">
            <p className="text-text-muted text-sm mb-3">
              Includes allowed and conditional matches. Basic-auth matches are conditional
              when no other matching credential is observable.
            </p>
            {authorizedProxies.length === 0 ? (
              <Card>
                <div className="flex flex-col items-center text-center py-8">
                  <p className="text-text-secondary">
                    No proxy is conclusively or conditionally matched for this consumer.
                  </p>
                  <p className="text-text-muted text-sm mt-2 max-w-md">
                    Review effective authentication plugins and ACL rules.
                    Basic credential presence cannot be determined from consumer responses.
                  </p>
                </div>
              </Card>
            ) : (
              <ResourceGrid
                label="Authorized proxies"
                minWidth="40rem"
                regionRef={proxyResultsRef}
              >
                <div className={`grid grid-cols-[2fr_1.5fr_1fr_2fr] gap-4 ${GRID_HEADER_CLASS}`}>
                  <span>Proxy</span>
                  <span>Listen Path</span>
                  <span>Auth Type</span>
                  <span>Decision / Evidence</span>
                </div>
                {/* Keyed on the page, so each one opens at its first row. */}
                <div
                  key={proxyPage.controls.offset}
                  className="max-h-[400px] overflow-y-auto divide-y divide-border/50"
                >
                  {proxyPage.rows.map(({ proxy, authTypes, result, evaluatedAt }) => (
                    <Link
                      key={proxy.id}
                      to="/proxies/$proxyId"
                      params={{ proxyId: proxy.id }}
                      className={`grid grid-cols-[2fr_1.5fr_1fr_2fr] gap-4 ${GRID_ROW_CLASS} text-sm hover:bg-bg-card-hover transition-colors`}
                    >
                      <div className="min-w-0">
                        <span className="text-text-primary font-medium break-all block">
                          {proxy.name || proxy.id}
                        </span>
                        {proxy.name && (
                          <span className="text-text-muted text-xs font-mono break-all block">
                            {proxy.id}
                          </span>
                        )}
                      </div>
                      <span className="text-text-secondary font-mono break-all">
                        {proxy.listen_path}
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {authTypes.map((t) => (
                          <Badge key={t} variant="blue">
                            {t.replace(UNDERSCORES_PATTERN, " ")}
                          </Badge>
                        ))}
                      </div>
                      <div>
                        <Badge variant={result.decision === "allowed" ? "green" : "yellow"}>
                          {result.decision}
                        </Badge>
                        <p className="text-text-muted text-xs mt-1">
                          {result.reasons.join("; ")}
                        </p>
                        <p className="text-text-muted text-[11px] mt-1">
                          evaluated {formatDateTime(evaluatedAt)}
                        </p>
                      </div>
                    </Link>
                  ))}
                </div>
              </ResourceGrid>
            )}
            <div className="mt-3">
              <LocalPagination
                label="Authorized proxies"
                regionRef={proxyResultsRef}
                {...proxyPage.controls}
              />
            </div>
          </ReadState>
        </TabsContent>
      </Tabs>

      {/* Delete confirmation */}
      {/* Refused concurrent-edit save or delete */}
      <StaleWriteDialog
        conflict={conflict}
        onKeepEditing={() => {
          draftReload.abandon();
          setConflict(null);
        }}
        onDiscardAndReload={() => void handleDiscardAndReload()}
        reloading={draftReload.reloading}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete Consumer"
        description={`Are you sure you want to delete "${consumer.username}"? This will remove all associated credentials and cannot be undone.`}
        confirmLabel="Delete Consumer"
        variant="danger"
        onConfirm={handleDelete}
        loading={deleteConsumer.isPending}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  ACL Groups Manager                                                 */
/* ------------------------------------------------------------------ */

function AclGroupsManager({
  session,
  consumer,
  capability,
  onConflict,
}: {
  session: EditorSession;
  consumer: Consumer;
  capability: CapabilityVerdict;
  onConflict: (detail: StaleResourceDetail) => void;
}) {
  const groups = consumer.acl_groups;
  const consumerId = session.identity.resourceId;
  const { toast } = useToast();
  const updateConsumer = useUpdateConsumer();
  const [newGroup, setNewGroup] = useState("");

  const addGroup = session.bind(async () => {
    if (updateConsumer.isPending || !capability.allowed) return;
    const trimmed = newGroup.trim();
    if (!trimmed) return;
    if (groups.includes(trimmed)) {
      toast("warning", "Group already exists");
      return;
    }

    try {
      // The new list is computed from this render's consumer, so the guard is
      // built from the same object: a group change committed since is refused
      // rather than reverted (see `upstreams.targetsWriteGuard`).
      await updateConsumer.mutateAsync({
        id: consumerId,
        data: {
          username: consumer.username,
          ...(consumer.custom_id && { custom_id: consumer.custom_id }),
          acl_groups: [...groups, trimmed],
        },
        guard: consumersApi.consumerWriteGuard(consumer),
      });
      toast("success", `Added group "${trimmed}"`);
      setNewGroup("");
    } catch (err: unknown) {
      if (isStaleResourceError(err)) {
        onConflict(err.detail);
        return;
      }
      const committed = getCommittedWrite(err);
      if (committed) {
        // Added, only not yet live. The mutation has already refreshed this
        // consumer, so the next group edit starts from the committed list.
        toast("warning", committedWriteMessage(`Added group "${trimmed}"`, committed));
        setNewGroup("");
        return;
      }
      const message = await getApiErrorMessage(err, "Failed to add group");
      toast("error", message);
    }
  });

  const handleAddGroup = (e: FormEvent) => {
    e.preventDefault();
    void addGroup();
  };

  const handleRemoveGroup = session.bind(async (group: string) => {
    if (updateConsumer.isPending || !capability.allowed) return;
    try {
      await updateConsumer.mutateAsync({
        id: consumerId,
        data: {
          username: consumer.username,
          ...(consumer.custom_id && { custom_id: consumer.custom_id }),
          acl_groups: groups.filter((g) => g !== group),
        },
        guard: consumersApi.consumerWriteGuard(consumer),
      });
      toast("success", `Removed group "${group}"`);
    } catch (err: unknown) {
      if (isStaleResourceError(err)) {
        onConflict(err.detail);
        return;
      }
      const committed = getCommittedWrite(err);
      if (committed) {
        toast("warning", committedWriteMessage(`Removed group "${group}"`, committed));
        return;
      }
      const message = await getApiErrorMessage(err, "Failed to remove group");
      toast("error", message);
    }
  });

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void addGroup();
    }
  };

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold text-text-primary">ACL Groups</h3>
      <ReadOnlySurface verdict={capability} noticeClassName="" contentClassName="space-y-4">
        {/* Add group form */}
        <form onSubmit={handleAddGroup} className="flex items-end gap-3">
          <div className="flex-1">
            <label className="text-text-secondary text-sm font-medium block mb-1.5">
              Add Group
            </label>
            <input
              type="text"
              value={newGroup}
              onChange={(e) => setNewGroup(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Enter group name"
              className="w-full bg-bg-input border border-border rounded-lg px-3 py-2 text-text-primary text-sm placeholder:text-text-muted focus:border-orange focus:ring-1 focus:ring-orange/30 transition-colors duration-150"
            />
          </div>
          <Button
            type="submit"
            size="md"
            loading={updateConsumer.isPending}
            disabled={!newGroup.trim()}
          >
            Add
          </Button>
        </form>

        {/* Group list */}
        {groups.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {groups.map((group) => (
              <Badge key={group} variant="blue">
                <span className="flex items-center gap-1.5">
                  {group}
                  <button
                    type="button"
                    onClick={() => handleRemoveGroup(group)}
                    aria-label={`Remove group ${group}`}
                    className="text-text-muted hover:text-danger cursor-pointer transition-colors"
                    disabled={updateConsumer.isPending}
                  >
                    <svg
                      className="w-3 h-3"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M6 18L18 6M6 6l12 12"
                      />
                    </svg>
                  </button>
                </span>
              </Badge>
            ))}
          </div>
        ) : (
          <p className="text-text-muted text-sm py-2">
            No ACL groups assigned. Add a group above to control access.
          </p>
        )}
      </ReadOnlySurface>
    </div>
  );
}
