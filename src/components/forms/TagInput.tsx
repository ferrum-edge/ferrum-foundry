/* ------------------------------------------------------------------ */
/*  Ferrum Foundry – free-text tag list input                          */
/* ------------------------------------------------------------------ */

import { useId, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { Badge, type BadgeProps } from "@/components/ui/Badge";
import { parseCommaList, type StatusCodeListResult } from "@/lib/formDrafts";

export interface TagInputProps {
  label?: string;
  values: (string | number)[];
  onChange: (values: (string | number)[]) => void;
  placeholder?: string;
  helpText?: string;
  /**
   * Read the typed text as numbers. Text it refuses adds nothing and stays in
   * the field with the error, so a mistyped entry is never dropped.
   */
  parseNumbers?: (text: string) => StatusCodeListResult;
  /**
   * The text not added yet, for a form that must check it before saving. Pass
   * both; without them the field keeps its own text.
   */
  draft?: string;
  onDraftChange?: (draft: string) => void;
  /** The form's own error for this field. */
  error?: string;
  variant?: BadgeProps["variant"];
}

/**
 * Type and press Enter (or a comma) to add a tag; Backspace on an empty
 * field removes the last one. The label names the text field and each
 * remove button names its tag, so both are reachable by assistive tech.
 */
export function TagInput({
  label,
  values,
  onChange,
  placeholder = "Type and press Enter",
  helpText,
  parseNumbers,
  draft,
  onDraftChange,
  error,
  variant = "default",
}: TagInputProps) {
  const [ownDraft, setOwnDraft] = useState("");
  const [draftError, setDraftError] = useState<string>();
  const input = draft ?? ownDraft;
  const shownError = draftError ?? error;
  const inputId = useId();
  const helpId = useId();

  const setInput = (text: string) => {
    setDraftError(undefined);
    setOwnDraft(text);
    onDraftChange?.(text);
  };

  /** Add what is typed. False when it was refused, which leaves it in the field. */
  const commitInput = (): boolean => {
    let entries: (string | number)[];
    if (parseNumbers) {
      const parsed = parseNumbers(input);
      if (!parsed.ok) {
        setDraftError(parsed.error);
        return false;
      }
      entries = parsed.codes;
    } else {
      entries = parseCommaList(input);
    }
    const newValues = [...new Set(entries)].filter((v) => !values.includes(v));
    if (newValues.length > 0) {
      onChange([...values, ...newValues]);
    }
    setInput("");
    return true;
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    setInput(text);
    // A comma is typed only after text that was refused: keep saying why.
    if (parseNumbers && (e.nativeEvent as InputEvent).data === ",") {
      const parsed = parseNumbers(text);
      if (!parsed.ok) setDraftError(parsed.error);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      // A comma after refused text goes into the field. Swallowing it would
      // join that text to the next entry: `0,502` would become `0502`.
      const added = commitInput();
      if (added || e.key === "Enter") e.preventDefault();
    }
    if (e.key === "Backspace" && input === "" && values.length > 0) {
      onChange(values.slice(0, -1));
    }
  };

  const handleBlur = () => {
    if (input.trim()) commitInput();
  };

  const removeTag = (index: number) => {
    onChange(values.filter((_, i) => i !== index));
  };

  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <label htmlFor={inputId} className="text-text-secondary text-sm font-medium">
          {label}
        </label>
      )}
      <div
        className={`flex flex-wrap gap-1.5 bg-bg-input border rounded-lg px-3 py-2 focus-within:ring-1 transition-colors duration-150 ${
          shownError
            ? "border-danger focus-within:border-danger focus-within:ring-danger/30"
            : "border-border focus-within:border-orange focus-within:ring-orange/30"
        }`}
      >
        {values.map((v, i) => (
          <Badge key={`${v}-${i}`} variant={variant}>
            <span className="flex items-center gap-1">
              {String(v)}
              <button
                type="button"
                onClick={() => removeTag(i)}
                aria-label={`Remove ${String(v)}`}
                className="text-text-muted hover:text-text-primary cursor-pointer"
              >
                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </span>
          </Badge>
        ))}
        <input
          id={inputId}
          type="text"
          value={input}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          placeholder={values.length === 0 ? placeholder : ""}
          aria-invalid={shownError ? true : undefined}
          aria-describedby={shownError || helpText ? helpId : undefined}
          className="bg-transparent text-text-primary text-sm outline-none flex-1 min-w-[80px] placeholder:text-text-muted"
        />
      </div>
      {shownError ? (
        <p id={helpId} className="text-danger text-xs">{shownError}</p>
      ) : (
        helpText && <p id={helpId} className="text-text-muted text-xs">{helpText}</p>
      )}
    </div>
  );
}
