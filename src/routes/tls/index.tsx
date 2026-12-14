/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – TLS management page                               */
/*  Inventory, managed material stores, ACME automation, events,      */
/*  surface rotation, and material validation.                        */
/* ------------------------------------------------------------------ */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type Query } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/Tabs";
import { Card } from "@/components/ui/Card";
import { GRID_HEADER_CLASS, GRID_ROW_CLASS, ResourceGrid } from "@/components/ui/ResourceGrid";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/Dialog";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/PageHeader";
import { ReadStateNotice } from "@/components/shared/ReadState";
import { SkeletonRow } from "@/components/ui/Skeleton";
import { PaginationControls } from "@/components/shared/PaginationControls";
import { useToast } from "@/components/ui/Toast";
import { extractApiErrorData, getApiErrorDetail, getApiErrorMessage } from "@/api/client";
import { parseFieldError } from "@/lib/apiFieldErrors";
import {
  useTlsInventory,
  useTlsEvents,
  useManagedTlsRecords,
  useCreateManagedTlsRecord,
  useDeleteManagedTlsRecord,
  useRotateManagedTlsRecord,
  useAcmeCertificates,
  useAcmeOrders,
  useAcmeAccounts,
  useAcmeCertificate,
  useImportAcmeCertificate,
  useUpdateAcmeCertificate,
  useCreateAcmeOrder,
  useDeleteAcmeOrder,
  useFinalizeAcmeOrder,
  useRenewAcmeCertificate,
  useDeleteAcmeCertificate,
  useRotateTlsSurface,
  useValidateTlsMaterial,
} from "@/hooks/useTls";
import { classifyUnobservedOutcome, MutationOutcomeUnknownError } from '@/api/mutationOutcome';
import { GuardVerificationError } from "@/api/conditionalWrite";
import {
  acmeOrderInProgress,
  AcmeCertificateChangedError,
  AcmeCertificateUnverifiableError,
  AcmeFinalizationUnknownError,
  ManagedRecordChangedError,
  ManagedRecordUnverifiableError,
  getAcmeOrder,
  probeAcmeOrder,
  TLS_VALIDATE_FIELDS,
} from "@/api/tls";
import type {
  ManagedTlsCollection,
  ManagedTlsRecord,
  TlsRotateSurface,
  TlsSourceEventOutcome,
  TlsValidateRequest,
  AcmeOrder,
  AcmeCertificateRecord,
} from "@/api/tls";
import type { PaginatedResponse } from "@/api/types";
import { usePaginationParams } from "@/hooks/usePagination";
import { useCapabilities } from "@/stores/capabilities";
import {
  beginWrite,
  correlationId,
  getOutcomeLatches,
  isWriteInFlight,
  ORDER_PROBE_DELAYS_MS,
  useWritesInFlight,
  latchKeys,
  latchOutcome,
  settleOutcomeLatches,
  useOutcomeLatches,
} from "@/stores/outcomeLatches";
import { CapabilityNotice } from "@/components/shared/CapabilityGate";
import { FleetViewGate } from "@/components/shared/FleetViewGate";
import {
  acmeCertificateToForm,
  buildAcmeCertificateRequest,
  EMPTY_ACME_CERTIFICATE_FORM,
  AcmeCertificateFormError,
  type AcmeCertificateFormState,
} from "@/lib/acmeCertificateForm";
import { formatDateTime } from "@/lib/format";
import type { ReadQuery } from "@/lib/readState";

const PLURAL_SUFFIX_PATTERN = /s$/;
const UNDERSCORES_PATTERN = /_/g;

/* ------------------------------------------------------------------ */
/*  Small helpers                                                      */
/* ------------------------------------------------------------------ */

function expiryBadge(notAfter?: string): ReactNode {
  if (!notAfter) return null;
  const days = Math.floor((new Date(notAfter).getTime() - Date.now()) / 86400000);
  if (days < 0) return <Badge variant="red">expired</Badge>;
  if (days < 14) return <Badge variant="red">{days}d left</Badge>;
  if (days < 30) return <Badge variant="yellow">{days}d left</Badge>;
  return <Badge variant="green">{days}d left</Badge>;
}

function Mono({ children }: { children: ReactNode }) {
  return <span className="font-mono text-xs text-text-muted break-all">{children}</span>;
}

const TLS_PAGE_SIZE = 20;

function tlsReadError(error: unknown): string {
  if (!(error instanceof Error)) return "Unknown read error";
  const data = (error as Error & { data?: unknown }).data;
  const detail = extractApiErrorData(data);
  if (detail) return detail.length > 600 ? `${detail.slice(0, 600)}…` : detail;
  const status = (error as Error & { response?: { status?: number } }).response?.status;
  return status ? `HTTP ${status}` : error.message;
}

function TlsReadNotice({ query, label }: { query: ReadQuery; label: string }) {
  return (
    <div className="space-y-2">
      <ReadStateNotice query={query} label={label} />
      <p className="text-xs text-danger" role="alert">
        Read error: {tlsReadError(query.error)}
      </p>
    </div>
  );
}

function clearTlsFieldError(
  errors: Record<string, string>,
  field: string,
): Record<string, string> {
  const pairError =
    (field === "cert_pem" || field === "key_pem") &&
    errors.cert_pem &&
    errors.cert_pem === errors.key_pem;
  if (!pairError && !(field in errors)) return errors;

  const next = { ...errors };
  if (pairError) {
    delete next.cert_pem;
    delete next.key_pem;
  } else {
    delete next[field];
  }
  return next;
}

/* ------------------------------------------------------------------ */
/*  Managed record collections                                         */
/* ------------------------------------------------------------------ */

interface ManagedTabConfig {
  collection: ManagedTlsCollection;
  title: string;
  /** Singular material name for accessible record actions. */
  recordLabel: string;
  description: string;
  /** Heading for the empty state; each store holds a different material. */
  emptyTitle: string;
  /**
   * What this store is for, in one sentence. The empty state appends the
   * `managed://{collection}/{id}` reference line, so the URI shape can never
   * drift from the collection the tab actually reads.
   */
  emptyDescription: string;
  /** Field definitions for the create dialog. */
  fields: Array<{
    key: string;
    label: string;
    textarea?: boolean;
    placeholder?: string;
    required?: boolean;
  }>;
}

const MANAGED_TABS: ManagedTabConfig[] = [
  {
    collection: "certificates",
    title: "Certificates",
    recordLabel: "certificate",
    description:
      "Managed server/client certificates referenced as managed://certificates/{id}. Private keys are stored but never returned.",
    emptyTitle: "No certificates yet",
    emptyDescription:
      "Upload a certificate and its private key to terminate TLS on a listener.",
    fields: [
      { key: "cert_pem", label: "Certificate (PEM)", textarea: true, required: true, placeholder: "-----BEGIN CERTIFICATE-----" },
      { key: "key_pem", label: "Private Key (PEM)", textarea: true, required: true, placeholder: "-----BEGIN PRIVATE KEY-----" },
      { key: "chain_pem", label: "Chain (PEM, optional)", textarea: true },
    ],
  },
  {
    collection: "ca-bundles",
    title: "CA Bundles",
    recordLabel: "CA bundle",
    description:
      "Trust anchor bundles referenced as managed://ca-bundles/{id} for client or backend verification.",
    emptyTitle: "No CA bundles yet",
    emptyDescription:
      "Upload a bundle to verify client or upstream certificates.",
    fields: [
      { key: "ca_bundle_pem", label: "CA Bundle (PEM)", textarea: true, required: true, placeholder: "-----BEGIN CERTIFICATE-----" },
    ],
  },
  {
    collection: "crls",
    title: "CRLs",
    recordLabel: "CRL",
    description: "Certificate revocation lists referenced as managed://crls/{id}.",
    emptyTitle: "No CRLs yet",
    emptyDescription:
      "Upload a certificate revocation list to reject revoked client certificates.",
    fields: [
      { key: "crl_pem", label: "CRL (PEM)", textarea: true, required: true, placeholder: "-----BEGIN X509 CRL-----" },
    ],
  },
  {
    collection: "ocsp-responses",
    title: "OCSP",
    recordLabel: "OCSP response",
    description: "Stapled OCSP responses referenced as managed://ocsp-responses/{id}.",
    emptyTitle: "No OCSP responses yet",
    emptyDescription:
      "Upload a stapled OCSP response to serve with a certificate.",
    fields: [
      { key: "ocsp_der_base64", label: "OCSP Response (base64 DER)", textarea: true, required: true },
    ],
  },
  {
    collection: "jwks",
    title: "JWKS",
    recordLabel: "JWKS document",
    description: "JSON Web Key Sets referenced as managed://jwks/{id} for token verification.",
    emptyTitle: "No JWKS documents yet",
    emptyDescription: "Upload a JSON Web Key Set to verify tokens.",
    fields: [
      { key: "jwks_json", label: "JWKS Document (JSON)", textarea: true, required: true, placeholder: '{"keys":[...]}' },
    ],
  },
];

// Conflicted managed-TLS rotations are keyed by the live TanStack Query
// instance rather than mounted tab state or queryHash: the guard survives tab
// remounts while that cached page stays alive, and expires automatically if
// the query is evicted and replaced by a fresh Query instance.
const staleManagedRotations = new WeakMap<Query, Map<string, number>>();

function getStaleManagedRotations(query: Query): Map<string, number> {
  let map = staleManagedRotations.get(query);
  if (!map) {
    map = new Map<string, number>();
    staleManagedRotations.set(query, map);
  }
  return map;
}

