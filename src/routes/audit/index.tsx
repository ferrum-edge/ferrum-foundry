/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – Audit log page                                    */
/* ------------------------------------------------------------------ */

import { AuditPipelineCard } from '@/components/health/AuditPipelineCard';
import { auditEmptyDescription } from '@/lib/auditStatus';
import { ReadState } from '@/components/shared/ReadState';
import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/PageHeader";
import { useAuditEvents } from "@/hooks/useOps";
import { useNewestHealth } from "@/stores/capabilities";
import { useNamespace } from "@/stores/namespace";
import type { AuditEvent } from "@/api/ops";
import { formatDateTime } from "@/lib/format";

const UNDERSCORES_PATTERN = /_/g;

const PAGE_SIZE = 50;

function outcomeBadge(outcome?: AuditEvent["outcome"]) {
  if (!outcome) return null;
  const variant =
    outcome === "success"
      ? "green"
      : outcome === "denied" || outcome === "failure"
        ? "red"
        : "yellow";
  return <Badge variant={variant}>{outcome.replace(UNDERSCORES_PATTERN, " ")}</Badge>;
}

function actionBadge(action: string) {
  const variant =
    action === "delete" ? "red" : action === "create" ? "green" : "blue";
  return <Badge variant={variant}>{action}</Badge>;
}

export default function AuditPage() {
  // Filters and offset belong to one namespace's log: a switch starts over at
  // the first page rather than asking the new namespace for an offset it may
  // not have, which would read as "No audit events".
  const { scope } = useNamespace();
  return <AuditLog key={scope.namespace} />;
}

function AuditLog() {
  const healthQuery = useNewestHealth(30_000);
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [resourceType, setResourceType] = useState("");
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);

  const query = useAuditEvents({
    ...(actor && { actor }),
    ...(action && { action }),
    ...(resourceType && { resource_type: resourceType }),
    limit: PAGE_SIZE,
    offset,
  });

  const { data } = query;
  const events = data?.items ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit Log"
        description="Recorded admin API mutations with actor, outcome, and a redacted diff."
      />

      <AuditPipelineCard query={healthQuery} />

      {/* Filters */}
      <div className="grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-end">
        <div className="sm:w-48">
          <Input label="Actor" value={actor} onChange={(e) => { setActor(e.target.value); setOffset(0); }} placeholder="JWT subject" />
        </div>
        <div className="sm:w-44">
          <Select
            label="Action"
            value={action || "all"}
            onValueChange={(v) => { setAction(v === "all" ? "" : v); setOffset(0); }}
            options={[
              { value: "all", label: "All actions" },
              { value: "create", label: "Create" },
              { value: "update", label: "Update" },
              { value: "delete", label: "Delete" },
              { value: "backup", label: "Backup" },
              { value: "restore", label: "Restore" },
            ]}
          />
        </div>
        <div className="sm:w-48">
          <Select
            label="Resource"
            value={resourceType || "all"}
            onValueChange={(v) => { setResourceType(v === "all" ? "" : v); setOffset(0); }}
            options={[
              { value: "all", label: "All resources" },
              { value: "proxy", label: "Proxy" },
              { value: "consumer", label: "Consumer" },
              { value: "plugin_config", label: "Plugin Config" },
              { value: "upstream", label: "Upstream" },
              { value: "api_spec", label: "API Spec" },
              { value: "gateway_trust_bundle", label: "Trust Bundle" },
            ]}
          />
        </div>
      </div>

      <ReadState queries={[query]} label="Audit log" optionalFeature>
        <Card padding="none" className="overflow-hidden">
          {events.length === 0 && offset > 0 && (
            <EmptyState
              title="No results on this page"
              description="The log has fewer events than this offset."
              action={
                <Button variant="secondary" size="sm" onClick={() => setOffset(0)}>
                  Go to first page
                </Button>
              }
            />
          )}
          {events.length === 0 && offset === 0 && (
            <EmptyState
              title="No audit events"
              description={auditEmptyDescription(healthQuery)}
            />
          )}
          {events.map((event) => (
            <button
              key={event.id}
              type="button"
              onClick={() => setExpanded(expanded === event.id ? null : event.id)}
              className="w-full text-left px-4 py-3 border-b border-border/50 last:border-b-0 hover:bg-bg-card-hover transition-colors"
            >
              <div className="flex items-center gap-3 flex-wrap">
                {actionBadge(event.action)}
                <span className="text-sm text-text-primary font-medium">
                  {event.resource_type}
                </span>
                <span className="text-xs text-text-muted font-mono">{event.resource_id}</span>
                {outcomeBadge(event.outcome)}
                <span className="text-xs text-text-muted ml-auto">
                  {event.actor} · {formatDateTime(event.ts)}
                </span>
              </div>
              {expanded === event.id && (
                <div className="mt-3 space-y-2">
                  <div className="flex gap-4 text-xs text-text-muted flex-wrap">
                    <span>namespace: {event.namespace}</span>
                    {event.source_address && <span>from: {event.source_address}</span>}
                    {event.request_id && <span>request: {event.request_id}</span>}
                  </div>
                  <pre className="text-xs font-mono text-text-secondary bg-code-bg rounded-lg p-3 overflow-x-auto max-h-72">
                    {JSON.stringify(event.diff, null, 2)}
                  </pre>
                </div>
              )}
            </button>
          ))}
        </Card>

        {/* Pagination */}
        {data && data.total > PAGE_SIZE && (
          <div className="flex items-center justify-between">
            <span className="text-sm text-text-muted">
              {offset + 1}–{Math.min(offset + PAGE_SIZE, data.total)} of {data.total}
            </span>
            <div className="flex gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={data.next_offset == null}
                onClick={() => setOffset(data.next_offset ?? offset)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </ReadState>
    </div>
  );
}
