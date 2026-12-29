/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – guided plugin configuration fields                */
/* ------------------------------------------------------------------ */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import {
  fieldPath,
  guidedConfigWarnings,
  readGuidedConfig,
  validateGuidedConfig,
  writeGuidedConfig,
  type FieldIssue,
  type FieldState,
  type GuidedValues,
  type JsonObject,
} from "@/lib/pluginGuidedConfig";
import { isRedactionPlaceholder } from "@/api/maskedSecrets";
import type { GatewayRole } from "@/lib/capabilities";
import type { GuidedField, GuidedSection, PluginGuidedSchema } from "@/lib/pluginSchemas";

const NON_ALPHANUMERIC_PATTERN = /[^a-zA-Z0-9]/g;

type SecretStatus = "stored" | "masked" | "new";

function readOriginalFieldValue(root: JsonObject, path: string, key: string): unknown {
  let current: unknown = root;
  if (path) {
    for (const segment of path.split(".")) {
      if (Array.isArray(current)) {
        const index = Number(segment);
        current = Number.isInteger(index) ? current[index] : undefined;
      } else if (current && typeof current === "object") {
        current = (current as Record<string, unknown>)[segment];
      } else {
        return undefined;
      }
      if (current === undefined) return undefined;
    }
  }
  if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
  return (current as Record<string, unknown>)[key];
}

export interface PluginGuidedConfigProps {
  schema: PluginGuidedSchema;
  /**
   * The configuration as parsed when this view opened; never modified. Later
   * values are ignored, since they are this view's own edits. A caller that
   * changes the configuration another way remounts the view.
   */
  config: JsonObject;
  /** Every guided edit, as the whole configuration's JSON. */
  onChange: (nextConfigJson: string) => void;
  onIssuesChange: (issues: FieldIssue[]) => void;
  readOnly?: boolean;
  /** Session role: decides whether a seeded `[REDACTED]` secret is masked or stored literally. */
  role?: GatewayRole | null;
}

/**
 * Labelled controls for the fields a plugin's schema describes.
 *
 * The JSON string stays the single source of truth for submission: every edit
 * here is written straight back through `writeGuidedConfig`, which copies the
 * original configuration and touches only the modelled keys. A field the
 * operator has not set stays absent — omission is a value to the gateway's
 * full-replacement admission, and the control says what omitting it means
 * rather than quietly materialising a default.
 */
export function PluginGuidedConfig({
  schema,
  config,
  onChange,
  onIssuesChange,
  readOnly = false,
  role,
}: PluginGuidedConfigProps) {
  // The configuration as it was when this view opened. Unmodelled keys are
  // carried from here, so a guided edit can never strip one.
  const originalRef = useRef<JsonObject>(config);
  // The field values and the configuration they write, so an edit is written
  // once and the result both validated and serialized.
  const [draft, setDraft] = useState<{ values: GuidedValues; written: JsonObject }>(() => {
    const seeded = readGuidedConfig(schema, config);
    return { values: seeded, written: writeGuidedConfig(schema, config, seeded, seeded) };
  });
  const { values } = draft;
  const seededRef = useRef<GuidedValues>(values);

  const issues = useMemo(
    () => validateGuidedConfig(schema, draft.values, draft.written, seededRef.current),
    [schema, draft],
  );
  const warnings = useMemo(() => guidedConfigWarnings(schema, draft.written), [schema, draft]);

  const reportRef = useRef(onIssuesChange);
  reportRef.current = onIssuesChange;
  useEffect(() => {
    reportRef.current(issues);
  }, [issues]);

  const update = (path: string, next: FieldState) => {
    if (readOnly) return;
    const nextValues = { ...values, [path]: next };
    const written = writeGuidedConfig(schema, originalRef.current, nextValues, seededRef.current);
    setDraft({ values: nextValues, written });
    onChange(JSON.stringify(written, null, 2));
  };

  const issueFor = (path: string) => issues.find((issue) => issue.path === path)?.message;
  const warningFor = (path: string) => warnings.find((warning) => warning.path === path)?.message;
  const secretStatusFor = (section: GuidedSection, field: GuidedField, path: string): SecretStatus | undefined => {
    if (!field.secret) return undefined;
    if (!seededRef.current[path]?.present) return "new";
    const raw = readOriginalFieldValue(originalRef.current, section.path, field.key);
    return role !== "admin" && isRedactionPlaceholder(raw) ? "masked" : "stored";
  };

  return (
    <div className="space-y-6">
      {schema.sections.map((section) => (
        <SectionFields
          key={`${section.title}:${section.path}`}
          section={section}
          values={values}
          readOnly={readOnly}
          issueFor={issueFor}
          warningFor={warningFor}
          secretStatusFor={secretStatusFor}
          onUpdate={update}
        />
      ))}
    </div>
  );
}

