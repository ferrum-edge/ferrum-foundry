import type {
  BuiltInCredentialType,
  Consumer,
  PluginConfig,
  Proxy,
} from "@/api/types";
import { PLUGIN_METADATA } from "@/lib/pluginConfigDefaults";
import { compareUtf8, comparePluginChainOrder } from "@/lib/pluginChainOrder";
import { isStreamProxy, pluginAppliesToProxy } from "@/lib/pluginProtocols";

const LOCAL_AUTH_CREDENTIALS: Readonly<Record<string, BuiltInCredentialType>> = {
  key_auth: "keyauth",
  jwt_auth: "jwt",
  hmac_auth: "hmac_auth",
  mtls_auth: "mtls_auth",
};

// Ordinary Consumer responses cannot express this type, even when configured.
// Never use its omission (or backup secrets) as evidence of access or absence.
const UNOBSERVABLE_LOCAL_AUTH = new Set(["basic_auth"]);
const BASIC_AUTH_UNKNOWN_REASON =
  "Basic-auth credential presence is unknown: ordinary Consumer responses omit basicauth";

const EXTERNAL_AUTH_PLUGINS = new Set([
  "jwks_auth",
  "oauth2_introspection",
  "oidc_relying_party",
  "ldap_auth",
  "spiffe_identity",
  "soap_ws_security",
]);

function soapEstablishesIdentity(plugin: PluginConfig): boolean {
  if (plugin.plugin_name !== "soap_ws_security") return true;
  return ["username_token", "x509_signature", "saml"].some((key) => {
    const value = plugin.config?.[key];
    if (!value || typeof value !== "object") return false;
    return (value as Record<string, unknown>).enabled !== false;
  });
}

function isAuthPlugin(plugin: PluginConfig): boolean {
  if (UNOBSERVABLE_LOCAL_AUTH.has(plugin.plugin_name)) return true;
  if (plugin.plugin_name in LOCAL_AUTH_CREDENTIALS) return true;
  return EXTERNAL_AUTH_PLUGINS.has(plugin.plugin_name) && soapEstablishesIdentity(plugin);
}

/**
 * An effective plugin Foundry's catalog does not describe (a custom plugin
 * compiled into the gateway, or one newer than the paired release). Any such
 * plugin may establish a consumer or external identity, so it keeps an
 * identity-dependent conclusion from being definitive in either direction.
 */
function isUnmodelledPlugin(plugin: PluginConfig): boolean {
  return !Object.prototype.hasOwnProperty.call(PLUGIN_METADATA, plugin.plugin_name);
}

function isAccessControl(plugin: PluginConfig): boolean {
  return plugin.plugin_name === "access_control";
}

const UNIDENTIFIED_ACL_REASON =
  "rejects every request with 401: access_control requires an identified consumer or " +
  "authenticated identity, and no effective plugin establishes one";

/**
 * How the gateway treats a proxy on which no recognized plugin establishes an
 * identity.
 *
 * Ferrum Edge v0.9.21 `src/plugins/access_control.rs` (`authorize_identity`)
 * rejects a request with 401 "No consumer identified" when neither
 * `identified_consumer` nor `authenticated_identity` is set, before any allow
 * or deny list is consulted, and `allow_authenticated_identity` only admits an
 * identity some other plugin already established. On a proxied request those
 * fields are set only by authentication plugins (`src/plugins/utils/auth_flow.rs`,
 * plus `hmac_auth` and `mtls_auth`), so an untriggered ACL without one denies
 * every caller rather than leaving the route public. A triggered ACL denies only the
 * requests its trigger matches, and a plugin outside Foundry's catalog may
 * itself establish an identity; both leave the outcome request-dependent.
 */
