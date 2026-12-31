import { describe, expect, it } from "vitest";
import { subsetLabelsDraft, subsetLabelsForSubmit, validateSubsetLabels } from "./subsetLabels";

function draftOf(labels: Record<string, string> | null) {
  let id = 0;
  return subsetLabelsDraft(labels, () => ++id);
}

describe("subset label drafts", () => {
  // The gateway may hold a selector this form would refuse to create. Opening
  // the editor to change something else must neither block the save nor
  // rewrite that selector.
  it.each([
    ["an empty selector", {}],
    ["an empty key", { "": "blue" }],
  ])("writes %s back exactly as read while it is untouched", (_, stored) => {
    const asRead = structuredClone(stored);
    const draft = draftOf(stored);

    expect(validateSubsetLabels(draft)).toBeNull();
    expect(subsetLabelsForSubmit(draft)).toEqual(asRead);
  });

  it("judges the same selector once it is edited", () => {
    expect(validateSubsetLabels({ ...draftOf({}), edited: true })).toEqual({
      rows: {},
      selector: "A subset must select at least one label",
    });
    expect(validateSubsetLabels({ ...draftOf({ "": "blue" }), edited: true })).toEqual({
      rows: { 1: "Label key is required" },
    });
  });

  it("judges a subset this form created even before any edit", () => {
    expect(validateSubsetLabels(draftOf(null))?.selector).toBe(
      "A subset must select at least one label",
    );
  });

  it("refuses a repeated key, which would silently drop one of the two values", () => {
    const draft = {
      original: { version: "v1" },
      edited: true,
      rows: [
        { id: 1, key: "version", value: "v1" },
        { id: 2, key: "version", value: "v2" },
        // Keys are compared exactly, so these are different labels.
        { id: 3, key: "version ", value: "v3" },
      ],
    };

    expect(validateSubsetLabels(draft)).toEqual({
      rows: { 2: 'Duplicate label key "version"' },
    });
  });
});
