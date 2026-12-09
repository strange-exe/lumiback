import assert from "node:assert/strict";
import { test } from "node:test";

import { holdRefresh, isDirty, type FieldLike } from "./refresh-guard.ts";

/** A stand-in for a field: what the guard reads, nothing more (node has no DOM). */
function field(over: Partial<FieldLike> & { tagName: string }): FieldLike {
  return { type: "text", value: "", defaultValue: "", ...over };
}

function inForm(...fields: FieldLike[]): FieldLike[] {
  const form = { elements: fields };
  for (const f of fields) f.closest = (selector) => (selector === "form" ? form : null);
  return fields;
}

function page(active: FieldLike | null, { dialog = false } = {}) {
  return {
    activeElement: active,
    querySelector: (selector: string) => (dialog && selector === "dialog[open]" ? {} : null),
  };
}

test("a text field or note is dirty once it differs from what the page rendered", () => {
  assert.equal(isDirty(field({ tagName: "TEXTAREA" })), false);
  assert.equal(isDirty(field({ tagName: "TEXTAREA", value: "Called, no answer" })), true);
  assert.equal(isDirty(field({ tagName: "INPUT", value: "ab", defaultValue: "ab" })), false);
  assert.equal(isDirty(field({ tagName: "INPUT", value: "abc", defaultValue: "ab" })), true);
  // Hidden ids and buttons are never "typed".
  assert.equal(isDirty(field({ tagName: "INPUT", type: "hidden", value: "x" })), false);
  assert.equal(isDirty(field({ tagName: "BUTTON", value: "approve" })), false);
});

test("a ticked box or a changed choice is dirty; a select's first option is its default", () => {
  assert.equal(
    isDirty(field({ tagName: "INPUT", type: "checkbox", checked: true, defaultChecked: false })),
    true,
  );
  const options = (selected: number, defaultSelected: number | null) =>
    [0, 1, 2].map((i) => ({ selected: i === selected, defaultSelected: i === defaultSelected }));
  assert.equal(isDirty(field({ tagName: "SELECT", options: options(1, 1) })), false);
  assert.equal(isDirty(field({ tagName: "SELECT", options: options(2, 1) })), true);
  // No option marked as the default: the browser shows the first one.
  assert.equal(isDirty(field({ tagName: "SELECT", options: options(0, null) })), false);
  assert.equal(isDirty(field({ tagName: "SELECT", options: options(1, null) })), true);
});

test("an open dialog holds the refresh, whatever has focus", () => {
  assert.equal(holdRefresh(page(null, { dialog: true })), true);
  assert.equal(holdRefresh(page(null)), false);
});

test("focus in a form with typed changes holds it; an untouched or left form doesn't", () => {
  const [note, outcome] = inForm(
    field({ tagName: "INPUT", value: "Rang twice" }),
    field({ tagName: "BUTTON", value: "save" }),
  );
  // Typing, or on the form's button after typing.
  assert.equal(holdRefresh(page(note!)), true);
  assert.equal(holdRefresh(page(outcome!)), true);
  const [search] = inForm(field({ tagName: "INPUT", value: "asha", defaultValue: "asha" }));
  // A search box left focused but unchanged must not stop the page updating.
  assert.equal(holdRefresh(page(search!)), false);
  // Focus left the form (on the page body): refresh.
  assert.equal(holdRefresh(page(field({ tagName: "BODY" }))), false);
});