function unidentifiedAccess(effectivePlugins: EffectivePlugin[]): {
  decision: "public" | "denied" | "conditional";
  reasons: string[];
} {
  const unmodelled = effectivePlugins.filter(isUnmodelledPlugin);
  const acls = effectivePlugins.filter(isAccessControl);

  if (unmodelled.length > 0) {
    return {
      decision: "conditional",
      reasons: [
        `Unrecognized plugin(s) may establish an identity that Foundry cannot model (${unmodelled.map((p) => p.plugin_name).join(", ")})`,
      ],
    };
  }

  const untriggered = acls.filter((plugin) => plugin.trigger == null);
  if (untriggered.length > 0) {
    return {
      decision: "denied",
      reasons: untriggered.map((plugin) => `${plugin.id} ${UNIDENTIFIED_ACL_REASON}`),
    };
  }

  if (acls.length > 0) {
    return {
      decision: "conditional",
      reasons: [
        "Request-dependent access-control trigger rejects the requests it matches with 401 " +
          "(no effective plugin establishes an identity); other requests are unauthenticated",
      ],
    };
  }

  return { decision: "public", reasons: ["No recognized effective authentication plugin"] };
}

export type AccessDecision = "public" | "allowed" | "denied" | "conditional";

export interface EffectivePlugin extends PluginConfig {
  effectiveSource: "global" | "proxy" | "proxy_group";
}

export interface ConsumerAccessResult {
  consumer: Consumer;
  decision: AccessDecision;
  reasons: string[];
}

export interface ProxyPolicyAnalysis {
  proxy: Proxy;
  effectivePlugins: EffectivePlugin[];
  authPlugins: EffectivePlugin[];
  accessControlPlugins: EffectivePlugin[];
  /**
   * Configuration that makes the proxy unusable for every caller, e.g. an
   * access_control plugin with nothing to identify the caller. Unlike
   * `reasons`, these do not make the analysis conditional.
   */
  configurationProblems: string[];
  consumers: ConsumerAccessResult[];
  conditional: boolean;
  reasons: string[];
  evaluatedAt: string;
  latestConfigUpdate?: string;
}

/**
 * Enabled plugin configurations arranged so a single proxy's attached set
 * can be assembled without rescanning the whole collection.
 *
 * `globals` and `byId` together encode exactly what the previous
 * collection-wide filter did: an enabled global plugin attaches to every
 * proxy, while a proxy- or proxy-group-scoped plugin attaches only when the
 * proxy's own `plugins` list names its configuration (and, for a
 * proxy-scoped one, it targets that proxy). Shadowing of globals by a
 * same-name scoped instance depends on the proxy, so it is applied per proxy
 * from the index rather than stored in it. The index depends only on the
 * plugin collection, so it is memoized on that collection's identity and
 * rebuilt when the data changes.
 */
export interface PluginAttachmentIndex {
  /** Enabled global configurations, in ascending configuration id. */
  readonly globals: readonly PluginConfig[];
  /** Enabled proxy- and proxy-group-scoped configurations, by configuration id. */
  readonly byId: ReadonlyMap<string, PluginConfig>;
}

/** Build the attachment index for one complete plugin collection. */
export function buildPluginAttachmentIndex(
  pluginConfigs: PluginConfig[],
): PluginAttachmentIndex {
  const globals: PluginConfig[] = [];
  const byId = new Map<string, PluginConfig>();

  for (const plugin of pluginConfigs) {
    if (!plugin.enabled) continue;
    if (plugin.scope === "global") globals.push(plugin);
    else byId.set(plugin.id, plugin);
  }
  // Edge assembles a chain from configurations in ascending id
  // (`plugin_configs_in_canonical_order`), so that is the tie order.
  globals.sort((left, right) => compareUtf8(left.id, right.id));

  return { globals, byId };
}

const attachmentIndexCache = new WeakMap<readonly PluginConfig[], PluginAttachmentIndex>();

/**
 * The attachment index for `pluginConfigs`, built once per collection.
 *
 * TanStack Query hands back the same array reference until the collection
 * changes, so a render that resolves this index for every proxy on screen
 * reuses one build instead of rescanning the collection per proxy. The
 * collection is treated as immutable, as everywhere else query data is read.
 */
