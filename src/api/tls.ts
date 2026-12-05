/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – TLS management API (types + endpoints)           */
/* ------------------------------------------------------------------ */

import { FLEET_GLOBAL, HANDLED_STATUSES, REDACT_ERRORS, SILENT_ERRORS, proxyApi } from "./client";
import { GuardVerificationError, isPreconditionFailed, strongEtag } from "./conditionalWrite";
import type { PaginatedResponse, PaginationParams } from "./types";
import {
  ACME_MAX_WAIT_MS,
  longRunningClientTimeout,
  serverWaitTimeout,
} from '../../server/waitBudget';
import { observeMutation } from './mutationOutcome';
import { secretValues, withRedactedFailure } from './secretRedaction';
import { pathSegment } from "./pathSegment";

/* ---------- Inventory ---------- */

export type TlsMaterialKind =
  | "certificate"
  | "private_key"
  | "ca_bundle"
  | "crl"
  | "jwks"
  | "ocsp"
  | "unknown";

export interface TlsInventorySource {
  kind: string;
  identifier: string;
  refreshable: boolean;
  version?: string;
}

export interface TlsInventoryUsage {
  surface: string;
  role: string;
  resource_type: string;
  resource_id: string;
  field: string;
}

export interface TlsInventoryEntry {
  id: string;
  material_kind: TlsMaterialKind;
  source: TlsInventorySource;
  state: "loaded" | "unsupported" | "unavailable" | "invalid";
  used_by: TlsInventoryUsage[];
  subject?: string;
  issuer?: string;
  sans?: string[];
  not_before?: string;
  not_after?: string;
  days_until_expiry?: number;
  fingerprint_sha256?: string;
  certificate_count?: number;
  crl_count?: number;
  error?: string;
}

/* ---------- Events ---------- */

export interface TlsSourceEventMaterial {
  label: string;
  cert_id: string;
  source_id: string;
  scheme: string;
  kind: string;
  fingerprint_sha256?: string;
}

export type TlsSourceEventOutcome =
  | "rotated"
  | "load_error"
  | "rebuild_error"
  | "recovered";

export interface TlsSourceEvent {
  id: number;
  at: string;
  surface: string;
  outcome: TlsSourceEventOutcome;
  sources: TlsSourceEventMaterial[];
  revision?: number;
  error?: string;
}

export interface TlsEventsParams extends PaginationParams {
  cert_id?: string;
  source_id?: string;
  surface?: string;
  outcome?: TlsSourceEventOutcome;
  since?: string;
}

/* ---------- Managed records ---------- */

export type ManagedTlsKind =
  | "certificate"
  | "ca_bundle"
  | "crl"
  | "ocsp_response"
  | "jwks";

export interface ManagedTlsRecord {
  id: string;
  name: string;
  description?: string;
  kind: ManagedTlsKind;
  source_uri: string;
  subject?: string;
  issuer?: string;
  sans?: string[];
  not_before?: string;
  not_after?: string;
  fingerprint_sha256?: string;
  certificate_count?: number;
  crl_count?: number;
  byte_length?: number;
  created_at: string;
  updated_at: string;
}

export interface ManagedTlsCertificateRequest {
  id?: string;
  name?: string;
  description?: string;
  cert_pem: string;
  key_pem: string;
  chain_pem?: string;
  allow_overwrite?: boolean;
  allow_expired?: boolean;
  cert_expiry_warning_days?: number;
}

export interface ManagedTlsCaBundleRequest {
  id?: string;
  name?: string;
  description?: string;
  ca_bundle_pem: string;
  allow_overwrite?: boolean;
  allow_expired?: boolean;
  cert_expiry_warning_days?: number;
}

export interface ManagedTlsCrlRequest {
  id?: string;
  name?: string;
  description?: string;
  crl_pem: string;
  allow_overwrite?: boolean;
}

export interface ManagedTlsOcspResponseRequest {
  id?: string;
  name?: string;
  description?: string;
  ocsp_der_base64: string;
  allow_overwrite?: boolean;
}

export interface ManagedTlsJwksRequest {
  id?: string;
  name?: string;
  description?: string;
  jwks_json: string;
  allow_overwrite?: boolean;
}

