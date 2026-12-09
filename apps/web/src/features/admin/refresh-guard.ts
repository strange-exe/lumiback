/**
 * When the office's once-a-minute refresh must wait: a refresh can drop the row a correction
 * dialog or a call-log note sits in (the student scanned back in, another warden resolved the
 * card), and with it whatever was typed. Pure (DOM-shaped inputs only), so `node --test` can
 * load it; AutoRefresh passes the real document.
 */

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