export function pluginAttachmentIndex(
  pluginConfigs: PluginConfig[],
): PluginAttachmentIndex {
  const cached = attachmentIndexCache.get(pluginConfigs);
  if (cached) return cached;

  const built = buildPluginAttachmentIndex(pluginConfigs);
  attachmentIndexCache.set(pluginConfigs, built);
  return built;
}

// Size policy is conjunctive in the gateway: a global limiter keeps running
// beside a same-name scoped instance so the strictest bound still applies.
const ADDITIVE_PLUGIN_NAMES = new Set(["request_size_limiting", "response_size_limiting"]);

const ISTIO_ROUTE_TRANSFORM_PREFIXES: Readonly<Record<string, string>> = {
  request_transformer: "istio-vs-req-xform-",
  response_transformer: "istio-vs-resp-xform-",
};

/**
 * The exact no-static-rules transformer the gateway's Istio VirtualService
 * translator emits to apply per-route header overrides. It is additive to a
 * same-name global transformer; any other proxy-scoped transformer shadows
 * the global one as usual.
 */
function isIstioRouteTransformConsumer(plugin: PluginConfig, proxy: Proxy): boolean {
  if (plugin.scope !== "proxy" || plugin.proxy_id !== proxy.id) return false;
  const prefix = ISTIO_ROUTE_TRANSFORM_PREFIXES[plugin.plugin_name];
  if (prefix === undefined || plugin.id !== `${prefix}${proxy.id}`) return false;
  const rules = plugin.config?.rules;
  return (
    Array.isArray(rules) && rules.length === 0 && plugin.config?.apply_route_overrides === true
  );
}

/** Whether attaching this scoped configuration removes same-name globals. */
function shadowsGlobal(plugin: PluginConfig, proxy: Proxy): boolean {
  if (ADDITIVE_PLUGIN_NAMES.has(plugin.plugin_name)) return false;
  return !isIstioRouteTransformConsumer(plugin, proxy);
}

/**
 * Every enabled plugin config attached to this proxy by global, direct, or
 * proxy-group scope, before the gateway's protocol filter is applied.
 *
 * Mirrors the gateway's scope merge (Ferrum Edge v0.9.21 `src/plugin_cache.rs`,
 * `remove_shadowed_globals` and `is_istio_route_transform_consumer`):
 * an enabled, attached proxy- or eligible proxy-group-scoped configuration
 * replaces every global configuration with the same plugin name, except for
 * the request/response size limiters and the Istio route-transform consumer,
 * which are additive. A proxy-group configuration with any `proxy_id` is not
 * eligible; a disabled or unattached scoped configuration shadows nothing,
 * because the gateway never merges it.
 *
 * The result is in the order the gateway runs the chain: globals, then
 * proxy-scoped, then proxy-group configurations, each in ascending id, sorted
 * stably by effective priority (`priority_override`, else the plugin's
 * default) and then plugin name (`plugin_chain_order`).
 *
 * Edge also requires a scoped instance to share a global's built-in standing
 * before it shadows it, so a custom plugin reporting a built-in's name never
 * removes that built-in's global policy. A custom plugin cannot take a
 * built-in's name through the admin API (Edge resolves built-in names first),
 * so every configuration Foundry reads with the same name has the same
 * standing.
 */
