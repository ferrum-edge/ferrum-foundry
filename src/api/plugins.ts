/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – Plugin API functions                             */
/* ------------------------------------------------------------------ */

import { proxyApi, REDACT_ERRORS, scoped, type NamespaceScope } from "./client";
import type {
  PaginatedResponse,
  PaginationParams,
  PluginConfig,
  PluginConfigCreate,
} from "./types";
import {
  conditionalDelete,
  conditionalPut,
  readTagged,
  type WriteGuard,
} from "./conditionalWrite";
import {
  baselineSnapshot,
  DELETE_BASELINE_OMIT,
  PLUGIN_BASELINE_OMIT,
  type BaselineSnapshot,
} from "@/lib/resourceBaseline";
import {
  collectAllPages,
  collectBoundedPages,
  SUMMARY_SCAN_BUDGET,
  type BoundedCollection,
} from "./pagination";
import { secretValues, withRedactedFailure } from "./secretRedaction";
import { pathSegment } from "./pathSegment";

function withPluginConfigId(
  data: PluginConfigCreate,
  id?: string,
): PluginConfigCreate {
  const resolvedId = id ?? data.id;
  return resolvedId ? { ...data, id: resolvedId } : data;
}

/** List available plugin names (built-in registry). */
export async function listAvailable(scope: NamespaceScope): Promise<string[]> {
  return proxyApi.get("plugins", scoped(scope)).json<string[]>();
}

// ── Plugin config CRUD ───────────────────────────────────────────

export interface PluginConfigListParams extends PaginationParams {
  /**
   * `proxy_id` exact match (ferrum-edge#5726). The gateway paginates the
   * filtered set; use `listConfigsForProxy`, which checks that the filter was
   * applied.
   */
  proxyId?: string;
}

