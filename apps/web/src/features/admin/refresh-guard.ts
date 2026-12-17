/**
 * When the office's once-a-minute refresh must wait: a refresh can drop the row a correction
 * dialog or a call-log note sits in (the student scanned back in, another warden resolved the
 * card), and with it whatever was typed. Pure (DOM-shaped inputs only), so `node --test` can
 * load it; AutoRefresh passes the real document.
 */

import { leaveView } from "../home-leave/limits.ts";
import { pastDay } from "./day-param.ts";

interface OptionLike {
  selected: boolean;
  defaultSelected: boolean;
}

interface FormLike {
  elements: ArrayLike<FieldLike>;
}

export interface FieldLike {
  tagName: string;
  type?: string;
  value?: string;
  defaultValue?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  multiple?: boolean;
  options?: ArrayLike<OptionLike>;
  /** The real Element's closest(); asked only for "form", whose elements are fields. */
  closest?: (selector: string) => unknown;
}

export interface DocumentLike {
  activeElement: FieldLike | null;
  querySelector: (selector: string) => unknown;
}

/** Inputs nobody types into. */
const NOT_TYPED = new Set(["hidden", "submit", "button", "reset", "image", "file"]);

/** True when the field no longer holds what the page rendered into it. */
export function isDirty(field: FieldLike): boolean {
  switch (field.tagName) {
    case "TEXTAREA":
      return field.value !== field.defaultValue;
    case "INPUT": {
      const type = (field.type ?? "text").toLowerCase();
      if (NOT_TYPED.has(type)) return false;
      if (type === "checkbox" || type === "radio") return field.checked !== field.defaultChecked;
      return field.value !== field.defaultValue;
    }
    case "SELECT": {
      const options = Array.from(field.options ?? []);
      // With no option marked as the default, a single select shows its first one.
      const unmarked = !field.multiple && !options.some((o) => o.defaultSelected);
      return options.some((o, i) => o.selected !== (unmarked ? i === 0 : o.defaultSelected));
    }
    default:
      return false;
  }
}

/** Hold the refresh while a dialog is open, or while focus is in a form with typed changes. */
export function holdRefresh(doc: DocumentLike): boolean {
  if (doc.querySelector("dialog[open]")) return true;
  const active = doc.activeElement;
  if (!active) return false;
  const form = active.closest?.("form") as FormLike | null | undefined;
  if (form) return Array.from(form.elements).some(isDirty);
  return isDirty(active);
}

/** The queues that change by the minute; each also re-reads the tabs' counts. */
const LIVE = new Set([
  "/admin",
  "/admin/requests",
  "/admin/escalations",
  "/admin/corrections",
  "/admin/leave",
]);

/**
 * Whether the office page at `pathname` + `search` refreshes itself. Every refresh counts against
 * the hosting's inbound limit (owner, 2026-11-27), so only the live queues do: Reports, Audit,
 * Status and the setup pages stay as loaded, and so does a past day's Requests (the page shows
 * today for a future, malformed or repeated `day`, as pastDay decides) and past home leave (a
 * record; the page shows waiting for anything else, as leaveView decides).
 */
export function isLiveQueue(pathname: string, search: string, today: string): boolean {
  if (!LIVE.has(pathname)) return false;
  if (pathname === "/admin/leave") {
    const views = new URLSearchParams(search).getAll("view");
    return leaveView(views.length === 1 ? views[0] : undefined) !== "past";
  }
  if (pathname !== "/admin/requests") return true;
  const days = new URLSearchParams(search).getAll("day");
  return days.length !== 1 || pastDay(days[0], today) === null;
}

export interface RefreshHost {
  visible: () => boolean;
  live: () => boolean;
  held: () => boolean;
  refresh: () => void;
  /** Run after the current event, once focus has landed where it is going. */
  defer: (run: () => void) => void;
}

/**
 * The refresh's timing, apart from the DOM. `tick` refreshes unless held, and remembers a held
 * one; `settle` (on focusout and a dialog's close) runs that missed refresh once. A closing
 * dialog fires both events, and moving between fields fires one per move: only one check is
 * ever pending, and it re-checks when it runs.
 */
export function refreshScheduler(host: RefreshHost): { tick: () => void; settle: () => void } {
  let missed = false;
  let pending = false;
  const tick = (): void => {
    if (!host.visible()) return;
    if (!host.live()) {
      missed = false;
      return;
    }
    if (host.held()) {
      missed = true;
      return;
    }
    missed = false;
    host.refresh();
  };
  const settle = (): void => {
    if (!missed || pending) return;
    pending = true;
    host.defer(() => {
      pending = false;
      if (missed) tick();
    });
  };
  return { tick, settle };
}