export type ManagedTlsRequest =
  | ManagedTlsCertificateRequest
  | ManagedTlsCaBundleRequest
  | ManagedTlsCrlRequest
  | ManagedTlsOcspResponseRequest
  | ManagedTlsJwksRequest;

/** Collection slug for each managed record kind. */
export const MANAGED_TLS_COLLECTIONS = {
  certificate: "certificates",
  ca_bundle: "ca-bundles",
  crl: "crls",
  ocsp_response: "ocsp-responses",
  jwks: "jwks",
} as const satisfies Record<ManagedTlsKind, string>;

export type ManagedTlsCollection =
  (typeof MANAGED_TLS_COLLECTIONS)[ManagedTlsKind];

/* ---------- ACME ---------- */

export interface AcmeCertificateRecord {
  id: string;
  domains: string[];
  directory_url: string;
  account_id?: string;
  order_url?: string;
  status: "issued" | "renewing" | "failed" | "revoked";
  source_uri: string;
  subject?: string;
  issuer?: string;
  sans?: string[];
  not_before?: string;
  not_after?: string;
  fingerprint_sha256?: string;
  certificate_count?: number;
  byte_length?: number;
  issued_at?: string;
  created_at: string;
  updated_at: string;
}

export interface AcmeCertificateRequest {
  id?: string;
  domains: string[];
  directory_url: string;
  account_id?: string;
  order_url?: string;
  cert_pem: string;
  key_pem: string;
  chain_pem?: string;
  allow_overwrite?: boolean;
  allow_expired?: boolean;
  cert_expiry_warning_days?: number;
}

export interface AcmeHttp01Challenge {
  identifier: string;
  token: string;
  key_authorization: string;
  path: string;
}

export interface AcmeTlsAlpn01Challenge {
  identifier: string;
  token: string;
  key_authorization_sha256_base64url: string;
  alpn_protocol: "acme-tls/1";
}

export interface AcmeDns01Challenge {
  identifier: string;
  token: string;
  txt_record_name: string;
  txt_value: string;
}

export type AcmeOrderStatus =
  | "pending_challenges"
  | "ready"
  | "processing"
  | "valid"
  | "failed"
  | "cancelled";

export interface AcmeOrder {
  id: string;
  certificate_id?: string;
  domains: string[];
  directory_url: string;
  account_id?: string;
  order_url?: string;
  status: AcmeOrderStatus;
  http01_challenges?: AcmeHttp01Challenge[];
  tls_alpn01_challenges?: AcmeTlsAlpn01Challenge[];
  dns01_challenges?: AcmeDns01Challenge[];
  error?: string;
  created_at: string;
  updated_at: string;
}

export type AcmeChallengeType = "http01" | "tls_alpn01" | "dns01";

export interface AcmeOrderRequest {
  id?: string;
  certificate_id?: string;
  domains: string[];
  directory_url: string;
  contact?: string[];
  terms_of_service_agreed?: boolean;
  challenge_type?: AcmeChallengeType;
  existing_account_credentials_json?: string;
  allow_overwrite?: boolean;
}

export interface AcmeOrderFinalizeRequest {
  certificate_id?: string;
  poll_timeout_seconds?: number;
  allow_overwrite?: boolean;
  allow_expired?: boolean;
  cert_expiry_warning_days?: number;
}

export interface AcmeOrderFinalizeResponse {
  order: AcmeOrder;
  certificate: AcmeCertificateRecord;
}

export interface AcmeRenewRequest {
  id?: string;
  contact?: string[];
  terms_of_service_agreed?: boolean;
  challenge_type?: AcmeChallengeType;
  existing_account_credentials_json?: string;
  allow_overwrite?: boolean;
}

export interface AcmeAccount {
  account_id: string;
  directory_url: string;
  order_count: number;
  certificate_count: number;
  has_persisted_credentials: boolean;
  last_order_at?: string;
  last_certificate_updated_at?: string;
}

/* ---------- Rotate / validate ---------- */

export type TlsRotateSurface =
  | "proxy_https"
  | "backend_tls"
  | "admin_https"
  | "dtls"
  | "database_tls"
  | "cp_grpc"
  | "dp_grpc"
  | "svid"
  | "all";