function SectionFields({
  section,
  values,
  readOnly,
  issueFor,
  warningFor,
  secretStatusFor,
  onUpdate,
}: {
  section: GuidedSection;
  values: GuidedValues;
  readOnly: boolean;
  issueFor: (path: string) => string | undefined;
  warningFor: (path: string) => string | undefined;
  secretStatusFor: (section: GuidedSection, field: GuidedField, path: string) => SecretStatus | undefined;
  onUpdate: (path: string, next: FieldState) => void;
}) {
  return (
    <section>
      <h4 className="text-sm font-semibold text-text-primary">{section.title}</h4>
      {section.description && (
        <p className="text-xs text-text-muted mt-1">{section.description}</p>
      )}
      <div className="mt-3 space-y-5">
        {section.fields.map((field) => {
          const path = fieldPath(section, field);
          const state = values[path];
          if (!state) return null;
          return (
            <FieldControl
              key={path}
              field={field}
              path={path}
              state={state}
              readOnly={readOnly}
              error={issueFor(path)}
              warning={warningFor(path)}
              secretStatus={secretStatusFor(section, field, path)}
              onUpdate={onUpdate}
            />
          );
        })}
      </div>
    </section>
  );
}

/**
 * The text an enum field takes when the operator opts it in. A value the
 * control offers is kept; otherwise the documented omission default, else the
 * first offered value.
 */
function enumOptInText(field: GuidedField, text: string): string {
  const allowed = (field.enumValues ?? []).map((option) => option.value);
  if (allowed.includes(text)) return text;
  if (field.omissionMeans !== undefined && allowed.includes(field.omissionMeans)) {
    return field.omissionMeans;
  }
  return allowed[0] ?? text;
}

