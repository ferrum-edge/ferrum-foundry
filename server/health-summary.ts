// The health fields a namespace-scoped principal receives from Edge's tenant
// tier (`status`, `ready`, `mode`, `admin_writes_enabled`, and the `namespace`
// block when the claim covers the active namespace) or minimal `status`/`ready`
// probe body. Both reduce to the same allowlisted summary, which the capability
// model reads; a field the gateway did not send is simply absent.
//
// Because the summary is an allowlist, fleet-wide and `database` fields (pool
// sizes, `failover_topology`, and `mtls_dns_admission_fence`, whose `namespaces`
// names every fenced tenant in the process) can never leak through even if an
// upstream sends a detailed payload.
const SCOPED_HEALTH_FIELDS = ['status', 'timestamp', 'mode', 'admin_writes_enabled', 'ready'] as const;
const NAMESPACE_BLOCK_FIELDS = ['active', 'serving_scope', 'data_plane_single_namespace'] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function copyScalars(
  source: Record<string, unknown>,
  fields: readonly string[],
  target: Record<string, unknown>,
): void {
  for (const field of fields) {
    const value = source[field];
    if (Object.hasOwn(source, field) && (value === null || typeof value !== 'object')) {
      target[field] = value;
    }
  }
}

/**
 * The `namespace` serving block, kept only when its `active` namespace is one
 * of the principal's grants, as Edge's tenant tier does. When the claim does
 * not cover the served namespace, the tenant tier either omits the block or
 * withholds `active` (absent or `null`); both mean "not served for this
 * session" and drop the whole block. The active namespace name is deployment
 * topology, so a principal not granted it never learns it.
 */
function projectNamespaceBlock(
  value: unknown,
  grants: readonly string[],
): Record<string, unknown> | undefined {
  if (!isObject(value)) return undefined;
  if (typeof value.active !== 'string' || !grants.includes(value.active)) return undefined;
  const block: Record<string, unknown> = {};
  copyScalars(value, NAMESPACE_BLOCK_FIELDS, block);
  return block;
}

/**
 * Reduce a parsed gateway health body to its summary fields for a principal
 * holding `grants`. Anything that is not a JSON object (an array, `null`, a
 * scalar, or text) has no summary and yields `undefined`.
 */
export function projectHealthSummary(
  parsed: unknown,
  grants: readonly string[],
): Record<string, unknown> | undefined {
  if (!isObject(parsed)) return undefined;
  const summary: Record<string, unknown> = {};
  copyScalars(parsed, SCOPED_HEALTH_FIELDS, summary);
  const namespace = projectNamespaceBlock(parsed.namespace, grants);
  if (namespace) summary.namespace = namespace;
  return summary;
}
