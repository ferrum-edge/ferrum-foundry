import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseStatusCodeList } from "@/lib/formDrafts";
import { blurField, clearText, inputByLabel, pressKeys } from "@/test/fields";
import { CollapsibleSection } from "./CollapsibleSection";
import { TagInput } from "./TagInput";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let current: (string | number)[];

function Harness({ initial, numeric = false }: { initial: (string | number)[]; numeric?: boolean }) {
  const [values, setValues] = useState(initial);
  current = values;
  return <TagInput label="Hosts" values={values} onChange={setValues} parseNumbers={numeric ? parseStatusCodeList : undefined} helpText="One per entry" />;
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function type(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
}

describe("TagInput", () => {
  it("labels its field and names each remove button", async () => {
    await act(async () => root.render(<Harness initial={["api.example.com"]} />));
    const field = inputByLabel(host, "Hosts");
    expect(field.getAttribute("aria-describedby")).toBeTruthy();
    const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove api.example.com"]');
    expect(remove).not.toBeNull();
    await act(async () => remove!.click());
    expect(current).toEqual([]);
  });

  it("adds comma-separated entries once, as text or as numbers", async () => {
    await act(async () => root.render(<Harness initial={["a.test"]} />));
    await type(inputByLabel(host, "Hosts"), "b.test, a.test, b.test");
    expect(current).toEqual(["a.test", "b.test"]);
    expect(inputByLabel(host, "Hosts").value).toBe("");
    await act(async () => root.render(<Harness key="numbers" initial={[500]} numeric />));
    await type(inputByLabel(host, "Hosts"), "502, 500, 502, 503");
    expect(current).toEqual([500, 502, 503]);
  });

  it("keeps the comma typed after a refused number, so entries never join (#870)", async () => {
    await act(async () => root.render(<Harness initial={[]} numeric />));
    const field = inputByLabel(host, "Hosts");
    await pressKeys(field, "0,");
    expect(field.value).toBe("0,");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(host.textContent).toContain('"0" is not an HTTP status code');
    await pressKeys(field, "502,503");
    expect(field.value).toBe("0,502,503");
    await blurField(field);
    expect(field.value).toBe("0,502,503");
    expect(host.textContent).toContain('"0" is not an HTTP status code');
    expect(current).toEqual([]);

    await clearText(field);
    await pressKeys(field, "502,503");
    expect(current).toEqual([502]);
    expect(field.value).toBe("503");
    await blurField(field);
    expect(current).toEqual([502, 503]);
    expect(field.value).toBe("");
  });

  it("keeps refused numbers in the field with the bad entry named, and adds none (#870)", async () => {
    await act(async () => root.render(<Harness initial={[500]} numeric />));
    const field = inputByLabel(host, "Hosts");
    await type(field, "502, 5O4, 503");
    expect(current).toEqual([500]);
    expect(field.value).toBe("502, 5O4, 503");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(field.getAttribute("aria-describedby")!)?.textContent)
      .toContain('"5O4" is not an HTTP status code');
    await type(field, "502, 504, 503");
    expect(current).toEqual([500, 502, 504, 503]);
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(host.textContent).toContain("One per entry");
  });
});

describe("CollapsibleSection", () => {
  it("exposes its expanded state on the toggle", async () => {
    await act(async () => root.render(<CollapsibleSection title="Timeouts"><p>body</p></CollapsibleSection>));
    const toggle = host.querySelector("button")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.textContent).toBe("body");
  });
});
