import { WEB_URL } from "@/lib/web-url";

/**
 * The longest incoming link Expo Router is allowed to parse. Real Lumiback links are short (a
 * gate code link is about 120 characters, a join code fewer), and expo-router 57 parses query
 * strings with decode-uri-component 0.2.2, which can be made very slow by a long, crafted run
 * of percent escapes (GHSA-vcc3-ghjq-m6fr, GHSA-qr28-fpjm-wq7f). The patched releases are
 * ESM-only and can't replace it under expo-router 57, so the length is capped before parsing.
 */
export const MAX_LINK_LENGTH = 2048;

/**
 * A gate QR opened as a link: https://lumiback.abhinesh.codes/g/<code>, which Android hands to
 * the app from build 8 on (the verified intent filter in app.json covers exactly this host and
 * the /g/ prefix), or the bare /g/<code> path. Everything under /g/ counts, a real code or not:
 * the app has no /g/ screen, and the scan screen says so calmly when it isn't one.
 *
 * Android's filter names no port and never looks at userinfo, so it also hands the app
 * https://lumiback.abhinesh.codes:443/g/... and https://x@lumiback.abhinesh.codes/g/...; the
 * authority is therefore read part by part (optional userinfo, the host, optional port) instead
 * of as a fixed prefix. Written as a pattern, not with `new URL`, so the answer is the same on
 * Hermes (React Native ships its own URL class) and in the tests.
 */
const SITE = /^https:\/\/([^/?#]+)$/i.exec(WEB_URL)![1]!.replace(/[.]/g, "\\.");
const GATE_LINK = new RegExp(`^(?:https://(?:[^/?#\\\\]*@)?${SITE}(?::\\d*)?)?/g/`, "i");

/**
 * Where an incoming link goes. An oversized one goes to the home screen unparsed. A gate link
 * goes to the scan screen as its `qr`, the same way lumiback://scan?qr=... arrives: the screen
 * shows its confirm step and nothing is checked or sent until the student taps. Anything else
 * is passed on as it came.
 */
export function safeIncomingPath(path: string): string {
  if (path.length > MAX_LINK_LENGTH) return "/";
  if (!GATE_LINK.test(path)) return path;
  const scan = `/scan?qr=${encodeURIComponent(path)}`;
  return scan.length > MAX_LINK_LENGTH ? "/" : scan;
}