/** A delete refused because its confirmation showed an older version (#801). */
const STALE_TLS_DELETE_MESSAGE =
  "This record changed after you opened Delete, so nothing was deleted. The list has been " +
  "refreshed: review the record and delete it again if you still intend to.";

function ManagedRecordsTab({ config }: { config: ManagedTabConfig }) {
  const formId = useId();
  const { toast } = useToast();
  const [offset, setOffset] = useState(0);
  const page = useManagedTlsRecords(config.collection, { offset, limit: TLS_PAGE_SIZE });
  const { data, isLoading } = page;
  const queryClient = useQueryClient();
  const createRecord = useCreateManagedTlsRecord(config.collection);
  const rotateRecord = useRotateManagedTlsRecord(config.collection);
  const deleteRecord = useDeleteManagedTlsRecord(config.collection);
  const { capabilities } = useCapabilities();
  const canWrite = capabilities.tlsMaterial;

  const [createOpen, setCreateOpen] = useState(false);
  // Set while the dialog rotates an existing record in place rather than
  // creating one: same kind, same ID, same `managed://` reference.
  const [rotateTarget, setRotateTarget] = useState<ManagedTlsRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ManagedTlsRecord | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // A write whose answer was lost, or a rotation refused because the record
  // changed: reported inside the dialog, which then offers no second submit.
  const [dialogNotice, setDialogNotice] = useState<string | null>(null);
  const listQueryKey = ["tls", "managed", config.collection, { offset, limit: TLS_PAGE_SIZE }] as const;
  const [, setStaleRevision] = useState(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const writing = createRecord.isPending || rotateRecord.isPending;

  const listQuery = queryClient.getQueryCache().find({ queryKey: listQueryKey, exact: true });
  const isRotateAwaitingRefresh = (id: string) => {
    if (!listQuery) return false;
    const staleCount = staleManagedRotations.get(listQuery)?.get(id);
    return staleCount !== undefined && staleCount === listQuery.state.dataUpdateCount;
  };

  const records = data?.data ?? [];
  const setField = (key: string, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    // The message described the material that was submitted; it stops being
    // true the moment the operator edits that field.
    setFieldErrors((errors) => clearTlsFieldError(errors, key));
  };

  // Submitted key material must not outlive the dialog: reset both settled
  // mutations so no observer keeps their variables in the mutation cache.
  const forgetSubmissions = () => {
    createRecord.reset();
    rotateRecord.reset();
  };

  const closeCreate = () => {
    // The dialog belongs to its write until the write settles.
    if (writing) return;
    setCreateOpen(false);
    setRotateTarget(null);
    setForm({});
    setFieldErrors({});
    setDialogNotice(null);
    forgetSubmissions();
  };

  const openCreate = () => {
    setRotateTarget(null);
    setForm({});
    setFieldErrors({});
    setDialogNotice(null);
    setCreateOpen(true);
  };

  const openRotate = (target: ManagedTlsRecord) => {
    if (isRotateAwaitingRefresh(target.id)) return;
    setRotateTarget(target);
    setForm({ name: target.name ?? "" });
    setFieldErrors({});
    setDialogNotice(null);
    setCreateOpen(true);
  };

  const handleCreate = async () => {
    if (!canWrite.allowed || writing || dialogNotice) return;
    for (const field of config.fields) {
      if (field.required && !form[field.key]?.trim()) {
        toast("error", `${field.label} is required`);
        return;
      }
    }
    try {
      const payload: Record<string, string | boolean> = {};
      if (!rotateTarget && form.id?.trim()) payload.id = form.id.trim();
      if (form.name?.trim()) payload.name = form.name.trim();
      // A rotation replaces the whole record: keep the description the
      // record already has, since this dialog does not edit it.
      if (rotateTarget?.description) payload.description = rotateTarget.description;
      for (const field of config.fields) {
        if (form[field.key]?.trim()) payload[field.key] = form[field.key];
      }
      if (rotateTarget) {
        await rotateRecord.mutateAsync({
          id: rotateTarget.id,
          data: payload as never,
          basis: {
            updated_at: rotateTarget.updated_at,
            name: rotateTarget.name,
            description: rotateTarget.description,
          },
        });
        toast("success", `${config.title} record rotated`);
      } else {
        await createRecord.mutateAsync(payload as never);
        toast("success", `${config.title} record created`);
      }
      setCreateOpen(false);
      setRotateTarget(null);
      setForm({});
      setFieldErrors({});
      forgetSubmissions();
    } catch (err) {
      if (err instanceof ManagedRecordChangedError) {
        if (rotateTarget) {
          const staleId = rotateTarget.id;
          const snapshots: Array<[Query, number]> = [];
          for (const query of queryClient.getQueryCache().findAll({ queryKey: ["tls", "managed", config.collection] })) {
            const count = query.state.dataUpdateCount;
            getStaleManagedRotations(query).set(staleId, count);
            snapshots.push([query, count]);
          }
          setStaleRevision((revision) => revision + 1);
          void queryClient
            .invalidateQueries({ queryKey: ["tls", "managed", config.collection] })
            .finally(() => {
              let cleared = false;
              for (const [query, count] of snapshots) {
                if (query.state.dataUpdateCount !== count) {
                  const map = staleManagedRotations.get(query);
                  if (map?.get(staleId) === count) {
                    map.delete(staleId);
                    cleared = true;
                  }
                }
              }
              if (cleared && mountedRef.current) {
                setStaleRevision((revision) => revision + 1);
              }
            });
        } else {
          void queryClient.invalidateQueries({ queryKey: ["tls", "managed", config.collection] });
        }
        setDialogNotice(
          "This record changed after you opened Rotate, so nothing was written: rotating " +
            "would have overwritten a concurrent update. Close this dialog and " +
            "open Rotate again to start from its current version.",
        );
        return;
      }
      if (err instanceof GuardVerificationError) {
        setDialogNotice(err.message);
        return;
      }
      if (err instanceof ManagedRecordUnverifiableError) {
        toast("error", "Could not re-read the record before rotating; nothing was sent. Try again.");
        return;
      }
      if (classifyUnobservedOutcome(err)) {
        // The write may have been applied: re-read, and do not offer a resend.
        void queryClient.invalidateQueries({ queryKey: ["tls"] });
        setDialogNotice(
          `The gateway's answer was lost, so the ${rotateTarget ? "rotation" : "upload"} ` +
            "may or may not have been applied. Nothing will be sent again from here. " +
            "Close this dialog and check the record before trying again.",
        );
        return;
      }
      // The gateway rejects unusable material with `field: message` naming the
      // request key. Show it under that field instead of toasting ky's
      // "status 400 ... <url>" wrapper over the same sentence.
      const detail = await getApiErrorDetail(err);
      const fieldError = parseFieldError(
        detail,
        config.fields.map((field) => field.key),
      );
      if (fieldError) {
        setFieldErrors(
          Object.fromEntries(
            (fieldError.fields ?? [fieldError.field]).map((field) => [field, fieldError.message]),
          ),
        );
        return;
      }
      toast("error", detail || `Could not save ${config.title}`);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <p className="text-text-muted text-sm max-w-2xl">{config.description}</p>
        <Button size="sm" disabled={!canWrite.allowed} onClick={openCreate}>
          Add {config.title.replace(PLURAL_SUFFIX_PATTERN, "")}
        </Button>
      </div>

      <Card padding="none" className="overflow-hidden">
        {isLoading && (
          <div className="px-4 divide-y divide-border/50">
            {Array.from({ length: 3 }).map((_, i) => (
              <SkeletonRow key={i} />
            ))}
          </div>
        )}
        {page.isError && <TlsReadNotice query={page} label={`Managed ${config.title}`} />}
        {!isLoading && !page.isError && records.length === 0 && (
          <EmptyState
            title={(data?.pagination.total ?? 0) > 0 ? "No results on this page" : config.emptyTitle}
            description={(data?.pagination.total ?? 0) > 0
              ? "Use Go to last page below to return to the available results."
              : `${config.emptyDescription} Reference it as managed://${config.collection}/{id}.`}
          />
        )}
        {!isLoading && records.length > 0 && (
          <div className="divide-y divide-border/50">
            {records.map((record) => (
              <div key={record.id} className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-text-primary">
                      {record.name || record.id}
                    </span>
                    {expiryBadge(record.not_after)}
                    {record.certificate_count != null && record.certificate_count > 1 && (
                      <Badge variant="blue">{record.certificate_count} certs</Badge>
                    )}
                  </div>
                  <Mono>{record.source_uri}</Mono>
                  {record.subject && (
                    <p className="text-xs text-text-muted mt-0.5 truncate">
                      {record.subject}
                      {record.not_after ? ` · expires ${formatDateTime(record.not_after)}` : ""}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canWrite.allowed || isRotateAwaitingRefresh(record.id)}
                  onClick={() => openRotate(record)}
                  aria-label={`Rotate ${config.recordLabel} ${record.name || record.id}`}
                  title={isRotateAwaitingRefresh(record.id)
                    ? (page.isFetching
                      ? `Refreshing ${config.recordLabel} ${record.name || record.id}`
                      : `Reload ${config.title} before rotating ${record.name || record.id}`)
                    : `Rotate ${config.recordLabel} ${record.name || record.id}`}
                >
                  Rotate
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canWrite.allowed}
                  onClick={() => setDeleteTarget(record)}
                  aria-label={`Delete ${config.recordLabel} ${record.name || record.id}`}
                  title={`Delete ${config.recordLabel} ${record.name || record.id}`}
                >
                  <svg className="w-4 h-4 text-danger" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
      {(data?.pagination.total ?? 0) > 0 && (
        <PaginationControls
          offset={offset}
          limit={TLS_PAGE_SIZE}
          total={data?.pagination.total ?? 0}
          onChange={({ offset: nextOffset }) => setOffset(nextOffset)}
        />
      )}

      {/* Create dialog */}
      <Dialog open={createOpen} onOpenChange={(open) => (open ? setCreateOpen(true) : closeCreate())}>
        <DialogContent className="max-h-[85vh] overflow-y-auto" busy={writing}>
          <DialogTitle>
            {rotateTarget
              ? `Rotate ${config.recordLabel} ${rotateTarget.name || rotateTarget.id}`
              : `Add ${config.title.replace(PLURAL_SUFFIX_PATTERN, "")}`}
          </DialogTitle>
          {rotateTarget && (
            <DialogDescription className="mt-2">
              Replaces the stored material of {rotateTarget.source_uri} in place. Every TLS
              configuration that references it keeps the reference. The gateway validates the
              new material before storing it, and running listeners either switch to it or keep
              serving the previous material. This is a fleet-global record shared by every
              namespace.
            </DialogDescription>
          )}
          <div className="space-y-4 mt-4">
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="ID"
              value={rotateTarget ? rotateTarget.id : (form.id ?? "")}
              onChange={(e) => setField("id", e.target.value)}
              placeholder="Auto-generated"
              readOnly={!!rotateTarget}
            />
            <Input
              label="Name"
              value={form.name ?? ""}
              onChange={(e) => setField("name", e.target.value)}
              placeholder="Friendly name"
            />
          </div>
          {config.fields.map((field) =>
            field.textarea ? (
              <div key={field.key} className="flex flex-col gap-1.5">
                <label htmlFor={`${formId}-${field.key}`} className="text-text-secondary text-sm font-medium">
                  {field.label}
                </label>
                <textarea
                  id={`${formId}-${field.key}`}
                  value={form[field.key] ?? ""}
                  onChange={(e) => setField(field.key, e.target.value)}
                  rows={6}
                  placeholder={field.placeholder}
                  className={`bg-code-bg border rounded-lg px-3 py-2 text-text-primary text-xs font-mono placeholder:text-text-muted resize-y ${fieldErrors[field.key] ? "border-danger focus:border-danger focus:ring-1 focus:ring-danger/30" : "border-border focus:border-orange focus:ring-1 focus:ring-orange/30"}`}
                  spellCheck={false}
                  aria-invalid={fieldErrors[field.key] ? true : undefined}
                  aria-describedby={fieldErrors[field.key] ? `${formId}-${field.key}-error` : undefined}
                />
                {fieldErrors[field.key] && (
                  <p id={`${formId}-${field.key}-error`} className="text-danger text-xs">{fieldErrors[field.key]}</p>
                )}
              </div>
            ) : (
              <Input
                key={field.key}
                label={field.label}
                value={form[field.key] ?? ""}
                onChange={(e) => setField(field.key, e.target.value)}
                placeholder={field.placeholder}
                error={fieldErrors[field.key]}
              />
            ),
          )}
          {dialogNotice && (
            <p role="alert" className="text-sm text-warning">{dialogNotice}</p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={closeCreate} disabled={writing}>
              {dialogNotice ? "Close" : "Cancel"}
            </Button>
            {!dialogNotice && (
              <Button onClick={handleCreate} loading={writing}>
                {rotateTarget ? "Rotate" : "Create"}
              </Button>
            )}
          </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete confirm */}
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={`Delete ${deleteTarget?.name || deleteTarget?.id}?`}
        description="This is a fleet-global record shared by every namespace. Records still referenced by TLS configuration cannot be deleted (the gateway returns 409)."
        confirmLabel="Delete"
        loading={deleteRecord.isPending}
        onConfirm={async () => {
          if (!deleteTarget || !canWrite.allowed) return;
          try {
            // Judged against the row this confirmation shows (#801).
            await deleteRecord.mutateAsync({ id: deleteTarget.id, basis: deleteTarget });
            toast("success", "Record deleted");
          } catch (err) {
            if (err instanceof ManagedRecordChangedError) {
              toast("error", STALE_TLS_DELETE_MESSAGE);
            } else if (err instanceof GuardVerificationError) {
              toast("error", err.message);
            } else if (err instanceof ManagedRecordUnverifiableError) {
              toast("error", "Could not re-read the record before deleting; nothing was deleted. Try again.");
            } else {
              toast("error", await getApiErrorMessage(err, "Failed to delete record"));
            }
          } finally {
            setDeleteTarget(null);
          }
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Inventory tab                                                      */
/* ------------------------------------------------------------------ */

const ROTATE_SURFACES: { value: TlsRotateSurface; label: string }[] = [
  { value: "proxy_https", label: "Proxy HTTPS (frontend)" },
  { value: "backend_tls", label: "Backend TLS" },
  { value: "admin_https", label: "Admin HTTPS" },
  { value: "dtls", label: "Frontend DTLS" },
  { value: "database_tls", label: "Database TLS" },
  { value: "cp_grpc", label: "CP gRPC" },
  { value: "dp_grpc", label: "DP gRPC" },
  { value: "svid", label: "Gateway SVID" },
  { value: "all", label: "All surfaces" },
];

function stateBadge(state: string): ReactNode {
  const variant =
    state === "loaded" ? "green" : state === "invalid" ? "red" : "yellow";
  return <Badge variant={variant}>{state}</Badge>;
}

function InventoryTab() {
  const { toast } = useToast();
  const pagination = usePaginationParams({ defaultLimit: 50 });
  const page = useTlsInventory(pagination.paginationParams);
  const { data, isLoading } = page;
  const rotate = useRotateTlsSurface();
  const { capabilities } = useCapabilities();
  const canRotate = capabilities.tlsRotation;
  const [surface, setSurface] = useState<TlsRotateSurface>("proxy_https");

  const entries = data?.data ?? [];

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="w-full sm:w-64">
            <Select
              label="Rotate surface"
              value={surface}
              onValueChange={(v) => setSurface(v as TlsRotateSurface)}
              options={ROTATE_SURFACES}
            />
          </div>
          <Button
            className="sm:self-end"
            loading={rotate.isPending}
            disabled={!canRotate.allowed}
            onClick={async () => {
              if (!canRotate.allowed) return;
              try {
                await rotate.mutateAsync(surface);
                toast("success", `Rotation enqueued for ${surface}. Check Events for the outcome.`);
              } catch (err) {
                toast("error", await getApiErrorMessage(err, "Rotation failed"));
              }
            }}
          >
            Rotate Now
          </Button>
        </div>
        <p className="text-xs text-text-muted mt-2">
          Enqueues an immediate source poll for the surface. Success or failure is
          reported asynchronously on the Events tab.
        </p>
      </Card>

      <ResourceGrid
        label="TLS inventory"
        emptyState={
          page.isError ? (
            <TlsReadNotice query={page} label="TLS inventory" />
          ) : (
            !isLoading &&
            entries.length === 0 && (
              <EmptyState
                title={
                  (data?.pagination.total ?? 0) > 0
                    ? "No results on this page"
                    : "No TLS material found"
                }
                description={
                  (data?.pagination.total ?? 0) > 0
                    ? "Use Go to last page below to return to the available results."
                    : "The gateway reports no configured TLS sources."
                }
              />
            )
          )
        }
      >
        <div className={`grid grid-cols-[1.2fr_5rem_5rem_2fr_6rem] gap-4 ${GRID_HEADER_CLASS}`}>
          <span>Material</span>
          <span>Kind</span>
          <span>State</span>
          <span>Source</span>
          <span>Expiry</span>
        </div>
        {isLoading && (
          <div className="px-4 divide-y divide-border/50">
            {Array.from({ length: 5 }).map((_, i) => (
              <SkeletonRow key={i} />
            ))}
          </div>
        )}
        {!isLoading &&
          entries.map((entry) => (
            <div
              key={entry.id}
              className={`grid grid-cols-[1.2fr_5rem_5rem_2fr_6rem] gap-4 ${GRID_ROW_CLASS} border-b border-border/50 last:border-b-0`}
            >
              <div className="min-w-0">
                <p className="text-sm text-text-primary truncate" title={entry.subject || entry.id}>
                  {entry.subject || entry.id}
                </p>
                {entry.used_by.length > 0 && (
                  <p className="text-xs text-text-muted truncate">
                    used by {entry.used_by.map((u) => u.surface).join(", ")}
                  </p>
                )}
                {entry.error && (
                  <p className="text-xs text-danger truncate" title={entry.error}>{entry.error}</p>
                )}
              </div>
              <span className="text-xs text-text-secondary">{entry.material_kind}</span>
              <span>{stateBadge(entry.state)}</span>
              <Mono>
                {entry.source.kind}: {entry.source.identifier}
              </Mono>
              <span>{expiryBadge(entry.not_after) ?? <span className="text-text-muted text-xs">—</span>}</span>
            </div>
          ))}
      </ResourceGrid>
      {(data?.pagination.total ?? 0) > 0 && (
        <PaginationControls
          offset={pagination.offset}
          limit={pagination.limit}
          total={data?.pagination.total ?? 0}
          onChange={pagination.setParams}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Events tab                                                         */
/* ------------------------------------------------------------------ */

const TLS_EVENT_OUTCOMES: ReadonlySet<TlsSourceEventOutcome> = new Set([
  "rotated",
  "recovered",
  "load_error",
  "rebuild_error",
]);

function EventsTab() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const outcome: TlsSourceEventOutcome | undefined =
    typeof search.outcome === "string" &&
    TLS_EVENT_OUTCOMES.has(search.outcome as TlsSourceEventOutcome)
      ? (search.outcome as TlsSourceEventOutcome)
      : undefined;
  const pagination = usePaginationParams({ defaultLimit: 50 });
  const page = useTlsEvents({
    ...pagination.paginationParams,
    ...(outcome && { outcome }),
  });
  const { data, isLoading } = page;
  const events = data?.data ?? [];

  return (
    <div className="space-y-4">
      <div className="w-56">
        <Select
          label="Outcome"
          value={outcome ?? "all"}
          onValueChange={(v) => {
            const nextOutcome =
              v !== "all" && TLS_EVENT_OUTCOMES.has(v as TlsSourceEventOutcome)
                ? (v as TlsSourceEventOutcome)
                : undefined;
            void navigate({
              search: ({ outcome: _prevOutcome, ...previous }: Record<string, unknown>) => ({
                ...previous,
                ...(nextOutcome ? { outcome: nextOutcome } : {}),
                offset: 0,
                limit: pagination.limit,
              }),
              replace: true,
            } as never);
          }}
          options={[
            { value: "all", label: "All outcomes" },
            { value: "rotated", label: "Rotated" },
            { value: "recovered", label: "Recovered" },
            { value: "load_error", label: "Load error" },
            { value: "rebuild_error", label: "Rebuild error" },
          ]}
        />
      </div>
      <Card padding="none" className="overflow-hidden">
        {isLoading && (
          <div className="px-4 divide-y divide-border/50">
            {Array.from({ length: 4 }).map((_, i) => (
              <SkeletonRow key={i} />
            ))}
          </div>
        )}
        {page.isError && <TlsReadNotice query={page} label="TLS events" />}
        {!isLoading && !page.isError && events.length === 0 && (
          <EmptyState
            title={(data?.pagination.total ?? 0) > 0 ? "No results on this page" : "No TLS events"}
            description={(data?.pagination.total ?? 0) > 0
              ? "Use Go to last page below to return to the available results."
              : "Rotations and load failures will appear here. No-op polls are not recorded."}
          />
        )}
        {!isLoading &&
          events.map((event) => (
            <div key={event.id} className="px-4 py-3 border-b border-border/50 last:border-b-0">
              <div className="flex items-center gap-3 flex-wrap">
                <Badge variant={event.outcome === "rotated" || event.outcome === "recovered" ? "green" : "red"}>
                  {event.outcome}
                </Badge>
                <span className="text-sm text-text-primary font-medium">{event.surface}</span>
                {event.revision != null && (
                  <span className="text-xs text-text-muted">rev {event.revision}</span>
                )}
                <span className="text-xs text-text-muted ml-auto">{formatDateTime(event.at)}</span>
              </div>
              {event.error && <p className="text-xs text-danger mt-1">{event.error}</p>}
              {event.sources.length > 0 && (
                <p className="text-xs text-text-muted mt-1 truncate">
                  {event.sources.map((s) => `${s.label}: ${s.source_id}`).join(" · ")}
                </p>
              )}
            </div>
          ))}
      </Card>
      {(data?.pagination.total ?? 0) > 0 && (
        <PaginationControls
          offset={pagination.offset}
          limit={pagination.limit}
          total={data?.pagination.total ?? 0}
          onChange={pagination.setParams}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  ACME tab                                                           */
/* ------------------------------------------------------------------ */

function acmeStatusBadge(status: AcmeOrder["status"] | string): ReactNode {
  const variant =
    status === "valid" || status === "issued"
      ? "green"
      : status === "failed" || status === "revoked" || status === "cancelled"
        ? "red"
        : "yellow";
  return <Badge variant={variant}>{status.replace(UNDERSCORES_PATTERN, " ")}</Badge>;
}

const EMPTY_ACME_ORDER_FORM = {
  domains: "",
  directory_url: "https://acme-v02.api.letsencrypt.org/directory",
  contact: "",
  challenge_type: "http01",
  terms_of_service_agreed: false,
};

// Every cached server page of ACME orders, whatever its offset and limit.
const ACME_ORDERS_PREFIX = ["tls", "acme", "orders"] as const;
type AcmeOrderPage = PaginatedResponse<AcmeOrder>;

interface AcmeCertificateEditor {
  mode: "import" | "replace";
  target: AcmeCertificateRecord | null;
}

function AcmeTab() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [certificateOffset, setCertificateOffset] = useState(0);
  const [orderOffset, setOrderOffset] = useState(0);
  const [accountOffset, setAccountOffset] = useState(0);
  const certificatesQuery = useAcmeCertificates({
    offset: certificateOffset,
    limit: TLS_PAGE_SIZE,
  });
  const ordersQuery = useAcmeOrders({ offset: orderOffset, limit: TLS_PAGE_SIZE });
  const accountsQuery = useAcmeAccounts({
    offset: accountOffset,
    limit: TLS_PAGE_SIZE,
  });
  const { data: certs, isLoading: certsLoading } = certificatesQuery;
  const { data: orders, isLoading: ordersLoading } = ordersQuery;
  const { data: accounts } = accountsQuery;
  const importCert = useImportAcmeCertificate();
  const updateCert = useUpdateAcmeCertificate();
  const createOrder = useCreateAcmeOrder();
  const deleteOrder = useDeleteAcmeOrder();
  const finalizeOrder = useFinalizeAcmeOrder();
  // Outcome-unknown latches outlive this tab: Radix unmounts an inactive
  // panel, and a remount must not re-arm an action that may already have run.
  // Each ends only when an orders read shows the order its request created.
  const latches = useOutcomeLatches();
  const creationLatch = latches.get(latchKeys.acmeOrderCreation());
  const unknownCreation =
    creationLatch?.kind === "acme_order_creation"
      ? `${creationLatch.message} Foundry named this order ${creationLatch.orderId}.`
      : null;
  /** The order id an uncertain renewal named, while it is latched. */
  const unknownRenewalOrder = (certificateId: string) => {
    const latch = latches.get(latchKeys.acmeRenewal(certificateId));
    return latch?.kind === "acme_renewal" ? latch.orderId : null;
  };
  const renewalUnknown = (certificateId: string) => unknownRenewalOrder(certificateId) !== null;
  // Creates, renewals and finalizations still running, including those an
  // earlier mount of this tab started: a remount must not allow a second one.
  const writesInFlight = useWritesInFlight();
  const creationInFlight = writesInFlight.has(latchKeys.acmeOrderCreation());
  // The order a latched create or renew named may sit on a page nobody reads,
  // so it is read directly when the tab opens or the latch is set, and again
  // after each `ORDER_PROBE_DELAYS_MS` delay while the latch holds: Edge
  // stores the order only after its CA round-trip, so an early read can miss
  // it. Only that order, found, settles the latch; any other answer keeps it.
  const orderProbes = useRef(new Map<string, { reads: number; timer: ReturnType<typeof setTimeout> | null }>());
  useEffect(() => {
    const probes = orderProbes.current;
    return () => {
      for (const probe of probes.values()) if (probe.timer) clearTimeout(probe.timer);
      probes.clear();
    };
  }, []);
  useEffect(() => {
    const stillLatched = (orderId: string) =>
      [...getOutcomeLatches().values()].some(
        (latch) =>
          (latch.kind === "acme_order_creation" || latch.kind === "acme_renewal") &&
          latch.orderId === orderId,
      );
    const read = (orderId: string) => {
      const probe = orderProbes.current.get(orderId);
      if (!probe) return;
      probe.timer = null;
      probe.reads += 1;
      void probeAcmeOrder(orderId)
        .then((order) => settleOutcomeLatches({ acmeOrders: [order] }), () => undefined)
        .finally(() => {
          // Gone once the tab unmounted; bounded; pointless once settled.
          const current = orderProbes.current.get(orderId);
          if (!current || current.reads > ORDER_PROBE_DELAYS_MS.length || !stillLatched(orderId)) return;
          current.timer = setTimeout(() => read(orderId), ORDER_PROBE_DELAYS_MS[current.reads - 1]);
        });
    };
    for (const latch of latches.values()) {
      if (latch.kind !== "acme_order_creation" && latch.kind !== "acme_renewal") continue;
      if (orderProbes.current.has(latch.orderId)) continue;
      orderProbes.current.set(latch.orderId, { reads: 0, timer: null });
      read(latch.orderId);
    }
  }, [latches]);
  // Re-run on every orders read and whenever a latch is added, so a read
  // that landed while the request was still in flight is also considered.
  useEffect(() => {
    settleOutcomeLatches({
      acmeOrders: queryClient
        .getQueriesData<AcmeOrderPage>({ queryKey: ACME_ORDERS_PREFIX })
        .flatMap(([, page]) => page?.data ?? []),
    });
  }, [orders, latches, queryClient]);
  const renewCert = useRenewAcmeCertificate();
  const deleteCert = useDeleteAcmeCertificate();
  const { capabilities } = useCapabilities();
  const canWrite = capabilities.tlsMaterial;

  const [orderOpen, setOrderOpen] = useState(false);
  const [orderForm, setOrderForm] = useState(EMPTY_ACME_ORDER_FORM);
  const [certificateEditor, setCertificateEditor] =
    useState<AcmeCertificateEditor | null>(null);
  const [certificateForm, setCertificateForm] =
    useState<AcmeCertificateFormState>(EMPTY_ACME_CERTIFICATE_FORM);
  const [detailId, setDetailId] = useState("");
  const detailQuery = useAcmeCertificate(detailId);
  const [deleteCertificateTarget, setDeleteCertificateTarget] =
    useState<AcmeCertificateRecord | null>(null);
  const [deleteOrderTarget, setDeleteOrderTarget] = useState<AcmeOrder | null>(null);
  const pendingKeysRef = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(new Set());

  const certificateSaving = importCert.isPending || updateCert.isPending;
  const closeCertificateEditor = () => {
    setCertificateEditor(null);
    setCertificateForm(EMPTY_ACME_CERTIFICATE_FORM);
    // Submitted key material must not outlive the editor in the mutation
    // cache (a mounted observer keeps `gcTime: 0` from clearing it).
    importCert.reset();
    updateCert.reset();
  };
  // The editor belongs to its save until the save settles: a Replace still
  // verifying or writing cannot be cancelled into a different editor (#801).
  const cancelCertificateEditor = () => {
    if (certificateSaving) return;
    closeCertificateEditor();
  };

  const runRowAction = async (key: string, action: () => Promise<void>) => {
    if (pendingKeysRef.current.has(key)) return;
    pendingKeysRef.current.add(key);
    setPendingKeys(new Set(pendingKeysRef.current));
    try {
      await action();
    } finally {
      pendingKeysRef.current.delete(key);
      setPendingKeys(new Set(pendingKeysRef.current));
    }
  };

  const openCertificateImport = () => {
    if (!canWrite.allowed) return;
    setCertificateForm(EMPTY_ACME_CERTIFICATE_FORM);
    setCertificateEditor({ mode: "import", target: null });
  };

  const openCertificateReplace = (target: AcmeCertificateRecord) => {
    if (!canWrite.allowed) return;
    setCertificateForm(acmeCertificateToForm(target));
    setCertificateEditor({ mode: "replace", target });
  };

  const saveCertificate = async () => {
    if (!canWrite.allowed) return;
    if (!certificateEditor) return;
    try {
      const data = {
        ...buildAcmeCertificateRequest(certificateForm),
        // Import never overwrites an existing record. Existing material must
        // be replaced through the explicit per-record Replace workflow.
        allow_overwrite: certificateEditor.mode === "replace",
      };
      if (certificateEditor.mode === "import") {
        await importCert.mutateAsync(data);
      } else if (certificateEditor.target) {
        // Judged against the row Replace was opened on (#801).
        await updateCert.mutateAsync({
          id: certificateEditor.target.id,
          data,
          basis: certificateEditor.target,
        });
      }
      toast(
        "success",
        certificateEditor.mode === "import"
          ? "ACME certificate imported"
          : "ACME certificate material replaced",
      );
      closeCertificateEditor();
    } catch (error) {
      if (error instanceof AcmeCertificateFormError) {
        toast("error", error.message);
        return;
      }
      if (error instanceof AcmeCertificateChangedError) {
        // The decision was made against a version that no longer exists:
        // close the editor so Replace is reopened on the refreshed row, and
        // drop the refused submission's key material from the mutation cache.
        toast(
          "error",
          "This certificate changed after you opened Replace, so nothing was written: replacing " +
            "it would have overwritten a newer update. Open Replace again from the refreshed list.",
        );
        closeCertificateEditor();
        return;
      }
      if (error instanceof GuardVerificationError) {
        toast("error", error.message);
        return;
      }
      if (error instanceof AcmeCertificateUnverifiableError) {
        toast("error", "Could not re-read the certificate before replacing it; nothing was sent. Try again.");
        return;
      }
      toast("error", await getApiErrorMessage(error, "Certificate save failed"));
    }
  };

  const visibleCertificates = certs?.data ?? [];
  const visibleOrders = orders?.data ?? [];
  // A terminal observation resolves an ambiguous finalization without replaying it.
  const orderIsUnknown = (order: AcmeOrder) =>
    latches.has(latchKeys.acmeFinalization(order.id)) && acmeOrderInProgress(order);

  const handleCreateOrder = async () => {
    if (!canWrite.allowed) return;
    const creationKey = latchKeys.acmeOrderCreation();
    if (getOutcomeLatches().has(creationKey) || isWriteInFlight(creationKey)) return;
    const domains = orderForm.domains
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean);
    if (domains.length === 0) {
      toast("error", "At least one domain is required");
      return;
    }
    // Foundry names the order, so a later read can prove this request created
    // it (and Edge refuses a second order with the same id).
    let orderId: string;
    try {
      orderId = correlationId();
    } catch {
      toast("error", "This browser cannot generate an ACME order id; the order was not sent.");
      return;
    }
    const release = beginWrite(creationKey);
    try {
      await createOrder.mutateAsync({
        id: orderId,
        domains,
        directory_url: orderForm.directory_url,
        ...(orderForm.contact.trim() && {
          contact: orderForm.contact
            .split(",")
            .map((c) => c.trim())
            .filter(Boolean)
            .map((c) => (c.startsWith("mailto:") ? c : `mailto:${c}`)),
        }),
        challenge_type: orderForm.challenge_type as "http01" | "tls_alpn01" | "dns01",
        terms_of_service_agreed: orderForm.terms_of_service_agreed,
      });
      toast("success", "ACME order created — challenges are being served");
      setOrderOpen(false);
      setOrderForm(EMPTY_ACME_ORDER_FORM);
    } catch (err) {
      if (err instanceof MutationOutcomeUnknownError) {
        latchOutcome({ kind: "acme_order_creation", message: err.message, orderId });
      }
      toast("error", await getApiErrorMessage(err, "Failed to create order"));
    } finally {
      release();
    }
  };

  return (
    <div className="space-y-6">
      {/* Certificates */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-text-primary">Certificates</h3>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!canWrite.allowed}
              onClick={openCertificateImport}
            >
              Import Certificate
            </Button>
            <Button size="sm" disabled={!canWrite.allowed} onClick={() => setOrderOpen(true)}>
              New ACME Order
            </Button>
          </div>
        </div>
        <Card padding="none" className="overflow-hidden">
          {certsLoading && (
            <div className="px-4 divide-y divide-border/50">
              {Array.from({ length: 2 }).map((_, i) => (
                <SkeletonRow key={i} />
              ))}
            </div>
          )}
          {certificatesQuery.isError && (
            <TlsReadNotice query={certificatesQuery} label="ACME certificates" />
          )}
          {!certsLoading && !certificatesQuery.isError && visibleCertificates.length === 0 && (
            <EmptyState
              title={(certs?.pagination.total ?? 0) > 0 ? "No results on this page" : "No ACME certificates"}
              description={(certs?.pagination.total ?? 0) > 0
                ? "Use Go to last page below to return to the available results."
                : "Create an order to obtain a certificate, or import issued material."}
            />
          )}
          {visibleCertificates.map((cert) => (
            <div key={cert.id} className="px-4 py-3 border-b border-border/50 last:border-b-0 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-text-primary">
                    {cert.domains.join(", ")}
                  </span>
                  {acmeStatusBadge(cert.status)}
                  {expiryBadge(cert.not_after)}
                </div>
                <Mono>{cert.source_uri}</Mono>
                {renewalUnknown(cert.id) && (
                  <p role="alert">
                    Renewal outcome unknown. Check orders and certificates before retrying;
                    Foundry named this renewal order {unknownRenewalOrder(cert.id)}.
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDetailId(cert.id)}
                >
                  View
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canWrite.allowed}
                  onClick={() => openCertificateReplace(cert)}
                >
                  Replace
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={
                    pendingKeys.has(`renew:${cert.id}`) ||
                    writesInFlight.has(latchKeys.acmeRenewal(cert.id))
                  }
                  disabled={renewalUnknown(cert.id) || !canWrite.allowed}
                  onClick={() =>
                    void runRowAction(`renew:${cert.id}`, async () => {
                      const renewalKey = latchKeys.acmeRenewal(cert.id);
                      if (getOutcomeLatches().has(renewalKey) || isWriteInFlight(renewalKey)) return;
                      // The renewal order is named here, as for a new order.
                      let orderId: string;
                      try {
                        orderId = `renew-${correlationId().replaceAll("-", "")}`;
                      } catch {
                        toast("error", "This browser cannot generate an ACME order id; the renewal was not sent.");
                        return;
                      }
                      const release = beginWrite(renewalKey);
                      try {
                        await renewCert.mutateAsync({
                          id: cert.id,
                          data: { id: orderId, terms_of_service_agreed: true },
                        });
                        toast("success", `Renewal order created for ${cert.domains.join(", ")}`);
                      } catch (err) {
                        if (err instanceof MutationOutcomeUnknownError) {
                          latchOutcome({ kind: "acme_renewal", certificateId: cert.id, orderId });
                        }
                        toast("error", await getApiErrorMessage(err, "Renewal failed"));
                      } finally {
                        release();
                      }
                    })
                  }
                >
                  Renew
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDeleteCertificateTarget(cert)}
                  disabled={pendingKeys.has(`delete-cert:${cert.id}`) || !canWrite.allowed}
                  aria-label={`Delete certificate for ${cert.domains.join(", ")}`}
                  title={`Delete certificate for ${cert.domains.join(", ")}`}
                >
                  <svg className="w-4 h-4 text-danger" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </Button>
              </div>
            </div>
          ))}
        </Card>
        {!certificatesQuery.isError && (certs?.pagination.total ?? 0) > 0 && (
          <PaginationControls
            offset={certificateOffset}
            limit={TLS_PAGE_SIZE}
            total={certs?.pagination.total ?? 0}
            onChange={({ offset }) => setCertificateOffset(offset)}
          />
        )}
      </div>

      {/* Orders */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-text-primary">Orders</h3>
        <Card padding="none" className="overflow-hidden">
          {ordersLoading && (
            <div className="px-4 divide-y divide-border/50">
              {Array.from({ length: 2 }).map((_, i) => (
                <SkeletonRow key={i} />
              ))}
            </div>
          )}
          {ordersQuery.isError && (
            <TlsReadNotice query={ordersQuery} label="ACME orders" />
          )}
          {!ordersLoading && !ordersQuery.isError && visibleOrders.length === 0 && (
            <EmptyState
              title={(orders?.pagination.total ?? 0) > 0 ? "No results on this page" : "No active orders"}
              description={(orders?.pagination.total ?? 0) > 0
                ? "Use Go to last page below to return to the available results."
                : "ACME orders and their pending challenges appear here."}
            />
          )}
          {visibleOrders.map((order) => (
            <div key={order.id} className="px-4 py-3 border-b border-border/50 last:border-b-0">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-text-primary">
                      {order.domains.join(", ")}
                    </span>
                    {acmeStatusBadge(order.status)}
                  </div>
                  <Mono>{order.id}</Mono>
                  {order.error && <p className="text-xs text-danger mt-1">{order.error}</p>}
                  {orderIsUnknown(order) && (
                    <p className="text-xs text-warning mt-1">
                      Finalization in progress / unknown. Re-check status; do not repeat finalization.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {(orderIsUnknown(order) ||
                    order.status === "ready" ||
                    order.status === "pending_challenges" ||
                    order.status === "processing") && (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={
                        pendingKeys.has(`finalize:${order.id}`) ||
                        writesInFlight.has(latchKeys.acmeFinalization(order.id))
                      }
                      // Only the Finalize rendering is a write. The same button
                      // reads `GET /admin/tls/acme/orders/{id}` for an unknown
                      // or processing order, which an operator may run.
                      disabled={
                        !canWrite.allowed &&
                        !orderIsUnknown(order) &&
                        order.status !== "processing"
                      }
                      onClick={() =>
                        void runRowAction(`finalize:${order.id}`, async () => {
                          try {
                            if (orderIsUnknown(order) || order.status === "processing") {
                              await queryClient.cancelQueries({ queryKey: ACME_ORDERS_PREFIX });
                              const observed = queryClient
                                .getQueriesData<AcmeOrderPage>({ queryKey: ACME_ORDERS_PREFIX })
                                .map(([key]) => [key, queryClient.getQueryState(key)?.dataUpdateCount] as const);
                              const checked = await getAcmeOrder(order.id);
                              // Do not let a collection request that captured an older
                              // status overwrite the accepted detail observation.
                              await queryClient.cancelQueries({ queryKey: ACME_ORDERS_PREFIX });
                              const pageChanged = ([key, count]: (typeof observed)[number]) =>
                                queryClient.getQueryState(key)?.dataUpdateCount !== count;
                              // A collection page holding this order completed during
                              // this read. It owns the current state; a late detail
                              // must not rewind it.
                              if (
                                observed.some(
                                  (entry) =>
                                    pageChanged(entry) &&
                                    queryClient
                                      .getQueryData<AcmeOrderPage>(entry[0])
                                      ?.data.some((candidate) => candidate.id === order.id),
                                )
                              ) return;
                              // Merge the detail into every cached page that still
                              // holds the observation it supersedes.
                              for (const entry of observed) {
                                if (pageChanged(entry)) continue;
                                queryClient.setQueryData<AcmeOrderPage>(entry[0], (previous) =>
                                  previous && {
                                    ...previous,
                                    data: previous.data.map((candidate) =>
                                      candidate.id === order.id ? checked : candidate,
                                    ),
                                  },
                                );
                              }
                              settleOutcomeLatches({ acmeOrders: [checked] });
                              toast("success", `Order status: ${checked.status}`);
                              return;
                            }
                            if (!canWrite.allowed) {
                              toast("error", canWrite.summary ?? "Finalizing is unavailable");
                              return;
                            }
                            const finalizationKey = latchKeys.acmeFinalization(order.id);
                            if (isWriteInFlight(finalizationKey)) return;
                            const release = beginWrite(finalizationKey);
                            try {
                              await finalizeOrder.mutateAsync({ id: order.id });
                              toast("success", `Order finalized for ${order.domains.join(", ")}`);
                            } catch (err) {
                              if (err instanceof AcmeFinalizationUnknownError) {
                                latchOutcome({ kind: "acme_finalization", orderId: order.id });
                              }
                              throw err;
                            } finally {
                              release();
                            }
                          } catch (err) {
                            toast("error", await getApiErrorMessage(err, "Finalize failed"));
                          }
                        })
                      }
                    >
                      {orderIsUnknown(order) || order.status === "processing"
                        ? "Re-check status"
                        : "Finalize"}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteOrderTarget(order)}
                    disabled={pendingKeys.has(`delete-order:${order.id}`) || !canWrite.allowed}
                    aria-label={`Delete ${order.status} order for ${order.domains.join(", ")}`}
                    title={`Delete ${order.status} order for ${order.domains.join(", ")}`}
                  >
                    <svg className="w-4 h-4 text-danger" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </Button>
                </div>
              </div>
              {/* DNS-01 challenge instructions */}
              {(order.dns01_challenges ?? []).map((ch) => (
                <div key={ch.token} className="mt-2 bg-code-bg border border-border rounded-lg p-3">
                  <p className="text-xs text-text-secondary">
                    Publish TXT record{" "}
                    <span className="font-mono text-text-primary">{ch.txt_record_name}</span> ={" "}
                    <span className="font-mono text-text-primary break-all">{ch.txt_value}</span>
                  </p>
                </div>
              ))}
            </div>
          ))}
        </Card>
        {!ordersQuery.isError && (orders?.pagination.total ?? 0) > 0 && (
          <PaginationControls
            offset={orderOffset}
            limit={TLS_PAGE_SIZE}
            total={orders?.pagination.total ?? 0}
            onChange={({ offset }) => setOrderOffset(offset)}
          />
        )}
      </div>

      {/* Accounts */}
      {accountsQuery.isError && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-text-primary">Accounts</h3>
          <Card padding="none" className="overflow-hidden">
            <TlsReadNotice query={accountsQuery} label="ACME accounts" />
          </Card>
        </div>
      )}
      {!accountsQuery.isError && (accounts?.pagination.total ?? 0) > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-text-primary">Accounts</h3>
          <Card padding="none" className="overflow-hidden">
            {(accounts?.data ?? []).map((account) => (
              <div key={account.account_id} className="px-4 py-3 border-b border-border/50 last:border-b-0 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <Mono>{account.account_id}</Mono>
                  <p className="text-xs text-text-muted mt-0.5">
                    {account.directory_url} · {account.order_count} orders ·{" "}
                    {account.certificate_count} certs
                  </p>
                </div>
                {account.has_persisted_credentials && (
                  <Badge variant="green">credentials stored</Badge>
                )}
              </div>
            ))}
          </Card>
          {(accounts?.pagination.total ?? 0) > 0 && (
            <PaginationControls
              offset={accountOffset}
              limit={TLS_PAGE_SIZE}
              total={accounts?.pagination.total ?? 0}
              onChange={({ offset: nextOffset }) => setAccountOffset(nextOffset)}
            />
          )}
        </div>
      )}

      {/* Import / replace certificate material. Private key bytes are kept
          only in this component state and cleared whenever the dialog closes. */}
      <Dialog
        open={!!certificateEditor}
        onOpenChange={(open) => !open && cancelCertificateEditor()}
      >
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogTitle>
            {certificateEditor?.mode === "replace"
              ? `Replace certificate ${certificateEditor.target?.id ?? ""}`
              : "Import ACME certificate"}
          </DialogTitle>
          <DialogDescription className="mt-2">
            This certificate store is fleet-global: replacing material can affect TLS
            listeners in every namespace. Private keys are sent only to Ferrum Edge,
            are never returned by its API, and are cleared from this form on close.
          </DialogDescription>
          <div className="space-y-4 mt-5">
            <div className="grid sm:grid-cols-2 gap-3">
              <Input
                label="Certificate ID"
                value={certificateForm.id}
                disabled={certificateEditor?.mode === "replace"}
                onChange={(event) =>
                  setCertificateForm((current) => ({ ...current, id: event.target.value }))
                }
                placeholder="Generated when omitted"
                autoComplete="off"
              />
              <Input
                label="Expiry warning days"
                type="number"
                min={0}
                step={1}
                value={certificateForm.expiryWarningDays}
                onChange={(event) =>
                  setCertificateForm((current) => ({
                    ...current,
                    expiryWarningDays: event.target.value,
                  }))
                }
              />
            </div>
            <Input
              label="Domains"
              value={certificateForm.domains}
              onChange={(event) =>
                setCertificateForm((current) => ({ ...current, domains: event.target.value }))
              }
              placeholder="example.com, www.example.com"
              helpText="Comma-separated DNS identifiers covered by the certificate"
              autoComplete="off"
            />
            <Input
              label="ACME directory URL"
              value={certificateForm.directoryUrl}
              onChange={(event) =>
                setCertificateForm((current) => ({ ...current, directoryUrl: event.target.value }))
              }
              autoComplete="off"
            />
            <div className="grid sm:grid-cols-2 gap-3">
              <Input
                label="Account ID / URL"
                value={certificateForm.accountId}
                onChange={(event) =>
                  setCertificateForm((current) => ({ ...current, accountId: event.target.value }))
                }
                autoComplete="off"
              />
              <Input
                label="Order URL"
                value={certificateForm.orderUrl}
                onChange={(event) =>
                  setCertificateForm((current) => ({ ...current, orderUrl: event.target.value }))
                }
                autoComplete="off"
              />
            </div>
            {(
              [
                ["Leaf certificate PEM", "certPem", certificateForm.certPem, 8],
                ["Private key PEM", "keyPem", certificateForm.keyPem, 8],
                ["Intermediate chain PEM (optional)", "chainPem", certificateForm.chainPem, 6],
              ] as const
            ).map(([label, key, value, rows]) => (
              <label key={key} className="flex flex-col gap-1.5">
                <span className="text-text-secondary text-sm font-medium">{label}</span>
                <textarea
                  value={value}
                  onChange={(event) =>
                    setCertificateForm((current) => ({
                      ...current,
                      [key]: event.target.value,
                    }))
                  }
                  rows={rows}
                  className="bg-code-bg border border-border rounded-lg px-3 py-2 text-text-primary text-xs font-mono focus:border-orange focus:ring-1 focus:ring-orange/30 resize-y"
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
            ))}
            <div className="flex flex-wrap gap-5">
              <label className="inline-flex items-center gap-2 text-sm text-text-secondary">
                <input
                  type="checkbox"
                  checked={certificateForm.allowExpired}
                  onChange={(event) =>
                    setCertificateForm((current) => ({
                      ...current,
                      allowExpired: event.target.checked,
                    }))
                  }
                  className="accent-orange"
                />
                Allow expired certificate
              </label>
            </div>
            {certificateEditor?.mode === "replace" && (
              <p className="text-xs text-warning">
                Ferrum never returns the existing private key. A complete new certificate,
                matching private key, and any required chain must be supplied for replacement.
              </p>
            )}
            {certificateEditor?.mode === "import" && (
              <p className="text-xs text-text-muted">
                Import cannot overwrite an existing certificate ID. Use the explicit
                Replace action on that record so the affected domains are visible.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" disabled={certificateSaving} onClick={cancelCertificateEditor}>
                Cancel
              </Button>
              <Button
                onClick={() => void saveCertificate()}
                loading={importCert.isPending || updateCert.isPending}
              >
                {certificateEditor?.mode === "replace" ? "Replace material" : "Import certificate"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(detailId)} onOpenChange={(open) => !open && setDetailId("")}>
        <DialogContent>
          <DialogTitle>ACME certificate detail</DialogTitle>
          {detailQuery.isLoading && <p className="mt-4 text-sm text-text-muted">Loading…</p>}
          {detailQuery.isError && (
            <p className="mt-4 text-sm text-danger">Certificate detail could not be loaded.</p>
          )}
          {detailQuery.data && (
            <div className="mt-4 space-y-2 text-sm text-text-secondary">
              <p><span className="text-text-muted">ID:</span> <span className="font-mono">{detailQuery.data.id}</span></p>
              <p><span className="text-text-muted">Domains:</span> {detailQuery.data.domains.join(", ")}</p>
              <p><span className="text-text-muted">Status:</span> {detailQuery.data.status}</p>
              <p><span className="text-text-muted">Directory:</span> <span className="font-mono break-all">{detailQuery.data.directory_url}</span></p>
              <p><span className="text-text-muted">Subject:</span> {detailQuery.data.subject ?? "—"}</p>
              <p><span className="text-text-muted">Issuer:</span> {detailQuery.data.issuer ?? "—"}</p>
              <p><span className="text-text-muted">Valid:</span> {formatDateTime(detailQuery.data.not_before)} – {formatDateTime(detailQuery.data.not_after)}</p>
              <p><span className="text-text-muted">Fingerprint:</span> <span className="font-mono break-all">{detailQuery.data.fingerprint_sha256 ?? "—"}</span></p>
              <p className="text-xs text-text-muted">
                Private-key material is intentionally absent from all detail responses.
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleteCertificateTarget}
        onOpenChange={(open) => !open && setDeleteCertificateTarget(null)}
        title={`Delete certificate for ${deleteCertificateTarget?.domains.join(", ") ?? "these domains"}?`}
        description={`This permanently removes fleet-global certificate record "${deleteCertificateTarget?.id ?? ""}" and may affect TLS listeners in every namespace. TLS configurations that reference it prevent deletion with 409; Foundry will preserve the row and show that server error.`}
        confirmLabel="Delete Certificate"
        loading={Boolean(
          deleteCertificateTarget &&
            pendingKeys.has(`delete-cert:${deleteCertificateTarget.id}`),
        )}
        onConfirm={() => {
          if (!deleteCertificateTarget || !canWrite.allowed) return;
          const target = deleteCertificateTarget;
          void runRowAction(`delete-cert:${target.id}`, async () => {
            try {
              // Judged against the row this confirmation shows (#801).
              await deleteCert.mutateAsync({ id: target.id, basis: target });
              toast("success", `Certificate ${target.id} deleted`);
              setDeleteCertificateTarget(null);
            } catch (error) {
              if (error instanceof AcmeCertificateChangedError) {
                toast("error", STALE_TLS_DELETE_MESSAGE);
                setDeleteCertificateTarget(null);
                return;
              }
              if (error instanceof GuardVerificationError) {
                toast("error", error.message);
                return;
              }
              if (error instanceof AcmeCertificateUnverifiableError) {
                toast("error", "Could not re-read the certificate before deleting; nothing was deleted. Try again.");
                return;
              }
              toast(
                "error",
                await getApiErrorMessage(
                  error,
                  "Delete failed; remove certificate references before retrying",
                ),
              );
            }
          });
        }}
      />

      <ConfirmDialog
        open={!!deleteOrderTarget}
        onOpenChange={(open) => !open && setDeleteOrderTarget(null)}
        title={`Delete ${deleteOrderTarget?.status.replace(UNDERSCORES_PATTERN, " ") ?? "ACME"} order?`}
        description={`Fleet-global order "${deleteOrderTarget?.id ?? ""}" covers ${deleteOrderTarget?.domains.join(", ") ?? "the selected domains"}. Deleting an active order cancels/removes the challenge workflow for every namespace and cannot be undone.`}
        confirmLabel="Delete Order"
        loading={Boolean(
          deleteOrderTarget && pendingKeys.has(`delete-order:${deleteOrderTarget.id}`),
        )}
        onConfirm={() => {
          if (!deleteOrderTarget || !canWrite.allowed) return;
          const target = deleteOrderTarget;
          void runRowAction(`delete-order:${target.id}`, async () => {
            try {
              await deleteOrder.mutateAsync(target.id);
              toast("success", `Order ${target.id} deleted`);
              setDeleteOrderTarget(null);
            } catch (error) {
              toast("error", await getApiErrorMessage(error, "Order delete failed"));
            }
          });
        }}
      />

      {/* New order dialog */}
      <Dialog
        open={orderOpen}
        onOpenChange={(open) => {
          setOrderOpen(open);
          if (!open) setOrderForm(EMPTY_ACME_ORDER_FORM);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogTitle>New ACME Order</DialogTitle>
          {unknownCreation && <p role="alert">{unknownCreation}</p>}
          <DialogDescription className="mt-2">
            ACME orders and issued certificate material are fleet-global and can be used
            by TLS listeners in every namespace.
          </DialogDescription>
          <div className="space-y-4 mt-4">
          <Input
            label="Domains"
            value={orderForm.domains}
            onChange={(e) => setOrderForm((f) => ({ ...f, domains: e.target.value }))}
            placeholder="example.com, www.example.com"
            helpText="Comma-separated domain names"
          />
          <Input
            label="Directory URL"
            value={orderForm.directory_url}
            onChange={(e) => setOrderForm((f) => ({ ...f, directory_url: e.target.value }))}
          />
          <Input
            label="Contact"
            value={orderForm.contact}
            onChange={(e) => setOrderForm((f) => ({ ...f, contact: e.target.value }))}
            placeholder="ops@example.com"
          />
          <Select
            label="Challenge Type"
            value={orderForm.challenge_type}
            onValueChange={(v) => setOrderForm((f) => ({ ...f, challenge_type: v }))}
            options={[
              { value: "http01", label: "HTTP-01 (served automatically)" },
              { value: "tls_alpn01", label: "TLS-ALPN-01 (served in-band)" },
              { value: "dns01", label: "DNS-01 (manual TXT record)" },
            ]}
          />
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={orderForm.terms_of_service_agreed}
              onChange={(e) =>
                setOrderForm((f) => ({ ...f, terms_of_service_agreed: e.target.checked }))
              }
              className="w-4 h-4 rounded border-border bg-bg-input accent-orange cursor-pointer"
            />
            <span className="text-sm text-text-secondary">
              Agree to the CA's terms of service
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              onClick={() => {
                setOrderOpen(false);
                setOrderForm(EMPTY_ACME_ORDER_FORM);
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={handleCreateOrder}
              loading={creationInFlight}
              disabled={Boolean(unknownCreation) || creationInFlight}
            >
              Create Order
            </Button>
          </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Validate tab                                                       */
/* ------------------------------------------------------------------ */

/** The validate request keys this tab actually renders a textarea for. */
const VALIDATE_FIELDS = [
  { key: "cert_pem", label: "Certificate (PEM)" },
  { key: "key_pem", label: "Private Key (PEM)" },
  { key: "ca_bundle_pem", label: "CA Bundle (PEM)" },
  { key: "crl_pem", label: "CRL (PEM)" },
] as const satisfies readonly { key: keyof TlsValidateRequest; label: string }[];

function ValidateTab() {
  const formId = useId();
  const { toast } = useToast();
  const validateMaterial = useValidateTlsMaterial();
  const { capabilities } = useCapabilities();
  const canValidate = capabilities.operationalActions;
  const [values, setValues] = useState<Record<string, string>>({});
  const [allowExpired, setAllowExpired] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ valid: boolean; validated: Record<string, unknown> } | null>(null);

  const clearFieldError = (key: string) => {
    setFieldErrors((errors) => clearTlsFieldError(errors, key));
  };

  const setField = (key: string, value: string) => {
    setValues((current) => ({ ...current, [key]: value }));
    clearFieldError(key);
  };

  const handleValidate = async () => {
    if (!canValidate.allowed) return;
    setResult(null);
    setFieldErrors({});
    const request: TlsValidateRequest = {};
    // An empty PEM string is supplied material to the gateway, not an omitted
    // field. Preserve populated PEM bytes, but omit blank optional controls.
    for (const field of VALIDATE_FIELDS) {
      if (values[field.key]?.trim()) request[field.key] = values[field.key];
    }
    if (allowExpired) request.allow_expired = true;
    const warningDays = values.cert_expiry_warning_days?.trim();
    if (warningDays) {
      const threshold = Number(warningDays);
      if (!Number.isSafeInteger(threshold) || threshold < 0) {
        setFieldErrors({
          cert_expiry_warning_days: "Enter a non-negative whole number of days within the supported range.",
        });
        return;
      }
      request.cert_expiry_warning_days = threshold;
    }
    try {
      setResult(await validateMaterial.mutateAsync(request));
    } catch (err) {
      // A 400 here names the request key it rejected, so the message belongs
      // under that control rather than in a toast quoting the request URL.
      const detail = await getApiErrorDetail(err);
      const fieldError = parseFieldError(detail, TLS_VALIDATE_FIELDS);
      if (fieldError) {
        setFieldErrors(
          Object.fromEntries(
            (fieldError.fields ?? [fieldError.field]).map((field) => [field, fieldError.message]),
          ),
        );
        return;
      }
      toast("error", detail || "Could not validate this material");
    }
  };

  return (
    <div className="space-y-4 max-w-3xl">
      <p className="text-text-muted text-sm">
        Validate PEM material without persisting anything — cert/key match, chain
        integrity, certificate expiry, and CRL validity windows are checked by the
        gateway. Supply a certificate with its private key, a CA bundle, a CRL
        bundle, or a combination. Leave unused fields blank.
      </p>
      {VALIDATE_FIELDS.map((field) => (
        <div key={field.key} className="flex flex-col gap-1.5">
          <label htmlFor={`${formId}-${field.key}`} className="text-text-secondary text-sm font-medium">
            {field.label}
          </label>
          <textarea
            id={`${formId}-${field.key}`}
            value={values[field.key] ?? ""}
            onChange={(e) => setField(field.key, e.target.value)}
            rows={5}
            className={`bg-code-bg border rounded-lg px-3 py-2 text-text-primary text-xs font-mono placeholder:text-text-muted resize-y ${fieldErrors[field.key] ? "border-danger focus:border-danger focus:ring-1 focus:ring-danger/30" : "border-border focus:border-orange focus:ring-1 focus:ring-orange/30"}`}
            spellCheck={false}
            aria-invalid={fieldErrors[field.key] ? true : undefined}
            aria-describedby={fieldErrors[field.key] ? `${formId}-${field.key}-error` : undefined}
          />
          {fieldErrors[field.key] && (
            <p id={`${formId}-${field.key}-error`} className="text-danger text-xs">{fieldErrors[field.key]}</p>
          )}
        </div>
      ))}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${formId}-allow-expired`} className="flex items-center gap-2 text-sm text-text-secondary">
          <input
            id={`${formId}-allow-expired`}
            type="checkbox"
            checked={allowExpired}
            onChange={(e) => {
              setAllowExpired(e.target.checked);
              clearFieldError("allow_expired");
            }}
            aria-invalid={fieldErrors.allow_expired ? true : undefined}
            aria-describedby={`${formId}-allow-expired-help${fieldErrors.allow_expired ? ` ${formId}-allow-expired-error` : ""}`}
          />
          Allow expired certificates
        </label>
        <p id={`${formId}-allow-expired-help`} className="text-text-muted text-xs">
          Off by default. Skips certificate notBefore/notAfter checks, including
          CA certificates. CRL checks always apply: future thisUpdate, missing
          nextUpdate, or reached nextUpdate rejects the entire CRL bundle.
        </p>
        {fieldErrors.allow_expired && (
          <p id={`${formId}-allow-expired-error`} className="text-danger text-xs">{fieldErrors.allow_expired}</p>
        )}
      </div>
      <Input
        label="Certificate expiry warning (days)"
        type="number"
        min={0}
        max={Number.MAX_SAFE_INTEGER}
        step={1}
        placeholder="30"
        value={values.cert_expiry_warning_days ?? ""}
        onChange={(e) => setField("cert_expiry_warning_days", e.target.value)}
        helpText="Optional non-negative whole number. Leave blank for the gateway default of 30 days."
        error={fieldErrors.cert_expiry_warning_days}
      />
      <Button
        loading={validateMaterial.isPending}
        disabled={!canValidate.allowed}
        onClick={handleValidate}
      >
        Validate
      </Button>
      {result && (
        <Card>
          <div className="flex items-center gap-3 mb-2">
            <Badge variant={result.valid ? "green" : "red"} className="px-3 py-1">
              {result.valid ? "VALID" : "INVALID"}
            </Badge>
          </div>
          <p className="text-sm text-text-secondary mb-2">Gateway validation details</p>
          <pre className="text-xs font-mono text-text-secondary bg-code-bg rounded-lg p-3 overflow-x-auto">
            {JSON.stringify(result.validated, null, 2)}
          </pre>
        </Card>
      )}
    </div>
  );
}

/* ================================================================== */
/*  TlsPage                                                            */
/* ================================================================== */

const TLS_TABS: readonly string[] = [
  "inventory",
  ...MANAGED_TABS.map((tab) => tab.collection),
  "acme",
  "events",
  "validate",
];

export default function TlsPage() {
  // Every `/admin/tls/*` route, reads and validation included, is refused to a
  // session holding namespace grants, so such a session never gets the tabs.
  return (
    <FleetViewGate view="tls" title="TLS Management">
      <TlsWorkspace />
    </FleetViewGate>
  );
}

function TlsWorkspace() {
  const { capabilities } = useCapabilities();
  // Inventory and Events each page through the route's one `offset` and
  // `limit`. The active tab lives in the URL beside them so a switch drops
  // both in the same navigation: the newly opened list starts at its first
  // page and its own page size instead of the other list's.
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const activeTab =
    typeof search.tab === "string" && TLS_TABS.includes(search.tab) ? search.tab : "inventory";
  const selectTab = (next: string) => {
    void navigate({
      search: ({
        offset: _offset,
        limit: _limit,
        outcome: _outcome,
        ...previous
      }: Record<string, unknown>) => ({
        ...previous,
        tab: next,
      }),
      replace: true,
    } as never);
  };
  return (
    <div className="space-y-6">
      <PageHeader
        title="TLS Management"
        description="Inventory, managed certificate stores, ACME automation, rotation, and validation for every TLS surface of the gateway."
      />

      <div
        role="note"
        className="rounded-lg border border-warning/40 bg-warning/5 px-4 py-3"
      >
        <p className="text-sm font-semibold text-warning">Fleet-global TLS surface</p>
        <p className="text-xs text-text-secondary mt-1">
          Ferrum does not namespace-filter TLS inventory, managed material, ACME,
          rotation, or validation. The namespace selector does not scope these operations;
          mutations can affect every namespace and are audited under the canonical
          <span className="font-mono"> ferrum </span>namespace.
        </p>
      </div>

      <CapabilityNotice verdict={capabilities.tlsMaterial} />
      {/* A role denial of rotation is the operational-actions notice below. */}
      <CapabilityNotice verdict={capabilities.operationalActions} />

      <Tabs value={activeTab} onValueChange={selectTab}>
        <TabsList>
          <TabsTrigger value="inventory">Inventory</TabsTrigger>
          {MANAGED_TABS.map((tab) => (
            <TabsTrigger key={tab.collection} value={tab.collection}>
              {tab.title}
            </TabsTrigger>
          ))}
          <TabsTrigger value="acme">ACME</TabsTrigger>
          <TabsTrigger value="events">Events</TabsTrigger>
          <TabsTrigger value="validate">Validate</TabsTrigger>
        </TabsList>

        <TabsContent value="inventory">
          <InventoryTab />
        </TabsContent>
        {MANAGED_TABS.map((tab) => (
          <TabsContent key={tab.collection} value={tab.collection}>
            <ManagedRecordsTab config={tab} />
          </TabsContent>
        ))}
        <TabsContent value="acme">
          <AcmeTab />
        </TabsContent>
        <TabsContent value="events">
          <EventsTab />
        </TabsContent>
        <TabsContent value="validate">
          <ValidateTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
