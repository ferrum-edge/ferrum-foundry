import { ProxyApiSpecsCard } from '@/components/shared/ProxyApiSpecsCard';
import { ResourceLabels } from "@/components/shared/ResourceLabels";
/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – Proxy detail / edit page                          */
/* ------------------------------------------------------------------ */

import { useCallback, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { GeneratedResourceNotice, PluginDetailLink } from "@/components/shared/GeneratedResource";
import { isAddressableResourceId } from "@/lib/resourceId";
import { useProxy, useUpdateProxy, useDeleteProxy } from "@/hooks/useProxies";
import { useAllPluginConfigs, useProxyPluginConfigs } from "@/hooks/usePlugins";
import { useUpstream } from "@/hooks/useUpstreams";
import { useAllConsumers } from "@/hooks/useConsumers";
import { ReadState, ReadStateNotice } from '@/components/shared/ReadState';
import { resolveReadState } from '@/lib/readState';
import { useToast } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { GRID_HEADER_CLASS, GRID_ROW_CLASS, ResourceGrid } from "@/components/ui/ResourceGrid";
import { PageHeader } from "@/components/shared/PageHeader";
import { LocalPagination } from "@/components/shared/LocalPagination";
import { TrashIcon } from "@/components/ui/icons";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { ProxyForm } from "@/components/forms/ProxyForm";
import { Badge } from "@/components/ui/Badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/Tabs";
import { committedWriteMessage, getApiErrorMessage, getCommittedWrite } from "@/api/client";
import { refuseMaskedResourceWrite } from "@/api/maskedSecretSites";
import { MaskedSecretRefusal } from "@/components/shared/MaskedSecretRefusal";
import * as proxiesApi from "@/api/proxies";
import {
  analyzeProxyPolicy,
  effectivePluginsForProxy,
  inapplicablePluginsForProxy,
} from "@/lib/effectivePolicy";
import { STALE_EDITOR_MESSAGE } from "@/lib/editorIdentity";
import { useEditorIdentity, type EditorSession } from "@/hooks/useEditorIdentity";
import { reseedAfterCommit, useEditBaseline } from "@/hooks/useEditBaseline";
import { isStaleResourceError, type StaleResourceDetail } from "@/api/conditionalWrite";
import { StaleWriteDialog } from "@/components/shared/StaleWriteDialog";
import { useDraftReload } from "@/hooks/useDraftReload";
import { useLocalPage } from "@/hooks/useLocalPage";
import { useCapabilities } from "@/stores/capabilities";
import { WriteAction } from "@/components/shared/CapabilityGate";
import type { Proxy, ProxyCreate, PluginConfig } from "@/api/types";
import { formatDateTime } from "@/lib/format";
import { isStreamProxy } from "@/lib/pluginProtocols";
import { McpToolsPanel } from "@/components/mcp/McpToolsPanel";
import { McpGovernanceCard } from "@/components/mcp/McpGovernanceCard";

const UNDERSCORES_PATTERN = /_/g;

/**
 * Plugin config JSON preview. Scrolls in both axes inside a bounded box so a
 * long line is never clipped mid-glyph by a horizontal-only overflow.
 */
function PluginConfigPreview({ config }: { config: Record<string, unknown> }) {
  return (
    <div className="bg-bg-secondary rounded p-2 max-h-40 overflow-auto">
      <pre className="text-xs text-text-muted whitespace-pre">
        {JSON.stringify(config, null, 2)}
      </pre>
    </div>
  );
}

/**
 * The route component survives a namespace switch; `ProxyEditor` is keyed on
 * `{ namespace, proxyId }` so the form and the delete confirmation remount
 * against the newly selected tenant (see `src/lib/editorIdentity.ts`).
 */
export default function ProxyDetailPage() {
  const { proxyId } = useParams({ strict: false }) as { proxyId: string };
  const { toast } = useToast();
  const session = useEditorIdentity(proxyId, {
    onStale: () => toast("warning", STALE_EDITOR_MESSAGE),
  });

  if (!isAddressableResourceId(proxyId)) return <GeneratedResourceNotice kind="Proxy" id={proxyId} />;
  return <ProxyEditor key={session.key} session={session} />;
}

function ProxyEditor({ session }: { session: EditorSession }) {
  const proxyId = session.identity.resourceId;
  const navigate = useNavigate();
  const { toast } = useToast();

  const { capabilities, facts } = useCapabilities();
  const capability = capabilities.proxies;
  const updateProxy = useUpdateProxy();
  const deleteProxy = useDeleteProxy();
  // Disable before cache retirement so removeQueries cannot refetch the
  // deleted id and pop a 404 modal on top of the success toast (#328).
  const detailLive = !deleteProxy.isPending && !deleteProxy.isSuccess;
  const resourceQuery = useProxy(proxyId, detailLive);
  const { data: proxy, isLoading } = resourceQuery;

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [conflict, setConflict] = useState<StaleResourceDetail | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  // Bumped only by an explicit "discard my draft and reload"; a background
  // refetch never remounts the form (see `src/lib/editorIdentity.ts`).
  const [formGeneration, setFormGeneration] = useState(0);

  // The content this editor opened against, captured once and advanced only
  // by a canonical accepted response. This is what a save is judged against.
  const baseline = useEditBaseline(proxy, proxiesApi.proxyWriteGuard);

  /* ---------- Deferred policy reads ---------- */
  //
  // The effective-policy answer is an authorization conclusion, so it needs the
  // *complete* plugin and consumer collections — there is no bounded
  // reference query on the admin API to ask instead (`docs/data-loading.md`).
  // What is avoidable is paying for them before the operator asks the
  // question: opening an editor to change a timeout used to traverse both
  // collections. They now start when their tab is first opened and stay
  // enabled afterwards, so returning to a tab is instant.
  const [openedTabs, setOpenedTabs] = useState<ReadonlySet<string>>(
    () => new Set(["config"]),
  );
  const openTab = useCallback((tab: string) => {
    setOpenedTabs((opened) => (opened.has(tab) ? opened : new Set([...opened, tab])));
  }, []);
  // The MCP Tools tab's governance summary reads the same effective plugins.
  const pluginPolicyRequested =
    openedTabs.has("plugins") || openedTabs.has("consumers") || openedTabs.has("tools");
  const consumerPolicyRequested = openedTabs.has("consumers");

  const pluginsQuery = useAllPluginConfigs(pluginPolicyRequested);
  // What targets this proxy by `proxy_id`, attached or not. Edge filters it
  // (`GET /plugins/config?proxy_id=`), so it costs this proxy's configurations,
  // not the namespace — but it cannot replace the traversal above, because
  // global and proxy-group configurations carry no `proxy_id`.
  const targetingQuery = useProxyPluginConfigs(
    proxyId,
    detailLive && openedTabs.has("plugins"),
  );
  const consumersQuery = useAllConsumers(consumerPolicyRequested);
  const { data: allPluginConfigs } = pluginsQuery;
  const { data: allConsumers } = consumersQuery;
  const policyQueries = [resourceQuery, pluginsQuery, consumersQuery];
  const policyKnown =
    consumerPolicyRequested &&
    policyQueries.every((query) => resolveReadState(query) === 'loaded');
  const pluginQueries = [resourceQuery, pluginsQuery];
  const pluginsKnown =
    pluginPolicyRequested &&
    pluginQueries.every((query) => resolveReadState(query) === 'loaded');
  // The tab count is read lazily: before the tab is opened (or while it loads)
  // the label carries no count at all, and only a failed read says "unknown".
  const pluginsReadFailed =
    pluginPolicyRequested &&
    pluginQueries.some((query) => {
      const state = resolveReadState(query);
      return state === 'unavailable' || state === 'stale';
    });

  // Fetch the linked upstream when its tab is opened. The tab's own label is
  // decided by `proxy.upstream_id`, which the detail read already carries, so
  // nothing on screen waits for this.
  const { data: upstream, isLoading: upstreamLoading } = useUpstream(
    proxy?.upstream_id ?? "",
    detailLive && openedTabs.has("upstream"),
  );

  const policy = useMemo(
    () => proxy && policyKnown
      ? analyzeProxyPolicy(proxy, allPluginConfigs ?? [], allConsumers ?? [])
      : undefined,
    [proxy, allPluginConfigs, allConsumers, policyKnown],
  );
  // The plugins tab needs the plugin collection but not the consumer one, so
  // it does not wait on — or start — the consumer traversal.
  const proxyPlugins = useMemo(
    () => (proxy && pluginsKnown
      ? effectivePluginsForProxy(proxy, allPluginConfigs ?? [])
      : []),
    [proxy, allPluginConfigs, pluginsKnown],
  );
  // Attached but never invoked: HTTP-only plugins on a TCP/UDP listener.
  const skippedPlugins = useMemo(
    () => (proxy && pluginsKnown
      ? inapplicablePluginsForProxy(proxy, allPluginConfigs ?? [])
      : []),
    [proxy, allPluginConfigs, pluginsKnown],
  );
  // Proxy-scoped configurations that name this proxy but do not run on it:
  // disabled, or absent from the proxy's own `plugins` list (`proxy_id`
  // records intent, not attachment). Nothing else on the page shows them.
  const targetingQueries = [resourceQuery, targetingQuery];
  const idleTargeting = useMemo(() => {
    if (!proxy || !targetingQuery.data) return [];
    const attached = new Set(
      (proxy.plugins ?? []).map((association) => association.plugin_config_id),
    );
    return targetingQuery.data
      .filter((plugin) => !plugin.enabled || !attached.has(plugin.id))
      .map((plugin) => ({ plugin, attached: attached.has(plugin.id) }));
  }, [proxy, targetingQuery.data]);
  const visibleConsumers = useMemo(
    () => policy?.consumers.filter(
      (result) => result.decision === "allowed" || result.decision === "conditional",
    ) ?? [],
    [policy],
  );
  // Every consumer is evaluated; only one page of the matches is mounted.
  const consumerPage = useLocalPage(visibleConsumers, policy !== undefined);
  const consumerResultsRef = useRef<HTMLDivElement>(null);

  /* ---------- Handlers ---------- */

  const handleSubmit = session.bind(async (data: ProxyCreate) => {
    if (!proxy || !capability.allowed) return;
    setSaveError(null);
    try {
      const payload = proxiesApi.mergeFormUpdatePayload(proxy, data);
      // The form blocks a placeholder in a field it shows; this also covers
      // one it round-trips without showing.
      refuseMaskedResourceWrite("Proxy", proxyId, payload, facts.role);
      const updated = await updateProxy.mutateAsync({
        id: proxyId,
        data: payload,
        guard: baseline.current(),
      });
      // The accepted response is now what the gateway holds, so it becomes the
      // baseline the next save is judged against.
      baseline.adopt(updated);
      toast("success", "Proxy updated successfully");
    } catch (err: unknown) {
      if (isStaleResourceError(err)) {
        // Nothing was written and the draft is untouched: hand the operator the
        // comparison and let them decide. Never resend this body for them.
        setConflict(err.detail);
        return;
      }
      const committed = getCommittedWrite(err);
      if (committed) {
        // Saved, only not yet live. Reseed form and baseline from the gateway
        // so pressing Save again is not refused as a conflict with this very
        // commit (see `reseedAfterCommit`).
        const reseeded = await reseedAfterCommit(resourceQuery.refetch, baseline, () =>
          setFormGeneration((generation) => generation + 1),
        );
        toast(
          "warning",
          committedWriteMessage("Proxy saved", committed) +
            (reseeded ? "" : " Foundry could not re-read the proxy; reload it before saving again."),
        );
        return;
      }
      setSaveError(err);
      const message = await getApiErrorMessage(err, "Failed to update proxy");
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
    () => toast("error", "Could not re-read the proxy; your draft was kept. Try again."),
  );

  const handleDelete = session.bind(async () => {
    if (!proxy || !capability.allowed) return;
    try {
      // The delete is judged against the proxy this page is displaying, so
      // one that another writer changed since is refused rather than deleted
      // unseen. This operator's own saves have already advanced it.
      const deleted = await deleteProxy.mutateAsync({
        id: proxyId,
        guard: proxiesApi.proxyDeleteGuard(proxy),
      });
      if (deleted.committed) {
        toast("warning", committedWriteMessage("Proxy deleted", deleted.committed));
      } else {
        toast("success", "Proxy deleted successfully");
      }
      // The delete reconciled its own resource either way; only the
      // editor still on screen may leave for the collection.
      if (session.isCurrent()) navigate({ to: "/proxies" });
    } catch (err: unknown) {
      if (isStaleResourceError(err)) {
        setDeleteOpen(false);
        setConflict(err.detail);
        return;
      }
      const message = await getApiErrorMessage(err, "Failed to delete proxy");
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

  if (!proxy) {
    if (deleteProxy.isPending || deleteProxy.isSuccess) {
      return null;
    }
    return (
      <div className="max-w-2xl space-y-4">
        {/* Denied, unavailable or gone: the shared notice says which, instead
            of a fixed failure line (#680). */}
        <ReadStateNotice query={resourceQuery} label="Proxy configuration" />
        <Button
          variant="secondary"
          onClick={() => navigate({ to: "/proxies" })}
        >
          Back to Proxies
        </Button>
      </div>
    );
  }

  /* ---------- Render ---------- */

  return (
    <div className="space-y-6 max-w-3xl">
      {resourceQuery.isError && (
        <ReadStateNotice query={resourceQuery} label="Proxy configuration" />
      )}
      <PageHeader
        title={proxy.name || "Proxy Detail"}
        meta={proxy.id}
        breadcrumbs={[{ label: "Proxies", to: "/proxies" }, { label: proxy.name || proxy.id }]}
        actions={
          <WriteAction verdict={capability}>
            <Button variant="danger" onClick={() => setDeleteOpen(true)}>
              <TrashIcon />
              Delete
            </Button>
          </WriteAction>
        }
      />

      <ResourceLabels labels={proxy.labels} />
      <ProxyApiSpecsCard proxyId={proxyId} enabled={detailLive && !resourceQuery.isError} />

      <MaskedSecretRefusal error={saveError} />

      {/* Tabs */}
      <Tabs defaultValue="config" onValueChange={openTab}>
        <TabsList>
          <TabsTrigger value="config">Config</TabsTrigger>
          <TabsTrigger value="plugins">
            Plugins
            {pluginsKnown
              ? ` (${proxyPlugins.length})`
              : pluginsReadFailed
                ? " (unknown)"
                : ""}
          </TabsTrigger>
          <TabsTrigger value="consumers">
            Consumers
          </TabsTrigger>
          <TabsTrigger value="upstream">
            {proxy.upstream_id ? "Upstream (linked)" : "Upstream"}
          </TabsTrigger>
          {/* mcp_gateway is HTTP-only; a stream listener never runs it. */}
          {!isStreamProxy(proxy) && <TabsTrigger value="tools">MCP Tools</TabsTrigger>}
        </TabsList>

        {/* ── Config Tab ─────────────────────────────────────────── */}
        <TabsContent value="config" keepMounted>
          <Card>
            <ProxyForm
              key={formGeneration}
              initialData={proxy}
              onSubmit={handleSubmit}
              isLoading={updateProxy.isPending}
              capability={capability}
              role={facts.role}
            />
          </Card>
        </TabsContent>

        {/* ── Plugins Tab ────────────────────────────────────────── */}
        <TabsContent value="plugins">
          <ReadState queries={pluginQueries} label="Plugin policy">
            <div className="space-y-3">
              {proxyPlugins.length === 0 ? (
                <Card>
                  <div className="text-center py-8">
                    <p className="text-text-secondary mb-4">
                      No plugins run on this proxy.
                    </p>
                    <Link
                      to="/plugins/new"
                      className="text-orange hover:text-orange-light font-medium transition-colors"
                    >
                      Create a plugin
                    </Link>
                  </div>
                </Card>
              ) : (
                <>
                  {/* Plugin association IDs from the proxy object */}
                  {(proxy.plugins ?? []).length > 0 && (
                    <Card>
                      <h3 className="text-sm font-semibold text-text-secondary uppercase tracking-wide mb-3">
                        Plugin Associations
                      </h3>
                      <div className="flex flex-wrap gap-2">
                        {(proxy.plugins ?? []).map((assoc) => (
                          <PluginDetailLink
                            key={assoc.plugin_config_id}
                            pluginId={assoc.plugin_config_id}
                            className="font-mono text-xs text-orange hover:text-orange-light transition-colors"
                          >
                            <Badge variant="orange">{assoc.plugin_config_id}</Badge>
                          </PluginDetailLink>
                        ))}
                      </div>
                    </Card>
                  )}

                  {/* Scoped plugin configs */}
                  {proxyPlugins.map((plugin: PluginConfig) => (
                    <PluginDetailLink
                      key={plugin.id}
                      pluginId={plugin.id}
                      className="block"
                    >
                      <Card className="hover:border-orange/40 transition-colors cursor-pointer">
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-semibold text-text-primary">
                            {plugin.plugin_name}
                          </span>
                          <Badge variant={plugin.enabled ? "green" : "red"}>
                            {plugin.enabled ? "Enabled" : "Disabled"}
                          </Badge>
                        </div>
                        <PluginConfigPreview config={plugin.config} />
                      </Card>
                    </PluginDetailLink>
                  ))}
                </>
              )}

              {/* Attached but never invoked on an L4 listener */}
              {skippedPlugins.length > 0 && (
                <Card>
                  <h3 className="text-sm font-semibold text-text-muted uppercase tracking-wide">
                    Not applied on this stream proxy
                  </h3>
                  <p className="text-text-muted text-sm mt-1 mb-3">
                    The gateway skips HTTP-only plugins on TCP/UDP listeners,
                    including a WAF configured without active stream inspection.
                  </p>
                  <div className="space-y-2">
                    {skippedPlugins.map((plugin) => (
                      <PluginDetailLink
                        key={plugin.id}
                        pluginId={plugin.id}
                        className="block rounded-lg border border-border p-3 opacity-70 hover:opacity-100 transition-opacity"
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-medium text-text-secondary">
                            {plugin.plugin_name}
                          </span>
                          <Badge variant="default">HTTP only</Badge>
                        </div>
                        <PluginConfigPreview config={plugin.config} />
                      </PluginDetailLink>
                    ))}
                  </div>
                </Card>
              )}
            </div>
          </ReadState>
          <div className="mt-3">
            <ReadState queries={targetingQueries} label="Plugins targeting this proxy">
              {idleTargeting.length > 0 && (
                <Card>
                  <h3 className="text-sm font-semibold text-text-muted uppercase tracking-wide">
                    Targeting this proxy, not running
                  </h3>
                  <p className="text-text-muted text-sm mt-1 mb-3">
                    These proxy-scoped plugins name this proxy but do not run on it until
                    they are enabled and the proxy lists them.
                  </p>
                  <div className="space-y-2">
                    {idleTargeting.map(({ plugin, attached }) => (
                      <PluginDetailLink
                        key={plugin.id}
                        pluginId={plugin.id}
                        className="block rounded-lg border border-border p-3 opacity-70 hover:opacity-100 transition-opacity"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-text-secondary">
                            {plugin.plugin_name}
                          </span>
                          <span className="flex gap-2">
                            {!plugin.enabled && <Badge variant="red">Disabled</Badge>}
                            {!attached && <Badge variant="default">Not attached</Badge>}
                          </span>
                        </div>
                        <p className="font-mono text-xs text-text-muted mt-1">{plugin.id}</p>
                      </PluginDetailLink>
                    ))}
                  </div>
                </Card>
              )}
            </ReadState>
          </div>
        </TabsContent>

        {/* ── Consumers Tab ──────────────────────────────────────── */}
        <TabsContent value="consumers">
          <ReadState queries={policyQueries} label="Authorized consumers">
            {!policy || (policy.authPlugins.length === 0 && visibleConsumers.length === 0) ? (
              <Card>
                <div className="flex flex-col items-center text-center py-8">
                  <p className="text-text-secondary">
                    No consumers are authorized for this proxy.
                  </p>
                  {policy?.configurationProblems.map((problem) => (
                    <p key={problem} className="text-danger text-sm mt-2 max-w-md">
                      {problem}
                    </p>
                  ))}
                  <p className="text-text-muted text-sm mt-2 max-w-md">
                    Attach an authentication plugin such as key auth, basic auth,
                    JWT, or mTLS to this proxy, or globally, to control who can
                    call it.
                  </p>
                  <Link to="/plugins/new" className="mt-4">
                    <Button size="sm" variant="secondary">
                      Add an authentication plugin
                    </Button>
                  </Link>
                </div>
              </Card>
            ) : (
              <div className="space-y-3">
                <Card>
                  <div className="flex flex-wrap items-center gap-2 mb-3">
                    <Badge variant={policy.conditional ? "yellow" : "green"}>
                      {policy.conditional ? "Conditional" : "Evaluated"}
                    </Badge>
                    {policy.authPlugins.map((plugin) => (
                      <Badge key={plugin.id} variant="blue">
                        {plugin.plugin_name} · {plugin.effectiveSource}
                      </Badge>
                    ))}
                  </div>
                  <p className="text-text-muted text-xs">
                    Complete gateway pagination · evaluated {formatDateTime(policy.evaluatedAt)}
                    {policy.latestConfigUpdate
                      ? ` · newest policy update ${formatDateTime(policy.latestConfigUpdate)}`
                      : ""}
                  </p>
                  {policy.reasons.map((reason) => (
                    <p key={reason} className="text-warning text-xs mt-2">{reason}</p>
                  ))}
                </Card>

                <ResourceGrid
                  label="Authorized consumers"
                  minWidth="40rem"
                  regionRef={consumerResultsRef}
                  emptyState={visibleConsumers.length === 0 && (
                    <p className="px-5 py-6 text-sm text-text-muted">
                      No stored consumer is conclusively or conditionally matched.
                    </p>
                  )}
                >
                  <div className={`grid grid-cols-[2fr_1fr_2fr] gap-4 ${GRID_HEADER_CLASS}`}>
                    <span>Username</span>
                    <span>Decision</span>
                    <span>Evidence</span>
                  </div>
                  {/* Keyed on the page, so each one opens at its first row. */}
                  <div
                    key={consumerPage.controls.offset}
                    className="max-h-[400px] overflow-y-auto divide-y divide-border/50"
                  >
                    {consumerPage.rows.map((result) => (
                      <Link
                        key={result.consumer.id}
                        to="/consumers/$consumerId"
                        params={{ consumerId: result.consumer.id }}
                        className={`grid grid-cols-[2fr_1fr_2fr] gap-4 ${GRID_ROW_CLASS} text-sm hover:bg-bg-card-hover transition-colors`}
                      >
                        <span className="text-text-primary font-medium break-all">
                          {result.consumer.username}
                        </span>
                        <Badge variant={result.decision === "allowed" ? "green" : "yellow"}>
                          {result.decision}
                        </Badge>
                        <span className="text-text-muted text-xs">
                          {result.reasons.join("; ")}
                        </span>
                      </Link>
                    ))}
                  </div>
                </ResourceGrid>
                <LocalPagination
                  label="Authorized consumers"
                  regionRef={consumerResultsRef}
                  {...consumerPage.controls}
                />
              </div>
            )}
          </ReadState>
        </TabsContent>

        {/* ── Upstream Tab ───────────────────────────────────────── */}
        <TabsContent value="upstream">
          {!proxy.upstream_id ? (
            <Card>
              <div className="text-center py-8">
                <p className="text-text-secondary">
                  No upstream configured for this proxy.
                </p>
              </div>
            </Card>
          ) : upstreamLoading ? (
            <SkeletonCard />
          ) : !upstream ? (
            <Card>
              <p className="text-text-secondary">
                Failed to load upstream data.
              </p>
            </Card>
          ) : (
            <div className="space-y-3">
              {/* Upstream summary */}
              <Card>
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <Link
                      to="/upstreams/$upstreamId"
                      params={{ upstreamId: upstream.id }}
                      className="text-lg font-semibold text-orange hover:text-orange-light transition-colors"
                    >
                      {upstream.name || upstream.id}
                    </Link>
                    {upstream.name && (
                      <p className="text-text-muted text-xs font-mono mt-0.5">
                        {upstream.id}
                      </p>
                    )}
                  </div>
                  <Badge variant="blue">{upstream.algorithm.replace(UNDERSCORES_PATTERN, " ")}</Badge>
                </div>

                <div className="flex gap-4 text-sm text-text-secondary">
                  <span>
                    <span className="font-medium text-text-primary">
                      {upstream.targets.length}
                    </span>{" "}
                    target{upstream.targets.length !== 1 ? "s" : ""}
                  </span>
                  {upstream.health_checks?.active && (
                    <Badge variant="green">Active health checks</Badge>
                  )}
                  {upstream.health_checks?.passive && (
                    <Badge variant="yellow">Passive health checks</Badge>
                  )}
                  {!upstream.health_checks?.active &&
                    !upstream.health_checks?.passive && (
                      <Badge variant="default">No health checks</Badge>
                    )}
                </div>
              </Card>

              {/* Targets list */}
              {upstream.targets.length > 0 && (
                <Card>
                  <h3 className="text-sm font-semibold text-text-secondary uppercase tracking-wide mb-3">
                    Targets
                  </h3>
                  <div className="space-y-2">
                    {upstream.targets.map((target, idx) => (
                      <div
                        key={`${target.host}:${target.port}-${idx}`}
                        className="flex items-center justify-between py-2 border-b border-border last:border-b-0"
                      >
                        <span className="font-mono text-sm text-text-primary">
                          {target.host}:{target.port}
                          {target.path ? target.path : ""}
                        </span>
                        <Badge variant="purple">weight: {target.weight}</Badge>
                      </div>
                    ))}
                  </div>
                </Card>
              )}
            </div>
          )}
        </TabsContent>

        {/* ── MCP Tools Tab ──────────────────────────────────────── */}
        {!isStreamProxy(proxy) && (
          <TabsContent value="tools">
            <McpToolsPanel
              proxyId={proxyId}
              enabled={detailLive && openedTabs.has("tools")}
              session={session}
              gatewayConfigured={
                pluginsKnown
                  ? proxyPlugins.some((plugin) => plugin.plugin_name === "mcp_gateway")
                  : undefined
              }
              governance={
                <ReadState queries={pluginQueries} label="AI governance">
                  <McpGovernanceCard plugins={proxyPlugins} />
                </ReadState>
              }
            />
          </TabsContent>
        )}
      </Tabs>

      {/* Refused concurrent-edit save */}
      <StaleWriteDialog
        conflict={conflict}
        onKeepEditing={() => {
          draftReload.abandon();
          setConflict(null);
        }}
        onDiscardAndReload={() => void handleDiscardAndReload()}
        reloading={draftReload.reloading}
      />

      {/* Delete confirmation */}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete Proxy"
        description={proxyDeleteDescription(proxy)}
        confirmLabel="Delete Proxy"
        variant="danger"
        onConfirm={handleDelete}
        loading={deleteProxy.isPending}
      />
    </div>
  );
}

/**
 * The delete keeps the proxy's upstream (`proxies.remove`, #806), so a
 * hand-managed proxy's confirmation says so. A spec-owned proxy's delete runs
 * Edge's spec cascade instead, which decides its upstream's fate.
 */
function proxyDeleteDescription(proxy: Proxy): string {
  const base = `Are you sure you want to delete "${proxy.name || proxy.id}"? This action cannot be undone.`;
  if (!proxy.upstream_id || proxy.api_spec_id) return base;
  return (
    `${base} Its upstream "${proxy.upstream_id}" is kept, even if no other route uses it; ` +
    "delete it from Upstreams if it is no longer needed."
  );
}
