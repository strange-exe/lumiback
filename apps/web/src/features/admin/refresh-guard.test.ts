import assert from "node:assert/strict";
import { test } from "node:test";

import {
  holdRefresh,
  isDirty,
  isLiveQueue,
  refreshScheduler,
  type FieldLike,
} from "./refresh-guard.ts";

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

test("only the live queues refresh: the Register, today's requests, escalations, corrections", () => {
  const today = "2026-12-10";
  for (const [path, search] of [
    ["/admin", ""],
    ["/admin", "?hostel=h1"],
    ["/admin/requests", ""],
    ["/admin/escalations", "?hostel=h1"],
    ["/admin/corrections", ""],
    // The page shows today for a future, malformed or repeated day: so does the refresh.
    ["/admin/requests", "?day=2026-12-11"],
    ["/admin/requests", "?day=2026-02-30"],
    ["/admin/requests", "?day=2026-12-01&day=2026-12-02"],
    // Home leave: waiting, booked and away change as students book, leave and come back.
    ["/admin/leave", ""],
    ["/admin/leave", "?view=away"],
    ["/admin/leave", "?view=booked"],
  ]) {
    assert.equal(isLiveQueue(path!, search!, today), true, `${path}${search}`);
  }
  // Each refresh counts against the hosting's inbound limit (owner, 2026-11-27): pages that
  // don't change by the minute, and a past day's requests, stay as loaded.
  for (const [path, search] of [
    ["/admin/requests", "?day=2026-12-09"],
    // Past leave is a record: it doesn't change by the minute.
    ["/admin/leave", "?view=past"],
    ["/admin/reports", ""],
    ["/admin/audit", ""],
    ["/admin/errors", ""],
    ["/admin/status", ""],
    ["/admin/scans", ""],
    ["/admin/people", ""],
    ["/admin/gates", ""],
    ["/admin/rules", ""],
    ["/admin/settings", ""],
    ["/admin/people/import", ""],
    ["/admin/escalations-old", ""],
  ]) {
    assert.equal(isLiveQueue(path!, search!, today), false, `${path}${search}`);
  }
});

/** A scheduler over a fake page: deferred calls wait until `flush()`. */
function fakeHost() {
  const state = { held: true, refreshes: 0, queue: [] as (() => void)[] };
  const scheduler = refreshScheduler({
    visible: () => true,
    live: () => true,
    held: () => state.held,
    refresh: () => {
      state.refreshes += 1;
    },
    defer: (run) => state.queue.push(run),
  });
  const flush = (): void => {
    for (const run of state.queue.splice(0)) run();
  };
  return { state, scheduler, flush };
}

test("a missed refresh runs once when the form settles, however many events fire", () => {
  const { state, scheduler, flush } = fakeHost();
  scheduler.tick();
  assert.equal(state.refreshes, 0, "held: no refresh");

  // A dialog closing fires focusout (focus goes back to its opener) and then close.
  state.held = false;
  scheduler.settle();
  scheduler.settle();
  flush();
  assert.equal(state.refreshes, 1, "one refresh for one missed tick");

  // Nothing is missed any more: later events don't refresh again.
  scheduler.settle();
  flush();
  assert.equal(state.refreshes, 1);
});

test("focus moving between fields of a held form doesn't refresh or stack timers", () => {
  const { state, scheduler, flush } = fakeHost();
  scheduler.tick();
  for (let i = 0; i < 5; i++) scheduler.settle();
  assert.equal(state.queue.length, 1, "one pending check at a time");
  flush();
  assert.equal(state.refreshes, 0, "still held: still waiting");
  state.held = false;
  scheduler.settle();
  flush();
  assert.equal(state.refreshes, 1);
});

test("off the live queues, a tick does nothing", () => {
  let refreshes = 0;
  const scheduler = refreshScheduler({
    visible: () => true,
    live: () => false,
    held: () => false,
    refresh: () => {
      refreshes += 1;
    },
    defer: (run) => run(),
  });
  scheduler.tick();
  scheduler.settle();
  assert.equal(refreshes, 0);
});