function attachedPluginsForProxy(
  proxy: Proxy,
  index: PluginAttachmentIndex,
): EffectivePlugin[] {
  const associated = [
    ...new Set((proxy.plugins ?? []).map((association) => association.plugin_config_id)),
  ].sort(compareUtf8);
  const proxyScoped: PluginConfig[] = [];
  const groupScoped: PluginConfig[] = [];
  const shadowed = new Set<string>();

  for (const id of associated) {
    const plugin = index.byId.get(id);
    if (!plugin) continue;
    // `proxy_id` records intent, not attachment: a proxy-scoped plugin runs
    // only when the proxy's own `plugins` list names it, like a group one.
    if (plugin.scope === "proxy" && plugin.proxy_id !== proxy.id) continue;
    // Ferrum Edge's full composition rebuild admits proxy-group configs only
    // when `proxy_id` is absent (PluginScope::ProxyGroup && proxy_id.is_none()).
    if (plugin.scope === "proxy_group" && plugin.proxy_id != null) continue;
    (plugin.scope === "proxy" ? proxyScoped : groupScoped).push(plugin);
    if (shadowsGlobal(plugin, proxy)) shadowed.add(plugin.plugin_name);
  }

  const globals = shadowed.size === 0
    ? index.globals
    : index.globals.filter((plugin) => !shadowed.has(plugin.plugin_name));

  return [...globals, ...proxyScoped, ...groupScoped]
    .map((plugin) => ({
      ...plugin,
      effectiveSource: plugin.scope,
    }))
    .sort(comparePluginChainOrder);
}

/**
 * Plugins the gateway actually runs for this proxy: attached by scope, not
 * shadowed by a same-name scoped instance, AND applicable to the proxy's
 * protocol (for `waf`, as its configuration declares). A stream (tcp/tcps/udp/dtls) proxy
 * never executes HTTP-only plugins, so counting them would overstate both
 * policy coverage and consumer exposure.
 */
export function effectivePluginsForProxy(
  proxy: Proxy,
  pluginConfigs: PluginConfig[],
): EffectivePlugin[] {
  return attachedPluginsForProxy(proxy, pluginAttachmentIndex(pluginConfigs)).filter(
    (plugin) => pluginAppliesToProxy(plugin, proxy),
  );
}

/**
 * The counterpart of {@link effectivePluginsForProxy}: enabled global,
 * direct, and proxy-group plugins that are attached to this proxy but which
 * the gateway skips because they are HTTP-only (including a `waf` without
 * active stream inspection). Always empty for an HTTP
 * proxy; the UI shows them so an attachment never silently disappears.
 */
export function inapplicablePluginsForProxy(
  proxy: Proxy,
  pluginConfigs: PluginConfig[],
): EffectivePlugin[] {
  return attachedPluginsForProxy(proxy, pluginAttachmentIndex(pluginConfigs)).filter(
    (plugin) => !pluginAppliesToProxy(plugin, proxy),
  );
}

