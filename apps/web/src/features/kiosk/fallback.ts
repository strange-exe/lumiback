/**
 * What a student at the gate can do when the tablet can't show a code. Pure, so `node --test`
 * can load it.
 */

/** The website students can check out or back in on without the app (also beside the code). */
export const SITE = "lumiback.abhinesh.codes";

type KioskViewKind = "starting" | "no-token" | "replaced" | "off" | "quiet" | "code" | "offline";

/** The line for students on screens where the gate can't take scans; null elsewhere (a code
 * on screen already names the website; set-up and replaced-link screens are for the office;
 * in quiet hours the gate is closed on purpose). */
export function studentFallback(kind: KioskViewKind): string | null {
  if (kind !== "offline" && kind !== "off") return null;
  return `Can't scan right now? Check out or back in on the Lumiback app or on ${SITE}.`;
}
