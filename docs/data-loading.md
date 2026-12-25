# Data loading and collection budgets

Ordinary navigation must not download a whole namespace. This page covers what
the paired gateway offers, what Foundry requests, the measured request budgets,
and which gateway features Foundry has yet to adopt.

## What the gateway offers and what Foundry requests

The paired Ferrum Edge v1.4.0 accepts these query parameters on
`GET /proxies`, `GET /upstreams`, `GET /consumers`, and `GET /plugins/config`:

| Parameter | What the gateway does | Foundry |
| --- | --- | --- |
| `offset`, `limit` | Returns one page. `limit` defaults to 100 and is capped at 1,000 | Used for every list |
| `q` | Searches a fixed set of fields per collection | Not requested |
| `ids` | Resolves up to 100 ids in one request | Not requested |
| `if_revision` | Answers `409` when the collection no longer has the `pagination.revision` of an earlier page | Not requested |
| `proxy_id` (plugin configurations only) | Exact match, paginated over the matches; `pagination.total` counts only them | Used for one proxy's own configurations |
| `applies_to_proxy` (plugin configurations only) | Lists the configurations in effect on one proxy | Not requested |

Two other lists differ. `GET /namespaces` accepts only `offset` and `limit`.
`GET /api-specs` caps a page at 200 and has its own filters, of which Foundry
uses `proxy_id`.

