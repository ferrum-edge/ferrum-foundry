/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – Parsed Prometheus metrics panel                   */
/* ------------------------------------------------------------------ */

import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { GRID_HEADER_CLASS, GRID_ROW_CLASS, ResourceGrid } from "@/components/ui/ResourceGrid";
import { EMPTY_VALUE } from "@/lib/format";

const RATE_LIMIT_EXCEEDED_TOTAL_PATTERN =
  /^ferrum_rate_limit_exceeded_total(?:\{[^}]*\})?\s+(\d+)/m;

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

/**
 * A histogram percentile. Past the largest finite bucket a histogram only
 * knows a lower bound, so `atLeast` marks a value that is really "more than".
 */
interface Percentile {
  ms: number;
  atLeast: boolean;
}

interface ProxyRequests {
  total: number;
  byStatus: Map<string, number>;
  /** The largest single series, and where it is in the text: the order of proxies with equal totals. */
  largest: number;
  largestAt: number;
}

interface ProxyLatency {
  avgMs: number | null;
  p50: Percentile | null;
  p99: Percentile | null;
}

/* ------------------------------------------------------------------ */
/*  Parser                                                             */
/* ------------------------------------------------------------------ */

const REQUESTS_PATTERN =
  /^ferrum_requests_total\{proxy_id="([^"]*)",method="[^"]*",status_code="(\d+)"[^}]*\}\s+(\d+)/gm;

function parseRequests(text: string): Map<string, ProxyRequests> {
  const byProxy = new Map<string, ProxyRequests>();
  for (const match of text.matchAll(REQUESTS_PATTERN)) {
    const [, proxyId, statusCode] = match;
    const count = Number(match[3]);
    let requests = byProxy.get(proxyId);
    if (!requests) {
      requests = { total: 0, byStatus: new Map(), largest: -1, largestAt: 0 };
      byProxy.set(proxyId, requests);
    }
    requests.total += count;
    requests.byStatus.set(statusCode, (requests.byStatus.get(statusCode) ?? 0) + count);
    if (count > requests.largest) {
      requests.largest = count;
      requests.largestAt = match.index;
    }
  }
  return byProxy;
}

// Only request latency is shown. The backend and overhead histograms stay in
// the raw text and are not parsed.
const LATENCY_SUM_PATTERN =
  /^ferrum_request_duration_ms_sum\{proxy_id="([^"]*)"[^}]*\}\s+([\d.]+)/gm;
const LATENCY_COUNT_PATTERN =
  /^ferrum_request_duration_ms_count\{proxy_id="([^"]*)"[^}]*\}\s+(\d+)/gm;
const LATENCY_BUCKET_PATTERN =
  /^ferrum_request_duration_ms_bucket\{proxy_id="([^"]*)"[^}]*,le="([^"]*)"[^}]*\}\s+(\d+)/gm;

function parseRequestLatency(text: string): Map<string, ProxyLatency> {
  const sums = new Map<string, number>();
  const counts = new Map<string, number>();
  const buckets = new Map<string, { le: number; count: number }[]>();

  for (const m of text.matchAll(LATENCY_SUM_PATTERN)) sums.set(m[1], Number(m[2]));
  for (const m of text.matchAll(LATENCY_COUNT_PATTERN)) counts.set(m[1], Number(m[2]));
  for (const m of text.matchAll(LATENCY_BUCKET_PATTERN)) {
    if (m[2] === "+Inf") continue;
    const bucket = { le: Number(m[2]), count: Number(m[3]) };
    const known = buckets.get(m[1]);
    if (known) known.push(bucket);
    else buckets.set(m[1], [bucket]);
  }

  const latency = new Map<string, ProxyLatency>();
  for (const [proxyId, sum] of sums) {
    const count = counts.get(proxyId) ?? 0;
    const b = buckets.get(proxyId) ?? [];
    b.sort((a, c) => a.le - c.le);
    latency.set(proxyId, {
      avgMs: count > 0 ? sum / count : null,
      p50: percentileFromBuckets(b, count, 0.5),
      p99: percentileFromBuckets(b, count, 0.99),
    });
  }
  return latency;
}

function percentileFromBuckets(
  buckets: { le: number; count: number }[],
  total: number,
  pct: number,
): Percentile | null {
  if (total === 0 || buckets.length === 0) return null;
  const target = total * pct;
  for (const b of buckets) {
    if (b.count >= target) return { ms: b.le, atLeast: false };
  }
  // The percentile falls in the +Inf bucket: the top bound is only a floor.
  return { ms: buckets[buckets.length - 1]!.le, atLeast: true };
}

function parseRateLimitTotal(text: string): number | null {
  const m = RATE_LIMIT_EXCEEDED_TOTAL_PATTERN.exec(text);
  return m ? Number(m[1]) : null;
}

/* ------------------------------------------------------------------ */
/*  Sub-components                                                     */
/* ------------------------------------------------------------------ */

function statusCodeVariant(
  code: string,
): "green" | "yellow" | "red" | "blue" {
  if (code.startsWith("2")) return "green";
  if (code.startsWith("3")) return "blue";
  if (code.startsWith("4")) return "yellow";
  if (code.startsWith("5")) return "red";
  return "blue";
}

function fmtMs(v: number | null): string {
  if (v === null) return EMPTY_VALUE;
  return v >= 1000 ? `${(v / 1000).toFixed(2)}s` : `${v.toFixed(1)}ms`;
}

function fmtPercentile(v: Percentile | null): string {
  if (v === null) return EMPTY_VALUE;
  return v.atLeast ? `> ${fmtMs(v.ms)}` : fmtMs(v.ms);
}