export interface TlsRotateAcceptedResponse {
  accepted?: boolean;
  requested_surface?: string;
  surface?: string;
  surfaces?: string[];
  gateway_svid_revision?: number;
}

export interface TlsValidateRequest {
  cert_pem?: string;
  key_pem?: string;
  ca_bundle_pem?: string;
  crl_pem?: string;
  allow_expired?: boolean;
  cert_expiry_warning_days?: number;
}

/**
 * Request keys `POST /admin/tls/validate` can name in a `field: message`
 * validation error. `satisfies` keeps the list honest against the request
 * type: renaming a field upstream fails the build rather than silently
 * dropping an inline form error.
 */
export const TLS_VALIDATE_FIELDS = [
  "cert_pem",
  "key_pem",
  "ca_bundle_pem",
  "crl_pem",
  "allow_expired",
  "cert_expiry_warning_days",
] as const satisfies readonly (keyof TlsValidateRequest)[];

export interface TlsValidateResponse {
  valid: boolean;
  validated: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/*  API functions                                                      */
/* ------------------------------------------------------------------ */

function paginationSearch(params: PaginationParams): Record<string, string> {
  const searchParams: Record<string, string> = {};
  if (params.offset !== undefined) searchParams.offset = String(params.offset);
  if (params.limit !== undefined) searchParams.limit = String(params.limit);
  return searchParams;
}

const FLEET_GLOBAL_CONTEXT = { [FLEET_GLOBAL]: true };

/**
 * Fleet-global, and the caller owns the failure.
 *
 * The gateway answers unusable operator-pasted material with a field-scoped
 * 400 (`{"error":"cert_pem: no PEM certificates found"}`). That is a form
 * validation result, not a fault to report: the form renders it under the
 * offending textarea, so the global "API Error" dialog must stay closed.
 *
 * Every write that sends key material or ACME account credentials runs
 * inside `withRedactedFailure`: its failure reaches the caller with the
 * submitted private key, JWKS or account document removed and without the
 * request (#478). A form that renders the gateway's refusal itself uses this
 * context; any other secret-bearing write uses `FLEET_GLOBAL_REDACTED_CONTEXT`.
 */
const FLEET_GLOBAL_SILENT_CONTEXT = {
  [FLEET_GLOBAL]: true,
  [SILENT_ERRORS]: true,
};

/**
 * Fleet-global, reported to the global error popup only once the submitted
 * secrets are removed from it (`REDACT_ERRORS`, `withRedactedFailure`).
 */
const FLEET_GLOBAL_REDACTED_CONTEXT = {
  [FLEET_GLOBAL]: true,
  [REDACT_ERRORS]: true,
};

/* ---------- Inventory & events ---------- */

export async function listInventory(
  params: PaginationParams = {},
  context: Record<string, unknown> = {},
): Promise<PaginatedResponse<TlsInventoryEntry>> {
  return proxyApi
    .get("admin/tls/inventory", {
      searchParams: paginationSearch(params),
      context: { ...context, ...FLEET_GLOBAL_CONTEXT },
    })
    .json<PaginatedResponse<TlsInventoryEntry>>();
}

export async function listEvents(
  params: TlsEventsParams = {},
  context: Record<string, unknown> = {},
): Promise<PaginatedResponse<TlsSourceEvent>> {
  const searchParams = paginationSearch(params);
  if (params.cert_id) searchParams.cert_id = params.cert_id;
  if (params.source_id) searchParams.source_id = params.source_id;
  if (params.surface) searchParams.surface = params.surface;
  if (params.outcome) searchParams.outcome = params.outcome;
  if (params.since) searchParams.since = params.since;
  return proxyApi
    .get("admin/tls/events", { searchParams, context: { ...context, ...FLEET_GLOBAL_CONTEXT } })
    .json<PaginatedResponse<TlsSourceEvent>>();
}

/* ---------- Managed records (generic across the five collections) -- */

export async function listManagedRecords(
  collection: ManagedTlsCollection,
  params: PaginationParams = {},
  context: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<ManagedTlsRecord>> {
  return proxyApi
    .get(`admin/tls/${pathSegment(collection)}`, {
      searchParams: paginationSearch(params),
      context: { ...context, ...FLEET_GLOBAL_CONTEXT },
      ...(signal && { signal }),
    })
    .json<PaginatedResponse<ManagedTlsRecord>>();
}

export async function createManagedRecord(
  collection: ManagedTlsCollection,
  data: ManagedTlsRequest,
): Promise<ManagedTlsRecord> {
  return withRedactedFailure(secretValues(data), () =>
    proxyApi
      .post(`admin/tls/${pathSegment(collection)}`, {
        json: data,
        context: FLEET_GLOBAL_SILENT_CONTEXT,
      })
      .json<ManagedTlsRecord>(),
  );
}

/** The fields of a managed record a rotation must not silently revert. */
export type ManagedRecordBasis = Pick<ManagedTlsRecord, "updated_at" | "name" | "description">;

/**
 * The record changed between opening the rotation and submitting it, so the
 * rotation's name and description (which replace the whole record) would
 * revert someone else's change. Nothing was sent.
 */
export class ManagedRecordChangedError extends Error {
  constructor(readonly id: string) {
    super(`Managed TLS record ${id} changed after the rotation was opened; nothing was written`);
    this.name = "ManagedRecordChangedError";
  }
}

/** The pre-rotation re-read failed, so nothing was sent. */
export class ManagedRecordUnverifiableError extends Error {
  constructor(readonly id: string, cause: unknown) {
    super(`Managed TLS record ${id} could not be re-read before rotating; nothing was sent`, { cause });
    this.name = "ManagedRecordUnverifiableError";
  }
}

async function readManagedRecordTagged(
  collection: ManagedTlsCollection,
  id: string,
): Promise<{ readonly value: ManagedTlsRecord; readonly etag: string | null }> {
  const response = await proxyApi.get(
    `admin/tls/${pathSegment(collection)}/${pathSegment(id)}`,
    {
      context: FLEET_GLOBAL_SILENT_CONTEXT,
      retry: 0,
    },
  );
  const value = await response.json<ManagedTlsRecord>();
  return { value, etag: strongEtag(response.headers.get("etag")) };
}

export async function getManagedRecord(
  collection: ManagedTlsCollection,
  id: string,
): Promise<ManagedTlsRecord> {
  return (await readManagedRecordTagged(collection, id)).value;
}

/**
 * Rotate a managed record in place (`PUT /admin/tls/{collection}/{id}`): the
 * same kind, the same `managed://{collection}/{id}` reference. Edge validates
 * the new material before storing it. A record still referenced by TLS
 * configuration cannot be deleted, so replacing it is how its material
 * changes.
 *
 * The record is re-read fresh to verify it still matches `basis` (the version
 * the operator opened) and to obtain its strong `ETag` (Edge v1.0.1+
 * conditional managed TLS writes). If no strong `ETag` is present, rotation
 * fails closed with `GuardVerificationError` before sending any `PUT`. The
 * `PUT` sends `If-Match` so a concurrent write landing between the verification
 * read and the replacement is refused atomically with `412` and reported as
 * `ManagedRecordChangedError`.
 */
export async function replaceManagedRecord(
  collection: ManagedTlsCollection,
  id: string,
  data: ManagedTlsRequest,
  basis: ManagedRecordBasis,
): Promise<ManagedTlsRecord> {
  let current: ManagedTlsRecord;
  let etag: string | null;
  try {
    ({ value: current, etag } = await readManagedRecordTagged(collection, id));
  } catch (error) {
    throw new ManagedRecordUnverifiableError(id, error);
  }
  if (
    current.updated_at !== basis.updated_at ||
    (current.name ?? "") !== (basis.name ?? "") ||
    (current.description ?? "") !== (basis.description ?? "")
  ) {
    throw new ManagedRecordChangedError(id);
  }
  if (etag === null) {
    throw new GuardVerificationError("save");
  }
  try {
    return await withRedactedFailure(secretValues(data), () =>
      proxyApi
        .put(`admin/tls/${pathSegment(collection)}/${pathSegment(id)}`, {
          json: data,
          headers: { "If-Match": etag },
          // Never replayed: a lost answer is reported as an unknown outcome.
          retry: 0,
          context: { ...FLEET_GLOBAL_SILENT_CONTEXT, [HANDLED_STATUSES]: [412] },
        })
        .json<ManagedTlsRecord>(),
    );
  } catch (error) {
    if (isPreconditionFailed(error)) {
      throw new ManagedRecordChangedError(id);
    }
    throw error;
  }
}

export async function removeManagedRecord(
  collection: ManagedTlsCollection,
  id: string,
): Promise<void> {
  await proxyApi.delete(
    `admin/tls/${pathSegment(collection)}/${pathSegment(id)}`,
    { context: FLEET_GLOBAL_CONTEXT },
  );
}

/* ---------- ACME ---------- */

export async function listAcmeCertificates(
  params: PaginationParams = {},
  context: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<AcmeCertificateRecord>> {
  return proxyApi
    .get("admin/tls/acme/certificates", {
      searchParams: paginationSearch(params),
      context: { ...context, ...FLEET_GLOBAL_CONTEXT },
      ...(signal && { signal }),
    })
    .json<PaginatedResponse<AcmeCertificateRecord>>();
}

export async function createAcmeCertificate(
  data: AcmeCertificateRequest,
): Promise<AcmeCertificateRecord> {
  return withRedactedFailure(secretValues(data), () =>
    proxyApi
      .post("admin/tls/acme/certificates", {
        json: data,
        context: FLEET_GLOBAL_REDACTED_CONTEXT,
      })
      .json<AcmeCertificateRecord>(),
  );
}

export async function getAcmeCertificate(
  id: string,
  context: Record<string, unknown> = {},
): Promise<AcmeCertificateRecord> {
  return proxyApi
    .get(`admin/tls/acme/certificates/${pathSegment(id)}`, {
      context: { ...context, ...FLEET_GLOBAL_CONTEXT },
    })
    .json<AcmeCertificateRecord>();
}

export async function updateAcmeCertificate(
  id: string,
  data: AcmeCertificateRequest,
): Promise<AcmeCertificateRecord> {
  const body = { ...data, id };
  return withRedactedFailure(secretValues(body), () =>
    proxyApi
      .put(`admin/tls/acme/certificates/${pathSegment(id)}`, {
        json: body,
        context: FLEET_GLOBAL_REDACTED_CONTEXT,
      })
      .json<AcmeCertificateRecord>(),
  );
}

export async function removeAcmeCertificate(
  id: string,
): Promise<void> {
  await proxyApi.delete(`admin/tls/acme/certificates/${pathSegment(id)}`, {
    context: FLEET_GLOBAL_CONTEXT,
  });
}

export async function listAcmeOrders(
  params: PaginationParams = {},
  context: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<AcmeOrder>> {
  return proxyApi
    .get("admin/tls/acme/orders", {
      searchParams: paginationSearch(params),
      context: { ...context, ...FLEET_GLOBAL_CONTEXT },
      ...(signal && { signal }),
    })
    .json<PaginatedResponse<AcmeOrder>>();
}

const TERMINAL_ACME_ORDER_STATUSES: ReadonlySet<AcmeOrderStatus> = new Set([
  "valid",
  "failed",
  "cancelled",
]);

/** An order the gateway is still working on; its status can still change. */
export function acmeOrderInProgress(order: AcmeOrder): boolean {
  return !TERMINAL_ACME_ORDER_STATUSES.has(order.status);
}

export async function createAcmeOrder(
  data: AcmeOrderRequest,
): Promise<AcmeOrder> {
  return observeMutation(
    'ACME order creation',
    withRedactedFailure(secretValues(data), () =>
      proxyApi
        .post('admin/tls/acme/orders', {
          json: data,
          timeout: longRunningClientTimeout('POST', '/admin/tls/acme/orders'),
          retry: 0,
          context: FLEET_GLOBAL_SILENT_CONTEXT,
        })
        .json<AcmeOrder>(),
    ),
  );
}

export async function removeAcmeOrder(id: string): Promise<void> {
  await proxyApi.delete(
    `admin/tls/acme/orders/${pathSegment(id)}`,
    { context: FLEET_GLOBAL_CONTEXT },
  );
}

export class AcmeFinalizationUnknownError extends Error {
  constructor(readonly orderId: string, cause: unknown) {
    super(
      "Finalization may still be in progress; the result is unknown. Re-check order status before taking further action. Do not repeat finalization blindly.",
      { cause },
    );
    this.name = "AcmeFinalizationUnknownError";
  }
}

export async function getAcmeOrder(id: string): Promise<AcmeOrder> {
  return proxyApi
    .get(`admin/tls/acme/orders/${pathSegment(id)}`, {
      context: FLEET_GLOBAL_CONTEXT,
    })
    .json<AcmeOrder>();
}

/**
 * Read one order by the id Foundry chose for it, to resolve an unanswered
 * create or renew. Silent: a `404` only means the order is not (yet) there.
 */
export async function probeAcmeOrder(id: string): Promise<AcmeOrder> {
  return proxyApi
    .get(`admin/tls/acme/orders/${pathSegment(id)}`, {
      context: FLEET_GLOBAL_SILENT_CONTEXT,
      retry: 0,
    })
    .json<AcmeOrder>();
}

export async function finalizeAcmeOrder(
  id: string,
  data: AcmeOrderFinalizeRequest = {},
): Promise<AcmeOrderFinalizeResponse> {
  const seconds = data.poll_timeout_seconds ?? 60;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > ACME_MAX_WAIT_MS / 1000) {
    throw new RangeError("ACME polling budget must be an integer from 1 to 600 seconds.");
  }
  try {
    return await proxyApi
      .post(`admin/tls/acme/orders/${pathSegment(id)}/finalize`, {
        json: { ...data, poll_timeout_seconds: seconds },
        timeout: serverWaitTimeout(seconds * 1000),
        retry: 0,
        context: { ...FLEET_GLOBAL_CONTEXT, [SILENT_ERRORS]: true },
      })
      .json<AcmeOrderFinalizeResponse>();
  } catch (error) {
    if (error instanceof Error && error.name === "PathSegmentError") throw error;
    // A transport failure or upstream 5xx cannot prove the mutation stopped.
    const status = error instanceof Error && "response" in error
      ? (error as { response: Response }).response.status
      : undefined;
    if (status === undefined || status >= 500 || status === 408) {
      throw new AcmeFinalizationUnknownError(id, error);
    }
    throw error;
  }
}

export async function renewAcmeCertificate(
  id: string,
  data: AcmeRenewRequest = {},
): Promise<AcmeOrder> {
  return observeMutation(
    'ACME renewal',
    withRedactedFailure(secretValues(data), () =>
      proxyApi
        .post(`admin/tls/acme/renew/${pathSegment(id)}`, {
          json: data,
          timeout: longRunningClientTimeout('POST', `/admin/tls/acme/renew/${pathSegment(id)}`),
          retry: 0,
          context: FLEET_GLOBAL_SILENT_CONTEXT,
        })
        .json<AcmeOrder>(),
    ),
  );
}

export async function listAcmeAccounts(
  params: PaginationParams = {},
  context: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<AcmeAccount>> {
  return proxyApi
    .get("admin/tls/acme/accounts", {
      searchParams: paginationSearch(params),
      context: { ...context, ...FLEET_GLOBAL_CONTEXT },
      ...(signal && { signal }),
    })
    .json<PaginatedResponse<AcmeAccount>>();
}

/* ---------- Rotate / validate ---------- */

export async function rotateSurface(
  surface: TlsRotateSurface,
): Promise<TlsRotateAcceptedResponse> {
  return proxyApi
    .post(`admin/tls/rotate/${pathSegment(surface)}`, { context: FLEET_GLOBAL_CONTEXT })
    .json<TlsRotateAcceptedResponse>();
}

export async function validateMaterial(
  data: TlsValidateRequest,
): Promise<TlsValidateResponse> {
  return withRedactedFailure(secretValues(data), () =>
    proxyApi
      .post("admin/tls/validate", {
        json: data,
        context: FLEET_GLOBAL_SILENT_CONTEXT,
      })
      .json<TlsValidateResponse>(),
  );
}