export async function listConfigs(
  scope: NamespaceScope,
  params: PluginConfigListParams = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<PluginConfig>> {
  const searchParams: Record<string, string> = {};
  if (params.offset !== undefined) searchParams.offset = String(params.offset);
  if (params.limit !== undefined) searchParams.limit = String(params.limit);
  if (params.proxyId !== undefined) searchParams.proxy_id = params.proxyId;

  return proxyApi
    .get("plugins/config", scoped(scope, { searchParams, signal }))
    .json<PaginatedResponse<PluginConfig>>();
}

/**
 * Every page is fetched under `scope`, however long the collection takes.
 *
 * Reserved for the effective-policy analysis, whose answer is an authorization
 * conclusion: a partial plugin graph would under-report what runs on a proxy,
 * so it is complete or it is unknown. A summary column uses
 * `listBoundedConfigs` instead.
 */
export async function listAllConfigs(
  scope: NamespaceScope,
  signal?: AbortSignal,
): Promise<PluginConfig[]> {
  return collectAllPages(
    (offset, limit, pageSignal) => listConfigs(scope, { offset, limit }, pageSignal),
    undefined,
    signal,
    (config) => config.id,
  );
}

/**
 * Traverse plugin configurations up to a budget for a summary view.
 *
 * `complete: false` means the caller must present the summary as unavailable
 * at this collection size, not as a smaller number. A namespace whose first
 * page already reports more than `budget` configurations is answered from that
 * page alone, with no items.
 */
export async function listBoundedConfigs(
  scope: NamespaceScope,
  signal?: AbortSignal,
  budget = SUMMARY_SCAN_BUDGET,
): Promise<BoundedCollection<PluginConfig>> {
  return collectBoundedPages(
    (offset, limit, pageSignal) => listConfigs(scope, { offset, limit }, pageSignal),
    // A complete summary is only as good as the traversal: reject a repeated
    // boundary row instead of counting it (#577).
    { budget, skipOverBudget: true, signal, identity: (config) => config.id },
  );
}

/** A `?proxy_id=` listing that returned a configuration for another proxy. */
export class ProxyFilterNotAppliedError extends Error {
  constructor(readonly proxyId: string) {
    super(
      `The gateway did not filter plugin configurations by proxy_id "${proxyId}"; ` +
        "check that the gateway supports the proxy_id query filter",
    );
    this.name = "ProxyFilterNotAppliedError";
  }
}

/**
 * Every proxy-scoped configuration whose `proxy_id` is `proxyId`, including
 * disabled ones and ones the proxy does not list in `plugins`.
 *
 * `GET /plugins/config?proxy_id=` paginates the filtered set, so this walks
 * that proxy's configurations, never the namespace. It is not an
 * effective-policy answer: global and proxy-group configurations also run on
 * a proxy and carry no `proxy_id`. A gateway that ignored the filter would
 * answer with the whole namespace, so the first record for another proxy
 * fails the read instead of being shown or traversed past.
 */
export async function listConfigsForProxy(
  scope: NamespaceScope,
  proxyId: string,
  signal?: AbortSignal,
): Promise<PluginConfig[]> {
  return collectAllPages(
    async (offset, limit, pageSignal) => {
      const page = await listConfigs(scope, { offset, limit, proxyId }, pageSignal);
      if (page.data.some((config) => config.proxy_id !== proxyId)) {
        throw new ProxyFilterNotAppliedError(proxyId);
      }
      return page;
    },
    undefined,
    signal,
    (config) => config.id,
  );
}

export async function getConfig(
  scope: NamespaceScope,
  id: string,
  silentErrors = false,
  signal?: AbortSignal,
): Promise<PluginConfig> {
  return (
    await readTagged<PluginConfig>(scope, `plugins/config/${pathSegment(id)}`, {
      silentErrors,
      signal,
    })
  ).value;
}

/** Reduce a plugin configuration, or a payload, to the content a save replaces. */
export function toBaseline(plugin: PluginConfig | PluginConfigCreate): BaselineSnapshot {
  return baselineSnapshot(plugin, PLUGIN_BASELINE_OMIT);
}

/** The guard a plugin editor builds from the configuration it was seeded with. */
export function pluginWriteGuard(
  seed: PluginConfig,
): WriteGuard<PluginConfig | PluginConfigCreate> {
  return { baseline: toBaseline(seed), select: toBaseline };
}

/**
 * The guard a plugin detail page's delete builds from the configuration it
 * displays. Unlike a save, it compares `labels` (see `DELETE_BASELINE_OMIT`).
 */
export function pluginDeleteGuard(
  seed: PluginConfig,
): WriteGuard<PluginConfig | PluginConfigCreate> {
  const select = (value: PluginConfig | PluginConfigCreate) =>
    baselineSnapshot(value, DELETE_BASELINE_OMIT);
  return { baseline: select(seed), select };
}

export function toUpdatePayload(plugin: PluginConfig): PluginConfigCreate {
  const { created_at, updated_at, namespace, api_spec_id, ...rest } = plugin;
  void created_at;
  void updated_at;
  void namespace;
  void api_spec_id;
  return rest;
}

/**
 * A plugin `config` can carry credentials anywhere — client secrets, API keys,
 * authentication headers, a password in a URL — and a non-admin read does not
 * return them. A failed write is therefore reported with every such submitted
 * value removed and without the request (#478), to the caller and to the
 * global error popup, which `REDACT_ERRORS` holds until the body is redacted.
 */
export async function createConfig(
  scope: NamespaceScope,
  data: PluginConfigCreate,
): Promise<PluginConfig> {
  const body = withPluginConfigId(data);
  return withRedactedFailure(secretValues(body), () =>
    proxyApi
      .post("plugins/config", scoped(scope, { json: body, context: { [REDACT_ERRORS]: true } }))
      .json<PluginConfig>(),
  );
}

/**
 * Full-replacement `PUT`, conditional on `ifMatch` when there is one. A
 * failure is redacted as for `createConfig`; a `412` stays recognisable to
 * `isPreconditionFailed`.
 *
 * Plugin configurations are written by the membership plan
 * (`src/lib/pluginMembership.ts`), which compares its own fresh reads and
 * passes `validatorOf(thatRead)`; the editor's baseline is checked inside the
 * plan, not here.
 */
export async function updateConfig(
  scope: NamespaceScope,
  id: string,
  data: PluginConfigCreate,
  ifMatch: string | null,
  expectedProxyIds: readonly string[],
): Promise<PluginConfig> {
  const body = withPluginConfigId(data, id);
  return withRedactedFailure(secretValues(body), () =>
    conditionalPut<PluginConfig>(scope, `plugins/config/${pathSegment(id)}`, body, ifMatch, {
      redactErrors: true,
      searchParams: { expected_proxy_ids: expectedProxyIds.join(",") },
      // The association precondition's 412 is the caller's to resolve,
      // exactly like an If-Match refusal.
      handled: [412],
    }),
  );
}

/**
 * `DELETE`, conditional on `ifMatch` when there is one; see `updateConfig`.
 * `expectedProxyIds` is Edge's association precondition (forge-ops #569):
 * every proxy the caller expects to reference this configuration and
 * accepts the delete detaching. A referencing proxy outside the set
 * refuses the write with `412` instead of being silently detached.
 */
export async function removeConfig(
  scope: NamespaceScope,
  id: string,
  ifMatch: string | null,
  expectedProxyIds: readonly string[],
  options: { readonly handled?: readonly number[] } = {},
): Promise<void> {
  await conditionalDelete(scope, `plugins/config/${pathSegment(id)}`, ifMatch, {
    ...options,
    handled: [412, ...(options.handled ?? [])],
    searchParams: { expected_proxy_ids: expectedProxyIds.join(",") },
  });
}