/* ------------------------------------------------------------------ */
/*  Aggregation helpers                                                */
/* ------------------------------------------------------------------ */

interface ProxySummary {
  proxyId: string;
  totalRequests: number;
  byStatus: { code: string; count: number }[];
  avgLatencyMs: number | null;
  p50Ms: Percentile | null;
  p99Ms: Percentile | null;
}

function summarizeProxies(text: string): ProxySummary[] {
  const requests = parseRequests(text);
  if (requests.size === 0) return [];
  const latency = parseRequestLatency(text);

  return Array.from(requests.entries())
    .sort(
      ([, a], [, b]) =>
        b.total - a.total || b.largest - a.largest || a.largestAt - b.largestAt,
    )
    .map(([proxyId, { total, byStatus }]) => {
      const lat = latency.get(proxyId);
      return {
        proxyId,
        totalRequests: total,
        byStatus: Array.from(byStatus.entries())
          .map(([code, count]) => ({ code, count }))
          .sort((a, b) => a.code.localeCompare(b.code)),
        avgLatencyMs: lat?.avgMs ?? null,
        p50Ms: lat?.p50 ?? null,
        p99Ms: lat?.p99 ?? null,
      };
    });
}

/* ================================================================== */
/*  PrometheusStatsPanel                                               */
/* ================================================================== */

export function PrometheusStatsPanel({ text }: { text: string }) {
  const [showRaw, setShowRaw] = useState(false);

  const rateLimitTotal = useMemo(() => parseRateLimitTotal(text), [text]);
  const summaries = useMemo(() => summarizeProxies(text), [text]);

  if (summaries.length === 0 && !text.trim()) {
    return (
      <p className="text-text-muted text-sm py-4">
        No Prometheus metrics available. Enable the{" "}
        <code className="text-xs bg-code-bg px-1 py-0.5 rounded">
          prometheus_metrics
        </code>{" "}
        plugin to collect per-route data.
      </p>
    );
  }

  return (
    // `min-w-0 max-w-full`: a flex/grid item defaults to `min-width:auto`, so
    // wherever this panel is dropped into one the raw metrics text below could
    // push the panel — and the page — wider than the viewport instead of
    // scrolling inside its own card.
    <div className="space-y-6 min-w-0 max-w-full">
      {/* Per-route summary table */}
      {summaries.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-semibold text-text-primary">
              Requests by Route
            </h4>
            {rateLimitTotal !== null && rateLimitTotal > 0 && (
              <Badge variant="yellow">
                {rateLimitTotal.toLocaleString()} rate-limited
              </Badge>
            )}
          </div>
          <ResourceGrid label="Requests by route" minWidth="40rem">
            {/* Header */}
            <div className={`grid grid-cols-[minmax(0,2fr)_6rem_minmax(0,2fr)_5rem_5rem_5rem] gap-4 ${GRID_HEADER_CLASS}`}>
              <span>Proxy</span>
              <span className="text-right">Requests</span>
              <span>Status Codes</span>
              <span className="text-right">Avg</span>
              <span className="text-right">p50</span>
              <span className="text-right">p99</span>
            </div>
            {/* Rows */}
            <div className="divide-y divide-border/50">
              {summaries.map((s) => (
                <div
                  key={s.proxyId}
                  className={`grid grid-cols-[minmax(0,2fr)_6rem_minmax(0,2fr)_5rem_5rem_5rem] gap-4 ${GRID_ROW_CLASS} text-sm`}
                >
                  <span
                    className="text-text-primary font-mono truncate"
                    title={s.proxyId}
                  >
                    {s.proxyId}
                  </span>
                  <span className="text-text-secondary text-right tabular-nums font-medium">
                    {s.totalRequests.toLocaleString()}
                  </span>
                  <div className="flex flex-wrap items-center gap-1 min-w-0">
                    {s.byStatus.map((st) => (
                      <Badge key={st.code} variant={statusCodeVariant(st.code)}>
                        {st.code}: {st.count.toLocaleString()}
                      </Badge>
                    ))}
                  </div>
                  <span className="text-text-muted text-right tabular-nums">
                    {fmtMs(s.avgLatencyMs)}
                  </span>
                  <span className="text-text-muted text-right tabular-nums">
                    {fmtPercentile(s.p50Ms)}
                  </span>
                  <span className="text-text-muted text-right tabular-nums">
                    {fmtPercentile(s.p99Ms)}
                  </span>
                </div>
              ))}
            </div>
          </ResourceGrid>
        </div>
      )}

      {/* Raw text toggle */}
      <div className="min-w-0 max-w-full">
        <button
          type="button"
          className="text-xs text-text-muted hover:text-text-secondary transition-colors cursor-pointer flex items-center gap-1"
          onClick={() => setShowRaw(!showRaw)}
        >
          <svg
            className={`w-3 h-3 transition-transform ${showRaw ? "rotate-90" : ""}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9 5l7 7-7 7"
            />
          </svg>
          {showRaw ? "Hide" : "Show"} raw Prometheus text
        </button>
        {showRaw && (
          // The `<pre>` deliberately keeps `whitespace-pre` — metric lines must
          // not wrap mid-label — so this wrapper is what has to absorb the
          // overflow: `min-w-0 max-w-full` stops the long lines widening any
          // ancestor and `overflow-auto` turns them into a scrollbar inside
          // the card.
          <div className="mt-2 bg-bg-card border border-border rounded-xl overflow-auto max-h-[400px] min-w-0 max-w-full">
            <pre className="p-4 text-xs text-text-secondary font-mono whitespace-pre">
              <code>{text}</code>
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