function stringList(config: Record<string, unknown>, key: string): string[] {
  const value = config[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function hasEntries(config: Record<string, unknown>, key: string): boolean {
  const value = config[key];
  return Array.isArray(value) && value.length > 0;
}

/** The lists of one access_control configuration, arranged for one lookup per Consumer. */
interface AclLists {
  readonly deniedConsumers: ReadonlySet<string>;
  /** Each denied group with its first position, since the first one configured is reported. */
  readonly deniedGroups: ReadonlyMap<string, number>;
  readonly allowedConsumers: ReadonlySet<string>;
  readonly allowedGroups: ReadonlySet<string>;
  readonly allowsExternal: boolean;
}

const aclListsCache = new WeakMap<Record<string, unknown>, AclLists>();

/**
 * The lists of `config`, read once per configuration object. Every proxy and
 * Consumer evaluated against one plugin collection shares them; the collection
 * is treated as immutable, as for {@link pluginAttachmentIndex}.
 */
function aclLists(config: Record<string, unknown>): AclLists {
  const cached = aclListsCache.get(config);
  if (cached) return cached;

  const deniedGroups = new Map<string, number>();
  stringList(config, "disallowed_groups").forEach((group, position) => {
    if (!deniedGroups.has(group)) deniedGroups.set(group, position);
  });
  const built: AclLists = {
    deniedConsumers: new Set(stringList(config, "disallowed_consumers")),
    deniedGroups,
    allowedConsumers: new Set(stringList(config, "allowed_consumers")),
    allowedGroups: new Set(stringList(config, "allowed_groups")),
    allowsExternal: hasEntries(config, "allowed_external_identities"),
  };
  aclListsCache.set(config, built);
  return built;
}

/** The denied group `groups` holds that the configuration lists first. */
function firstDeniedGroup(
  groups: readonly string[],
  deniedGroups: ReadonlyMap<string, number>,
): string | undefined {
  let first: string | undefined;
  let firstPosition = Infinity;
  for (const group of groups) {
    const position = deniedGroups.get(group);
    if (position !== undefined && position < firstPosition) {
      first = group;
      firstPosition = position;
    }
  }
  return first;
}

/** The effective access_control plugins of one proxy, in chain order. */
interface PreparedAcls {
  readonly untriggered: readonly { readonly id: string; readonly lists: AclLists }[];
  /** Whether any has a trigger, which leaves its part to the request. */
  readonly conditional: boolean;
}

function prepareAcls(plugins: EffectivePlugin[]): PreparedAcls {
  return {
    untriggered: plugins
      .filter((plugin) => plugin.trigger == null)
      .map((plugin) => ({ id: plugin.id, lists: aclLists(plugin.config ?? {}) })),
    conditional: plugins.some((plugin) => plugin.trigger != null),
  };
}

/**
 * The access_control decision for a mapped Consumer, as Ferrum Edge v0.9.21
 * `authorize_identity` makes it: `disallowed_consumers`, then
 * `disallowed_groups`, refuse first; then, when the plugin has any allow-list
 * (`allowed_consumers`, `allowed_groups` or `allowed_external_identities`),
 * only a username or group on the Consumer allow-lists is admitted. An ACL
 * whose only allow-list is `allowed_external_identities` therefore refuses
 * every mapped Consumer: an allow-list means "only these principals".
 */
function aclDecision(
  consumer: Consumer,
  { untriggered, conditional }: PreparedAcls,
): { denied: boolean; conditional: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const groups = consumer.acl_groups ?? [];

  for (const { id, lists } of untriggered) {
    if (lists.deniedConsumers.has(consumer.username)) {
      return {
        denied: true,
        conditional,
        reasons: [`${id} explicitly denies consumer ${consumer.username}`],
      };
    }
    const deniedGroup = firstDeniedGroup(groups, lists.deniedGroups);
    if (deniedGroup) {
      return {
        denied: true,
        conditional,
        reasons: [`${id} denies ACL group ${deniedGroup}`],
      };
    }

    const { allowedConsumers, allowedGroups, allowsExternal } = lists;
    if (allowedConsumers.size > 0 || allowedGroups.size > 0 || allowsExternal) {
      const usernameAllowed = allowedConsumers.has(consumer.username);
      if (!usernameAllowed && !groups.some((group) => allowedGroups.has(group))) {
        return {
          denied: true,
          conditional,
          reasons: [
            allowedConsumers.size === 0 && allowedGroups.size === 0
              ? `${id} allows only external identities (allowed_external_identities), so it refuses every Consumer`
              : `${id} has an allow-list that does not match this consumer`,
          ],
        };
      }
      reasons.push(`${id} allow-list matches`);
    }
  }

  if (conditional) {
    reasons.push("Request-dependent access-control trigger requires runtime evaluation");
  }
  return { denied: false, conditional, reasons };
}

function hasCredential(consumer: Consumer, type: BuiltInCredentialType): boolean {
  const entries = consumer.credentials?.[type];
  return Array.isArray(entries) && entries.length > 0;
}

/**
 * Why a proxy's outcome depends on the order its authentication plugins run
 * in, or `undefined` when it does not.
 *
 * Ferrum Edge v0.9.21 `run_authentication_phase_with_envelope`
 * (`src/proxy/mod.rs`) runs the applicable authentication plugins in chain
 * order. A plugin that finds no credential of its own continues to the next.
 * In `multi` mode the first plugin that authenticates admits the request and
 * an earlier rejection is discarded, so order cannot refuse a Consumer that
 * holds a matching credential. In `single` mode the first rejection ends the
 * request, so an earlier plugin that rejects a credential meant for a later
 * one (two mechanisms reading the same header, for instance) refuses it:
 * that depends on the request. A Consumer whose credential belongs to the
 * first plugin in the chain is authenticated before any other runs, so
 * `firstPluginMatches` clears it.
 */
function singleModeOrderReason(
  proxy: Proxy,
  authPlugins: EffectivePlugin[],
  firstPluginMatches = false,
): string | undefined {
  if (isStreamProxy(proxy)) return streamAuthReason(authPlugins);
  if (proxy.auth_mode === "multi" || authPlugins.length < 2 || firstPluginMatches) return undefined;
  return (
    `In single auth mode the first rejecting authentication plugin ends the request; ` +
    `they run in the order ${authPlugins.map((plugin) => plugin.plugin_name).join(", ")}, ` +
    "so a credential an earlier plugin rejects never reaches a later one"
  );
}

/**
 * Why a stream proxy's outcome for a Consumer is request-dependent, or
 * `undefined` when it is not.
 *
 * A TCP/UDP/DTLS listener does not run the HTTP authentication phase, so
 * `auth_mode` plays no part there. Ferrum Edge v0.9.21
 * `run_tcp_stream_connect_plugins` (`src/proxy/tcp_proxy.rs`) runs every
 * plugin's `on_stream_connect` in chain order and closes the connection at the
 * first rejection; `mtls_auth`'s hook verifies the client certificate in
 * every instance, even after an earlier one identified the Consumer. With
 * more than one authentication plugin, each must accept the same
 * certificate, which the stored credential cannot establish.
 */
function streamAuthReason(authPlugins: EffectivePlugin[]): string | undefined {
  if (authPlugins.length < 2) return undefined;
  return (
    "On a stream proxy every authentication plugin's connection hook runs, in either auth mode, " +
    `and the first rejection closes the connection (${authPlugins.map((plugin) => plugin.plugin_name).join(", ")}); ` +
    "whether each accepts this Consumer's certificate depends on the connection"
  );
}

/**
 * The access decision of one proxy as a function of the Consumer. Everything
 * that does not depend on the Consumer is worked out here, once, so a policy
 * evaluated for a whole collection does not repeat it per Consumer.
 */
function consumerAccessResolver(
  proxy: Proxy,
  effectivePlugins: EffectivePlugin[],
): (consumer: Consumer) => ConsumerAccessResult {
  const authPlugins = effectivePlugins.filter(isAuthPlugin);
  if (authPlugins.length === 0) {
    const { decision, reasons } = unidentifiedAccess(effectivePlugins);
    return (consumer) => ({ consumer, decision, reasons: [...reasons] });
  }

  const acls = prepareAcls(effectivePlugins.filter(isAccessControl));
  const local = authPlugins.flatMap((plugin) => {
    const credential = LOCAL_AUTH_CREDENTIALS[plugin.plugin_name];
    return credential ? [{ plugin, credential }] : [];
  });
  const external = authPlugins.filter((plugin) =>
    EXTERNAL_AUTH_PLUGINS.has(plugin.plugin_name),
  );
  const externalNames = external.map((p) => p.plugin_name).join(", ");
  const hasUnobservable = authPlugins.some((plugin) =>
    UNOBSERVABLE_LOCAL_AUTH.has(plugin.plugin_name),
  );
  const hasTriggered = authPlugins.some((plugin) => plugin.trigger != null);
  const first = authPlugins[0];
  const orderReason = singleModeOrderReason(proxy, authPlugins);
  const orderReasonWhenFirstMatches = singleModeOrderReason(proxy, authPlugins, true);

  return (consumer) => {
    const acl = aclDecision(consumer, acls);
    if (acl.denied) {
      return { consumer, decision: "denied", reasons: acl.reasons };
    }

    const matchingLocal = local
      .filter(({ credential }) => hasCredential(consumer, credential))
      .map(({ plugin }) => plugin);
    const unknownLocal = matchingLocal.length === 0 && hasUnobservable;
    const orderDependent =
      first !== undefined && first.trigger == null && matchingLocal.includes(first)
        ? orderReasonWhenFirstMatches
        : orderReason;

    if (matchingLocal.length === 0 && external.length === 0 && !unknownLocal) {
      return {
        consumer,
        decision: "denied",
        reasons: ["Consumer has no credential for an effective authentication plugin"],
      };
    }

    if (unknownLocal || external.length > 0 || hasTriggered || acl.conditional || orderDependent) {
      const reasons = [...acl.reasons];
      if (unknownLocal) reasons.push(BASIC_AUTH_UNKNOWN_REASON);
      if (external.length > 0) {
        reasons.push(
          `External identity mapping must be evaluated at request time (${externalNames})`,
        );
      }
      if (hasTriggered) {
        reasons.push("One or more authentication plugins have request-dependent triggers");
      }
      if (orderDependent) reasons.push(orderDependent);
      if (matchingLocal.length > 0) {
        reasons.push(
          `Consumer has a matching local credential (${matchingLocal.map((p) => p.plugin_name).join(", ")})`,
        );
      }
      return { consumer, decision: "conditional", reasons };
    }

    return {
      consumer,
      decision: "allowed",
      reasons: [
        ...acl.reasons,
        `Matching credential for ${matchingLocal.map((plugin) => plugin.plugin_name).join(", ")}`,
      ],
    };
  };
}

export function resolveConsumerAccess(
  proxy: Proxy,
  effectivePlugins: EffectivePlugin[],
  consumer: Consumer,
): ConsumerAccessResult {
  return consumerAccessResolver(proxy, effectivePlugins)(consumer);
}

export function analyzeProxyPolicy(
  proxy: Proxy,
  pluginConfigs: PluginConfig[],
  consumers: Consumer[],
  evaluatedAt = new Date().toISOString(),
): ProxyPolicyAnalysis {
  const effectivePlugins = effectivePluginsForProxy(proxy, pluginConfigs);
  const authPlugins = effectivePlugins.filter(isAuthPlugin);
  const accessControlPlugins = effectivePlugins.filter(isAccessControl);
  const reasons: string[] = [];
  const configurationProblems: string[] = [];

  if (authPlugins.length === 0) {
    const unidentified = unidentifiedAccess(effectivePlugins);
    if (unidentified.decision === "denied") configurationProblems.push(...unidentified.reasons);
    if (effectivePlugins.some(isUnmodelledPlugin)) reasons.push(...unidentified.reasons);
  }

  if (authPlugins.some((plugin) => UNOBSERVABLE_LOCAL_AUTH.has(plugin.plugin_name))) {
    reasons.push(BASIC_AUTH_UNKNOWN_REASON);
  }
  if (effectivePlugins.some((plugin) => plugin.trigger != null)) {
    reasons.push("Request-dependent plugin triggers make access conditional");
  }
  if (authPlugins.some((plugin) => EXTERNAL_AUTH_PLUGINS.has(plugin.plugin_name))) {
    reasons.push("External identities cannot be mapped conclusively from stored consumers");
  }
  const orderDependent = singleModeOrderReason(proxy, authPlugins);
  if (orderDependent) reasons.push(orderDependent);

  const latestConfigUpdate = effectivePlugins
    .map((plugin) => plugin.updated_at)
    .filter(Boolean)
    .sort()
    .at(-1);

  return {
    proxy,
    effectivePlugins,
    authPlugins,
    accessControlPlugins,
    configurationProblems,
    consumers: consumers.map(consumerAccessResolver(proxy, effectivePlugins)),
    conditional: reasons.length > 0,
    reasons,
    evaluatedAt,
    latestConfigUpdate,
  };
}