function FieldControl({
  field,
  path,
  state,
  readOnly,
  error,
  warning,
  secretStatus,
  onUpdate,
}: {
  field: GuidedField;
  path: string;
  state: FieldState;
  readOnly: boolean;
  error?: string;
  warning?: string;
  secretStatus?: SecretStatus;
  onUpdate: (path: string, next: FieldState) => void;
}) {
  const controlId = `guided-${path.replace(NON_ALPHANUMERIC_PATTERN, "-")}`;
  const errorId = `${controlId}-error`;
  const warningId = `${controlId}-warning`;
  const labelId = `${controlId}-label`;
  const noteId = `${controlId}-note`;
  const describedBy = [
    error ? errorId : null,
    warning ? warningId : null,
    field.prerequisite ? noteId : null,
  ]
    .filter(Boolean)
    .join(" ");

  const setPresence = (present: boolean) =>
    onUpdate(path, {
      ...state,
      present,
      explicitNull: false,
      checked: present ? state.checked ?? false : state.checked,
      // An enum opted in from omission starts at the value omission already
      // means, so the control shows a choice the gateway accepts. Empty text
      // would read as an unmodelled spelling and drop the form into raw JSON
      // with a value Edge refuses (#803).
      ...(present && field.kind === "enum" ? { text: enumOptInText(field, state.text) } : {}),
    });

  let control: ReactNode;
  if (!state.present) {
    control = (
      <p className="text-sm text-text-muted">
        Not set
        {field.omissionMeans ? (
          <>
            {" "}
            &mdash; the gateway uses{" "}
            <span className="text-text-secondary">{field.omissionMeans}</span>
          </>
        ) : null}
      </p>
    );
  } else if (field.kind === "boolean") {
    control = (
      <label className="inline-flex items-center gap-2 cursor-pointer select-none has-[:disabled]:cursor-not-allowed">
        <input
          id={controlId}
          type="checkbox"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          disabled={readOnly}
          checked={state.checked === true}
          onChange={(event) =>
            onUpdate(path, {
              ...state,
              text: String(event.target.checked),
              explicitNull: false,
              checked: event.target.checked,
            })
          }
          className="w-4 h-4 rounded border-border bg-bg-input text-orange accent-orange cursor-pointer disabled:opacity-60"
        />
        <span className="text-sm text-text-secondary">
          {state.checked === true ? "Enabled" : "Disabled"}
        </span>
      </label>
    );
  } else if (field.kind === "enum") {
    control = (
      <Select
        value={state.text}
        onValueChange={(value) => onUpdate(path, { ...state, text: value, explicitNull: false })}
        options={(field.enumValues ?? []).map((option) => ({
          value: option.value,
          label: option.label,
        }))}
        placeholder="Select…"
        disabled={readOnly}
        aria-labelledby={labelId}
      />
    );
  } else if (field.kind === "stringList") {
    control = (
      <textarea
        id={controlId}
        aria-label={field.label}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        disabled={readOnly}
        value={state.text}
        onChange={(event) =>
          onUpdate(path, { ...state, text: event.target.value, explicitNull: false })
        }
        rows={Math.min(8, Math.max(3, state.text.split("\n").length + 1))}
        spellCheck={false}
        className={`w-full bg-bg-input border rounded-lg px-3 py-2 text-text-primary text-sm font-mono resize-y disabled:opacity-60 ${
          error
            ? "border-danger focus:border-danger focus:ring-1 focus:ring-danger/30"
            : "border-border focus:border-orange focus:ring-1 focus:ring-orange/30"
        }`}
      />
    );
  } else {
    control = (
      <Input
        id={controlId}
        type={field.kind === "integer" ? "number" : "text"}
        aria-label={field.label}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        disabled={readOnly}
        value={state.text}
        onChange={(event) =>
          onUpdate(path, { ...state, text: event.target.value, explicitNull: false })
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <label
          id={labelId}
          htmlFor={field.kind === "enum" ? undefined : controlId}
          className="text-text-secondary text-sm font-medium"
        >
          {field.label}
          {field.required && <span className="text-danger ml-1">*</span>}
        </label>
        {!field.required && !readOnly && (
          <button
            type="button"
            onClick={() => setPresence(!state.present)}
            className="text-xs text-orange hover:text-orange-light transition-colors"
          >
            {state.present ? "Omit this field" : "Set a value"}
          </button>
        )}
      </div>

      {control}

      <p className="text-text-muted text-xs">{field.description}</p>

      {field.kind === "stringList" && state.present && (
        <p className="text-text-muted text-xs">One entry per line.</p>
      )}

      {field.secret && state.present && (
        <p className="text-text-muted text-xs">
          {secretStatus === "masked"
            ? readOnly
              ? "Hidden from your role and not displayed here."
              : "Hidden from your role. Enter a new value to replace it, or omit this field to clear the stored secret."
            : secretStatus === "stored"
              ? "Stored on the gateway and never displayed here. Leave blank to keep the existing value; type a new one to replace it."
              : "Never displayed after saving. Enter a value, or omit this field to leave it unset."}
        </p>
      )}

      {field.prerequisite && (
        <p id={noteId} className="text-warning text-xs">
          Deployment prerequisite (Foundry cannot confirm it): {field.prerequisite}
        </p>
      )}

      {warning && (
        <p id={warningId} role="status" className="text-warning text-xs">
          {warning}
        </p>
      )}

      {error && (
        <p id={errorId} role="alert" className="text-danger text-xs">
          {error}
        </p>
      )}
    </div>
  );
}
