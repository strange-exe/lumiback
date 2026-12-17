/**
 * Typographic marks the app's copy uses ("Sending" + ELLIPSIS, "Room 4" + SEP + "Hostel A"),
 * built from code points so the source stays plain ASCII.
 */
export const ELLIPSIS = String.fromCodePoint(0x2026);
/** The middle dot between facts on one line, with its spaces. */
export const SEP = ` ${String.fromCodePoint(0x00b7)} `;
