# ADR 0001: Authenticated presentation of Alloy-produced data

Status: accepted. Manifest preview and gateway diagnostic reference lookup
are implemented. Alloy telemetry and diagnostic report import is not
implemented. [Alloy issue 27](https://github.com/ferrum-edge/ferrum-alloy/issues/27),
which tracked consumer adoption, closed on 2026-10-06.

## Context

Alloy is a local service/CLI producer of a shared service manifest and
diagnostic evidence. It is not a trace store or an authenticated Foundry data
plane. Foundry already authenticates sessions behind its BFF, authorizes exact
namespace grants and signs gateway calls as the principal. Browser-direct
admin/management access or authorization based on a document's namespace would
bypass that boundary.

## Decision

Foundry presents gateway- or service-produced diagnostic data only through an
authenticated, namespace-authorized BFF. The principal's grants and an explicit
request binding authorize the lookup; producer-supplied namespace claims,
trace IDs, service names and references are untrusted metadata. Reuse the
existing trusted-proxy or development-session identity, role and CSRF boundary.
Do not add an auth mode or open Alloy management ports. A viewer can review data
that the authoritative producer permits it to read; read denial remains denial,
not an empty collection, and missing/unavailable evidence remains unknown.

Diagnostic presentation must use a fixed allowlist of authoritative
gateway/service routes with a deployment-controlled target. The browser supplies
bounded typed references, never a URL, filesystem path, forwarded credential or
arbitrary query. The BFF verifies namespace access before parsing or initiating
a producer query and propagates the authenticated principal using the approved
producer's authentication contract. It must not proxy generic Alloy management
traffic, synthesize verified identity from a report, or fall back to another
tenant when a producer denies access.

A lookup makes concrete budgets part of its route:
at most 4 KiB serialized query, one authorized namespace, 100 returned records,
64 KiB response bytes **before** parse, nesting at most eight levels, and a
five-second absolute deadline with cancellation and admission limits. Pagination
or another producer fetch must consume the same budget; incomplete evidence
cannot become a complete conclusion. The diagnostic reference lookup (below)
enforces these limits on its dedicated route; its one reference returns one
record, so the 100-record bound is not reached. Adjusting them requires reviewed evidence
from the producer and consumer rather than unrestricted pass-through.

Redact credentials, key material and sensitive endpoint components before
logging, error truncation, caching or sending a diagnostic response. Present
only reviewed field projections with bounded strings and fixed failure codes;
error text is at most 256 bytes and contains no raw producer body or submitted
values. No credential-bearing browser storage. Do not retain raw telemetry,
introduce a Foundry trace database or make Alloy a trace store. Future retention,
if necessary, is a separately reviewed storage and access decision.

## Implemented slice

The [service manifest preview](../alloy-manifest-preview.md) is a submitted,
bounded JSON document checked against the exact shared contract and reviewed
Alloy producer rules. Its authenticated BFF route is read-only for every role,
requires a matching authorized namespace, makes no upstream call and returns
only desired resource fields and an informational summary. TLS paths are
redacted metadata and are never read. No manifest URL or OpenAPI file is loaded.
There is no telemetry ingestion, report importer, trace query, persistent plan
or automatic gateway application in this implementation.

The **diagnostic reference lookup** (`server/routes/diagnostics.ts`, the
Status page's Diagnostic reference lookup card) resolves an Edge
`X-Ferrum-Diagnostic-Ref` through `GET /diagnostics/v1/refs/{ref}` on the
deployment's `FERRUM_ADMIN_URL`, within this decision:

- The browser sends one reference matching `fd1_<32 hex>` or
  `fd2_<8 hex>_<32 hex>` in the `X-Ferrum-Diagnostic-Ref` header of
  `GET /api/diagnostics/lookup`, never in the URL, and its tab's
  `X-Ferrum-Namespace`; a query string, an escaped reference or any other
  shape is refused before anything is sent.
- Edge requires the `diagnostics:read` scope and an `ns` claim. No role
  implies the scope. Only roles listed in `FERRUM_DIAGNOSTICS_ROLES` (empty by
  default) receive it, on a token minted for that one lookup (at most 60
  seconds) and bound to the one namespace the session is granted. The UI hides
  the card from other roles, and the route refuses them regardless.
- The budgets above are enforced: 4 KiB request target, one namespace, 64 KiB
  read before parsing, eight nesting levels, a five-second absolute deadline,
  and at most two lookups per principal and eight overall in flight.
- The answer is a reviewed projection of `DiagnosticRefLookup` with strings
  bounded to 256 characters, at most eight attempts, and the backend target
  reduced to `scheme://host:port`. Failures are fixed messages with fixed
  codes; a gateway body never reaches the browser. A miss stays a miss (`404`,
  with the owning replica when Edge names one), a refusal stays a denial.

The lookup's failure codes, and whether Foundry's BFF or the gateway refused:

| Code | Status | Refused by | When |
| --- | --- | --- | --- |
| `FERRUM_BFF_DIAGNOSTICS_NOT_PERMITTED` | `403` | Foundry | The session's role is not in `FERRUM_DIAGNOSTICS_ROLES` |
| `FERRUM_BFF_DIAGNOSTIC_REF_INVALID` | `400` | Foundry | The reference header is missing or malformed, or the request has a query string |
| `FERRUM_BFF_DIAGNOSTIC_NAMESPACE` | `403` | Foundry | `X-Ferrum-Namespace` is missing or invalid, or the session is not granted it |
| `FERRUM_BFF_DIAGNOSTICS_CAPACITY` | `429` | Foundry | Two lookups for this principal, or eight overall, are already in flight |
| `FERRUM_BFF_DIAGNOSTIC_NOT_FOUND` | `404` | Gateway | The gateway answered `404`, for example because the process has no such reference in this namespace or it expired |
| `FERRUM_BFF_DIAGNOSTICS_DENIED` | `403` | Gateway | The gateway answered `401` or `403` |
| `FERRUM_BFF_DIAGNOSTICS_RATE_LIMITED` | `429` | Gateway | The gateway answered `429` |
| `FERRUM_BFF_DIAGNOSTICS_TIMEOUT` | `504` | Foundry | The lookup did not finish within the five-second deadline |
| `FERRUM_BFF_DIAGNOSTICS_UNAVAILABLE` | `502` | Foundry | The gateway was unreachable, answered another status, or sent an answer outside the budgets or the reviewed shape |

A lookup from a tab loaded against an earlier gateway target is refused with
`409 FERRUM_BFF_GATEWAY_TARGET_CHANGED`
([gateway target binding](../authentication.md#gateway-target-binding)).

The pinned `contracts-edge-1.5.0` metadata (unchanged from `contracts-edge-1.0.1`) marks the shared manifest and
diagnostic report EXISTING/implemented after root's accepted owner/consumer
qualification, with Alloy v0.1.0 (`c949978d`) recorded as the released owner.
Foundry adopts the exact manifest schema and fixtures. Alloy crate
publication and coordinated adoption were separate decisions, tracked by
issue 27 until it closed.
Normal resource editor saves are separately approved operations with the
existing gateway-qualified behavior.

## Consequences

The existing BFF is the only presentation/authentication boundary and can bound
and redact data before it reaches the browser. Preview results do not imply
reachability, deployed policy, TLS trust, MCP registration or diagnostic
verification. Future diagnostic UI work needs actual producer contracts,
namespace/role denial tests, redaction and exhaustion tests, and hosted gateway
evidence; this ADR alone supplies none of those implementation claims.
