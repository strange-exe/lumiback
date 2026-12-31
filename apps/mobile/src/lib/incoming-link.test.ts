import { redirectSystemPath } from "@/app/+native-intent";
import { gateCode, startPhase } from "@/gate/scan";
import { MAX_LINK_LENGTH, safeIncomingPath } from "@/lib/incoming-link";
import { WEB_URL } from "@/lib/web-url";

const GATE = "61c6a6d7-178a-4cee-ac83-b5c43bb6f783";
/** What the gate screen shows as a QR (backend/app/security/gate_codes.py, qr_payload). */
const GATE_LINK = `${WEB_URL}/g/${GATE}.89570238.MMTP1QMYEA`;
/** While that code's window (89570238) is the current one. */
const AT_THE_GATE = 89570238 * 20_000 + 5_000;

/** The `qr` the scan screen would read from a routed path, decoded as Expo Router does. */
function qrOf(path: string): string {
  const match = /^\/scan\?qr=([^&#]*)$/.exec(path);
  if (!match) throw new Error(`${path} does not open the scan screen`);
  return decodeURIComponent(match[1]!);
}

describe("incoming links", () => {
  it("passes the app's real links through unchanged", () => {
    const gate = "lumiback://scan?qr=https%3A%2F%2Flumiback.abhinesh.codes%2Fg%2Fabc.123.XYZ";
    expect(safeIncomingPath(gate)).toBe(gate);
    expect(safeIncomingPath("lumiback://join?code=AB12CD")).toBe("lumiback://join?code=AB12CD");
  });

  it("sends an oversized link to the home screen instead of parsing it", () => {
    const crafted = "lumiback://scan?qr=" + "%E0%A4".repeat(1000);
    expect(crafted.length).toBeGreaterThan(MAX_LINK_LENGTH);
    expect(safeIncomingPath(crafted)).toBe("/");
  });

  it("allows a link exactly at the limit", () => {
    const edge = "lumiback://scan?qr=" + "a".repeat(MAX_LINK_LENGTH - 19);
    expect(edge.length).toBe(MAX_LINK_LENGTH);
    expect(safeIncomingPath(edge)).toBe(edge);
  });
});

describe("a gate link opened from the phone's camera (Android App Links, build 8 on)", () => {
  it("is the address the app registers for in app.json", () => {
    expect(WEB_URL).toBe("https://lumiback.abhinesh.codes");
  });

  it("goes to the scan screen as its code, which waits on the confirm step", () => {
    const path = safeIncomingPath(GATE_LINK);
    expect(path).toBe(`/scan?qr=${encodeURIComponent(GATE_LINK)}`);
    expect(qrOf(path)).toBe(GATE_LINK);
    // Never an automatic tap: the linked code only ever starts on the confirm step.
    expect(startPhase(qrOf(path), AT_THE_GATE)).toEqual({ kind: "confirm", qr: GATE_LINK });
  });

  it("is what Expo Router is handed for every link that opens the app", () => {
    expect(redirectSystemPath({ path: GATE_LINK, initial: true })).toBe(
      `/scan?qr=${encodeURIComponent(GATE_LINK)}`,
    );
    expect(redirectSystemPath({ path: GATE_LINK, initial: false })).toBe(
      `/scan?qr=${encodeURIComponent(GATE_LINK)}`,
    );
    expect(redirectSystemPath({ path: "lumiback://join?code=AB12CD", initial: true })).toBe(
      "lumiback://join?code=AB12CD",
    );
  });

  it("keeps the code whole with a query string, a fragment, or as a bare path", () => {
    for (const link of [
      `${GATE_LINK}?utm=x&y=1`,
      `${GATE_LINK}#top`,
      `/g/${GATE}.89570238.MMTP1QMYEA`,
      `HTTPS://Lumiback.Abhinesh.Codes/g/${GATE}.89570238.MMTP1QMYEA`,
    ]) {
      const path = safeIncomingPath(link);
      expect(qrOf(path)).toBe(link);
      expect(gateCode(qrOf(path))).toBe(link);
    }
  });

  it("treats the same host with a port or userinfo as the gate link Android says it is", () => {
    // The intent filter names no port and ignores userinfo, so these open the app too. Left
    // alone, Expo Router would look for a /g/ screen and show its Unmatched Route page.
    const code = `${GATE}.89570238.MMTP1QMYEA`;
    for (const link of [
      `https://lumiback.abhinesh.codes:443/g/${code}`,
      `https://lumiback.abhinesh.codes:8443/g/${code}`,
      `https://lumiback.abhinesh.codes:/g/${code}`,
      `https://x@lumiback.abhinesh.codes/g/${code}`,
      `https://x:y@lumiback.abhinesh.codes:443/g/${code}?a=b`,
      `https://example.com@lumiback.abhinesh.codes/g/${code}`,
    ]) {
      const path = safeIncomingPath(link);
      expect(qrOf(path)).toBe(link);
      expect(new URL(link).hostname).toBe("lumiback.abhinesh.codes");
      expect(startPhase(qrOf(path), AT_THE_GATE)).toEqual({ kind: "confirm", qr: link });
    }
    // Not a gate code: the scan screen says so, as for the plain host.
    expect(
      startPhase(qrOf(safeIncomingPath("https://lumiback.abhinesh.codes:443/g/hello")), 0),
    ).toMatchObject({ kind: "refused", message: "That link isn't a Lumiback gate code." });
  });

  it("offers Scan again for a code that ran out long ago, with no confirm step", () => {
    const phase = startPhase(qrOf(safeIncomingPath(GATE_LINK)), AT_THE_GATE + 3600_000);
    expect(phase).toMatchObject({ kind: "refused", retry: true });
  });

  it("opens the scan screen, which says so, for a /g/ link that isn't a gate code", () => {
    // Android hands the app everything under /g/ on the site, and the app has no /g/ screen.
    for (const link of [`${WEB_URL}/g/`, `${WEB_URL}/g/hello`, `${WEB_URL}/g/a/b?c=d`]) {
      expect(startPhase(qrOf(safeIncomingPath(link)), AT_THE_GATE)).toEqual({
        kind: "refused",
        message: "That link isn't a Lumiback gate code.",
        retry: true,
        fallback: true,
      });
    }
  });

  it("leaves the site's other pages and other sites' /g/ links alone", () => {
    for (const link of [
      `${WEB_URL}/sign-in`,
      `${WEB_URL}/g`,
      `${WEB_URL}/get/${GATE}.89570238.MMTP1QMYEA`,
      `https://example.com/g/${GATE}.89570238.MMTP1QMYEA`,
      `https://lumiback.abhinesh.codes.example.com/g/${GATE}.89570238.MMTP1QMYEA`,
      `https://lumibackXabhinesh.codes/g/${GATE}.89570238.MMTP1QMYEA`,
      `http://lumiback.abhinesh.codes/g/${GATE}.89570238.MMTP1QMYEA`,
      `lumiback://g/${GATE}.89570238.MMTP1QMYEA`,
      // The site's name as userinfo, a port-shaped label or a path on someone else's host.
      `https://lumiback.abhinesh.codes@example.com/g/${GATE}.89570238.MMTP1QMYEA`,
      `https://lumiback.abhinesh.codes:443@example.com/g/${GATE}.89570238.MMTP1QMYEA`,
      `https://example.com\\@lumiback.abhinesh.codes/g/${GATE}.89570238.MMTP1QMYEA`,
      `https://example.com/@lumiback.abhinesh.codes/g/${GATE}.89570238.MMTP1QMYEA`,
      `https://example.com?@lumiback.abhinesh.codes/g/${GATE}.89570238.MMTP1QMYEA`,
      `https://example.com#@lumiback.abhinesh.codes/g/${GATE}.89570238.MMTP1QMYEA`,
      `https://lumiback.abhinesh.codes:443x/g/${GATE}.89570238.MMTP1QMYEA`,
      `https://lumiback.abhinesh.codes:443/get/${GATE}.89570238.MMTP1QMYEA`,
      `http://lumiback.abhinesh.codes:443/g/${GATE}.89570238.MMTP1QMYEA`,
    ]) {
      expect(safeIncomingPath(link)).toBe(link);
    }
  });

  it("keeps the length cap, before and after the code is wrapped", () => {
    const long = `${WEB_URL}/g/` + "a".repeat(MAX_LINK_LENGTH);
    expect(safeIncomingPath(long)).toBe("/");
    // Under the cap as it arrives, over it once percent-encoded: still never parsed.
    const crafted = `${WEB_URL}/g/` + "%E0%A4".repeat(300);
    expect(crafted.length).toBeLessThan(MAX_LINK_LENGTH);
    expect(safeIncomingPath(crafted)).toBe("/");
    // A real gate link is far below it.
    expect(safeIncomingPath(GATE_LINK).length).toBeLessThan(200);
  });
});
