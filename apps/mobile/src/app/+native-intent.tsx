import { safeIncomingPath } from "@/lib/incoming-link";

/**
 * Every link that opens the app passes through here before Expo Router parses it: lumiback://
 * links, and from build 8 a gate code's https link (Android App Links), which becomes the scan
 * screen's confirm step.
 * Docs: https://docs.expo.dev/router/advanced/native-intent/
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return safeIncomingPath(path);
}
