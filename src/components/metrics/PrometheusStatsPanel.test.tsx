import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrometheusStatsPanel } from "./PrometheusStatsPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function exposition(topBucketCount: number): string {
  return [
    'ferrum_requests_total{proxy_id="orders",method="GET",status_code="200"} 100',
    'ferrum_request_duration_ms_bucket{proxy_id="orders",le="100"} 50',
    `ferrum_request_duration_ms_bucket{proxy_id="orders",le="10000"} ${topBucketCount}`,
    'ferrum_request_duration_ms_bucket{proxy_id="orders",le="+Inf"} 100',
    'ferrum_request_duration_ms_sum{proxy_id="orders"} 900000',
    'ferrum_request_duration_ms_count{proxy_id="orders"} 100',
  ].join("\n");
}

describe("PrometheusStatsPanel latency percentiles", () => {
  it("reports a p99 above the largest bucket as a lower bound", async () => {
    await act(async () => root.render(<PrometheusStatsPanel text={exposition(95)} />));
    expect(host.textContent).toContain("> 10.00s");
  });

  it("reports a p99 inside the buckets as that bucket's bound", async () => {
    await act(async () => root.render(<PrometheusStatsPanel text={exposition(100)} />));
    expect(host.textContent).toContain("10.00s");
    expect(host.textContent).not.toContain(">");
  });
});

describe("PrometheusStatsPanel request summaries (#868)", () => {
  /** Each row's cells: proxy, total, status codes, average, p50, p99. */
  function rows(): string[][] {
    const grid = host.querySelector('[aria-label="Requests by route"]')!;
    return [...grid.querySelectorAll("[title]")].map((proxy) =>
      [...proxy.parentElement!.children].map((cell) =>
        cell.children.length > 0
          ? [...cell.children].map((badge) => badge.textContent).join(" ")
          : cell.textContent!,
      ),
    );
  }

  function histogram(family: string, proxyId: string, buckets: [string, number][], sum: number, count: number) {
    return [
      ...buckets.map(([le, value]) => `${family}_bucket{proxy_id="${proxyId}",le="${le}"} ${value}`),
      `${family}_sum{proxy_id="${proxyId}"} ${sum}`,
      `${family}_count{proxy_id="${proxyId}"} ${count}`,
    ];
  }

  // Families interleaved and buckets out of order, as a merged scrape may be.
  const scrape = [
    ...histogram("ferrum_backend_duration_ms", "orders", [["5", 100], ["+Inf", 100]], 7, 100),
    'ferrum_requests_total{proxy_id="small",method="GET",status_code="200"} 3',
    'ferrum_requests_total{proxy_id="split",method="GET",status_code="200"} 60',
    'ferrum_requests_total{proxy_id="orders",method="POST",status_code="503"} 10',
    ...histogram("ferrum_request_duration_ms", "orders", [["+Inf", 100], ["250", 100], ["50", 60]], 4000, 100),
    'ferrum_requests_total{proxy_id="split",method="POST",status_code="200"} 40',
    'ferrum_requests_total{proxy_id="orders",method="GET",status_code="200"} 70',
    ...histogram("ferrum_request_duration_ms", "split", [["+Inf", 100]], 500, 100),
    'ferrum_requests_total{proxy_id="orders",method="PUT",status_code="200"} 20',
    'ferrum_requests_total{proxy_id="twin",method="GET",status_code="404"} 60',
    'ferrum_requests_total{proxy_id="twin",method="GET",status_code="200"} 40',
    ...histogram("ferrum_edge_overhead_ms", "small", [["1", 3], ["+Inf", 3]], 1, 3),
    "ferrum_rate_limit_exceeded_total 12",
  ].join("\n");

  it("sums a mixed scrape, orders equal totals by their largest series then position", async () => {
    await act(async () => root.render(<PrometheusStatsPanel text={scrape} />));
    expect(rows()).toEqual([
      ["orders", "100", "200: 90 503: 10", "40.0ms", "50.0ms", "250.0ms"],
      // Only a +Inf bucket: an average, but no percentile.
      ["split", "100", "200: 100", "5.0ms", "\u2014", "\u2014"],
      ["twin", "100", "200: 40 404: 60", "\u2014", "\u2014", "\u2014"],
      // Overhead latency alone is not request latency.
      ["small", "3", "200: 3", "\u2014", "\u2014", "\u2014"],
    ]);
    expect(host.textContent).toContain("12 rate-limited");
  });

  it("scans the text for request latency only and shows it raw unchanged", async () => {
    const matchAll = vi.spyOn(String.prototype, "matchAll");
    await act(async () => root.render(<PrometheusStatsPanel text={scrape} />));
    const scanned = matchAll.mock.calls.map(([pattern]) => String(pattern))
      .filter((pattern) => pattern.includes("ferrum_"));
    matchAll.mockRestore();
    expect(scanned).toHaveLength(4);
    expect(scanned.join()).not.toMatch(/backend_duration|edge_overhead/);

    await act(async () => host.querySelector("button")!.click());
    expect(host.querySelector("pre")!.textContent).toBe(scrape);
  });

  it("shows no table for text without request totals", async () => {
    await act(async () => root.render(<PrometheusStatsPanel text={"ferrum_edge_overhead_ms_count{proxy_id=\"a\"} 1"} />));
    expect(host.querySelector('[aria-label="Requests by route"]')).toBeNull();
    expect(host.textContent).toContain("Show raw Prometheus text");
  });
});