Not requesting `q`, `ids`, `if_revision`, and `applies_to_proxy` is Foundry's
choice for now, not a gap in the gateway; see
[the adoption plan](#post-100-adoption-of-edge-v101-list-capabilities). Until
then, when a view needs an answer over a whole collection ("which proxies match
this text", "how many plugins run on this proxy"), Foundry either traverses the
collection or says the answer is unavailable. It never presents a partial
traversal as a complete answer.

## Rules

1. **A list page fetches one page.** Rendering twenty rows never requires a
   collection scan.
2. **References are resolved for the rows on screen**, bounded by the page
   size, never by fetching the referenced collection.
3. **An expensive secondary view loads when it is opened**, not when its
   parent page opens.
4. **A conclusion that is wrong if partial is complete or unknown.**
   Effective-policy and membership answers traverse fully and never report a
   partial graph. A *summary* may stop at a budget, and then reports
   "unavailable at this size" rather than a smaller number.
5. **A traversal can be cancelled.** A namespace switch, a new search term, or
   leaving the page abandons the remaining pages.
6. **Pages are walked one after another**, each offset taken from how many
   records the previous page actually returned. Computing offsets in advance
   to fetch in parallel assumes every page but the last is exactly `limit`
   long; a short page would then silently drop or duplicate records. The
   fail-closed checks (a page that does not advance, a total that shifts, an
   over-long response) stay for the same reason.
7. **Complete means consistent, not snapshotted.** A complete traversal is
   one whose pages chained from offset 0, kept the first page's total,
   returned exactly that many records, and, for the proxy, upstream,
   consumer, and plugin-configuration traversals (complete or budgeted), the
   API-spec inventory, and the namespace registry (in the browser and in the
   BFF's namespace-scoped traversal), never repeated a record
   `id` or name. A repeated `id` is the visible trace of a delete plus an
   earlier-sorting insert that kept the total equal (the later page shifts
   back one row and repeats the boundary record while another is skipped), so
   it fails the read instead of being deduplicated. Offset reads cannot prove
   more than that: the mirror interleaving (a delete before the cursor plus a
   later-sorting insert) skips a record without repeating one. On proxies,
   upstreams, consumers, and plugin configurations the gateway's
   `if_revision` detects it, but Foundry does not send that parameter yet
   (see [below](#post-100-adoption-of-edge-v101-list-capabilities)). The
   namespace registry and API-spec lists have no revision.

## Budgets

`SUMMARY_SCAN_BUDGET` (2,000 records, `src/api/pagination.ts`) is the largest
collection a *summary* column reads. The first page reports the collection's
total:

- **Above 2,000**, no other page is fetched, the rows of the first page are
  not used, and the column shows `n/a`.
- **At 2,000 or fewer**, pages are fetched until every record has arrived, and
  the column shows the count.

It is not a cap on reads that must be complete.

`ALL_PAGE_SIZE` (250) is the page size for most traversals and for the single
catalog page a picker or reference resolver starts from. The namespace list
uses `NAMESPACE_PAGE_SIZE` (1,000) instead; see
[Namespace selector](#namespace-selector).

## Measured

`src/api/dataLoadingBudget.test.ts` drives the real `src/api/*` modules
against a synthetic gateway that serves only `offset`/`limit`, at 500 records
per collection (the supported envelope) and at 50,000 (the stress target), and
fails if a budget is exceeded.

At **50,000 records per collection**:

| Navigation | Requests | Response bytes |
| --- | ---: | ---: |
| Proxy list, first page (rows reference upstreams in the catalog page) | 2 | 68.7 KB |
| Proxy list, deep page (every visible row references an upstream outside it) | 22 | 73.6 KB |
| Open one proxy editor | 1 | 612 B |
| Bounded plugin summary for the list column | 1 | 59.8 KB |
| *For comparison:* loading the whole upstream collection | **200** | **11.5 MB** |

At **500 records per collection**: proxy list 2 requests, proxy editor 1,
plugin summary 2.

These are request counts and response sizes from the Node/jsdom test
environment. They are not browser latency, which depends on hardware, network,
and rendering; no latency figure is claimed.

Against the real pinned gateway, the Pinned Gateway Contract job seeds 1,000
proxies and 1,000 upstreams and reads them back through the BFF on every run;
the measured requests, bytes and in-process BFF request times are in
[Tested scale](compatibility.md#tested-scale).

## Where each rule applies

### Proxy list page

- One `GET /proxies?offset&limit` for the visible page. A search term still
  traverses; see
  [the adoption plan](#post-100-adoption-of-edge-v101-list-capabilities).
- Upstream names come from `useUpstreamReferences`. If the namespace's
  upstreams fit in one `GET /upstreams?limit=250`, that single request answers
  every row. Otherwise it reads one `GET /upstreams/{id}` per visible
  reference. A failed reference read shows the configured id with the name
  marked unavailable, and does not open the global error dialog.
- The effective plugin count uses `listBoundedConfigs`. When the first page
  reports more than 2,000 plugin configurations, that is the only request, and
  the column shows `n/a` with the reason in its tooltip, never a number from a
  partial traversal.

### Proxy detail page

Opening the editor makes exactly **one** request: the proxy. The plugin
collection, the consumer collection, and the linked upstream are fetched when
their tab is first opened and stay loaded afterwards. The Plugins tab label
reads `unknown` until its data has loaded, rather than showing zero.

The policy traversals stay **complete**. An effective-policy answer is an
authorization conclusion, and a partial plugin graph would under-report what
runs on a proxy.

The complete graph is merged the way the gateway merges scopes (Ferrum Edge
v0.9.7 `src/plugin_cache.rs`, `remove_shadowed_global_plugin`):

- An enabled proxy-scoped configuration listed in the proxy's `plugins`, or an
  attached proxy-group configuration with no `proxy_id`, replaces every global
  configuration with the same plugin name, before the protocol filter runs.
- Edge admits a group configuration only when it has scope `proxy_group` and no
  `proxy_id` (`validate_plugin_security_composition_candidate`). Foundry treats
  an omitted or `null` `proxy_id` as absent and excludes any other value,
  including an empty string. Such an excluded group configuration neither runs
  nor hides a global one.
- The request and response size limiters, and the no-static-rules transformer
  that the Istio VirtualService translator emits for a proxy, are additive and
  leave the global instance in place.
- A disabled or unattached scoped configuration shadows nothing.

Plugin counts, the proxy's consumer analysis, and a consumer's Matched Proxies
all use this one merge.

The Plugins tab also lists proxy-scoped configurations that name this proxy
but do not run on it (disabled, or not in the proxy's `plugins`). That list
comes from `GET /plugins/config?proxy_id=<id>` (`plugins.listConfigsForProxy`),
usually one request whatever the namespace size. It cannot replace the
traversal above, because global and proxy-group configurations also run on the
proxy and have no `proxy_id`. If the response includes a configuration for
another proxy, the gateway ignored the filter, and the read fails rather than
showing or traversing the namespace.

The MCP Tools tab (HTTP proxies only; `mcp_gateway` never runs on a stream
listener) reads `GET /proxies/{id}/mcp/tools` when it is first opened. That is
the node's cached catalog, paged at the 1,000-item maximum and bounded by each
instance's `validation.max_catalog_items_per_list`; it never contacts an
upstream. The read is complete or unknown: a catalog whose total or any
instance's `catalog_version` changes between pages fails the read instead of
mixing two catalogs. Each instance's plugin configuration is read by id, and
the AI governance summary uses the same complete plugin traversal as the
Plugins tab.

### Consumer and plugin detail pages

A consumer editor makes one request for the consumer. The proxy and plugin
collections behind "Matched Proxies" load when that tab is first opened; its
label reads `unknown` until then. A consumer's access depends on no other
consumer, so the consumer collection is never traversed for it. Each proxy is
analyzed for this consumer alone, using an attachment index built once per
plugin collection (`src/lib/effectivePolicy.ts`), so the tab stays linear in
the number of proxies.

A plugin editor traverses the proxy collection only for a `proxy_group` plugin,
whose membership needs it.

### Proxy picker

`useProxyCatalog` loads one catalog page. If the namespace fits, the picker is
complete after one request, which is the common case. If not, it says so
("Searching the first 250 of N proxies") and offers "Search all N proxies",
which starts a full, cancellable traversal. A full list cached by an earlier
search answers only while it is not invalidated by a proxy write, is at least
as recent as the first page (or is kept current by an open view that reads
it), and agrees with that page once loaded (its length is the page's total and
every row on the page is in it with the same name, listen path/port and
backend scheme/host/port — the fields the picker searches and shows).
Otherwise the page answers, with its own total and errors, so a stale list
cannot hide a new proxy or "Search all". An expanded picker refetches a list
that fails these checks even inside its stale time, but only once per attempt:
if the two reads still disagree (the collection kept changing between them),
automatic fetching stops, the picker stays on the first page and says the full
list could not be confirmed, and Retry reads both sides again.
Selected proxies outside the loaded
page are resolved one id at a time, so they are labelled correctly, and a
selection whose proxy no longer exists is labelled as such and can still be
removed.

### API Specs page

The page fetches one page of specs; a search term traverses the list. A
proxy's **Bound API specs** link carries both the spec id and the proxy id
(`?spec=…&proxy=…`), so the page answers it with one
`GET /api-specs?proxy_id=<id>` and shows the spec if its id matches. If that
proxy now has no spec, or a different one, the page says so and searches the
whole list for the spec id, which finds a spec that moved to another proxy. It
decides this only from a finished lookup, and reads the list after it instead of
reusing an older one. It also searches the list when the gateway returns several
specs for the proxy. A failed lookup is shown as failed. Editing the search box
starts an ordinary search.

### Namespace selector

`GET /namespaces` is read to completion in pages of 1,000 names, the most the
gateway and the BFF return at once. For a namespace-scoped session the BFF
scans the registry from the start for each page it is asked for, because it
filters names to the session's grants before it paginates. Up to 1,000 granted
names therefore cost one scan. Nothing is cached in the BFF after a scan
finishes.

### TLS managed stores and ACME

Managed TLS records and the ACME certificates, orders, and accounts panels each
request one server page and use the gateway's total for their page controls.
They never traverse the rest of a fleet-global collection. The ACME orders page
polls every 15 seconds only while an order on that page can still change.

## Cancellation

Traversals (`listAll`, `listBoundedConfigs`, the namespace list) take an
`AbortSignal`, and the Query hooks pass the one TanStack Query provides. A namespace switch abandons
the traversal running for the previous namespace: its remaining pages are never
requested and nothing partial is cached.

Membership plans (`src/lib/pluginMembership.ts`) deliberately pass **no**
signal. A plan's listing, preflight, apply, and rollback must finish in the
namespace they started in, so a switch cannot abandon a rollback halfway.

## Post-1.0.0 adoption of Edge v1.0.1 list capabilities

Ferrum Edge v1.0.1 ships `q=`, `ids=`, and `pagination.revision` / `if_revision`
on proxies, consumers, upstreams, and plugin configs, plus `applies_to_proxy=`
on `GET /plugins/config`; every later release through v1.4.0 retains them unchanged. Foundry
v1.0.0 through v1.4.0 keep their verified `offset`/`limit` traversal and
deliberately defer adopting those parameters to 1.x minor releases (see
`docs/compatibility.md`):

- **Server-side search (`q=`).** Search terms on list pages currently traverse
  the collection (cancellably, abandoned when the term changes); 1.x adoption
  will delegate proxy, consumer, upstream, and plugin-config search to `q=`
  while preserving API specs' client-side search until Edge ships parity
  filtering.
- **Bounded effective-policy queries (`applies_to_proxy=`).** `?proxy_id=`
  answers only proxy-scoped configurations targeting proxy X; 1.x adoption will
  switch detail effective-policy reads to `applies_to_proxy=`.
- **Snapshot-consistent traversal (`pagination.revision` / `if_revision`).**
  Complete traversals currently rely on bounded offset paging; 1.x adoption
  will pass `if_revision` across pages to detect equal-cardinality changes.
- **Bulk reference resolution (`ids=`).** On-screen proxy and upstream
  references currently issue one read per ID; 1.x adoption will batch them with
  `ids=`.

## Coverage

| Concern | Test |
| --- | --- |
| Budget, incompleteness, cancellation, fail-closed checks | `src/api/pagination.test.ts` |
| Request counts at 500 and 50,000 records | `src/api/dataLoadingBudget.test.ts` |
| Namespace list request counts, consistency checks, cancellation | `src/api/namespaces.test.ts`, `src/hooks/useNamespaces.test.ts`, `server/proxy-registry.test.ts` |
| A proxy's spec link is one filtered read; an unmatched link searches the list | `src/routes/proxies/ProxyApiSpecs.test.tsx` |
| List and detail pages issue bounded requests; over-budget counts report unavailable | `src/routes/proxies/boundedLoading.test.tsx` |
| One proxy's configurations come from the filtered set; an unfiltered answer is refused | `src/api/plugins.proxyFilter.test.ts`, `src/routes/proxies/boundedLoading.test.tsx` |
| TLS and ACME collections request one server page and advance by server offset | `src/routes/tls/TlsWorkflows.test.tsx`, `src/hooks/useTls.test.tsx` |
| Traversals are abandoned on a namespace switch and never retargeted | `src/hooks/namespaceBinding.test.tsx` |
| Membership completeness and picker selections survive | `src/routes/plugins/PluginDetailPage.test.tsx`, `src/routes/readTruthfulness.test.tsx` |
