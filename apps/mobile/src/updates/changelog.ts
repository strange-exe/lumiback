import entries from "./changelog.json";

/**
 * What's new in each release, newest first. The newest entry IS the app's version: every
 * over-the-air update that changes something adds an entry here, so the version shown and
 * the notes can't drift apart. The website keeps a copy (apps/web/src/lib/changelog.json; a
 * web test checks they match).
 *
 * Versions: patch (1.3.1) = fixes, minor (1.4.0) = features, major (2.0.0) = big changes.
 * The number says nothing about reinstalling: see NATIVE_BUILDS.
 */
export interface Release {
  version: string;
  /** YYYY-MM-DD */
  date: string;
  title: string;
  /** One line (at most 140 characters) for the update announcement push. */
  summary?: string;
  /**
   * What the announcement for it is: "feature" | "fix" | "maintenance" | "notice"
   * (changelog.test.ts checks). Typed as a string because JSON imports widen it.
   */
  kind?: string;
  points: string[];
}

export const CHANGELOG: readonly Release[] = entries;
export const CURRENT: Release = CHANGELOG[0]!;

/**
 * Installed app builds (the native part, which only a new APK or store update changes), by
 * runtime version. Add the next build's runtime here when it is made; an unknown runtime is
 * shown by its short code instead.
 */
export const NATIVE_BUILDS: Readonly<Record<string, number>> = {
  c22cefa5baa82b88409c594c5d53df19ed6c2fe1: 1,
  // Build 2: updates itself, downloading the APK for its processor (54 MB on modern phones).
  // It replaced the first build 2 (ba998202), which was only on testers' phones.
  "09a68a5f6ff29dabba07bfa02488c9206cda5818": 2,
  // Build 3 (1.8.0): Expo SDK 57 patch releases, same signing key as build 2.
  "3b9a63d6b753fdb9d3d3308930fcc962c8ca8b15": 3,
  // Build 4 (1.21.0): glass tab bar (expo-blur), bold lantern notification icon, orange accent.
  fa85eb700ea05170d641b7b6fe5c2c0b6c1efa65: 4,
  // Build 5 (1.22.0): Reanimated, worklets and gesture-handler (sheets you can swipe away).
  "436637811e98372663d9dfefc975ca677157676f": 5,
  // Build 6 (1.25.0): the re-cut lantern icon and splash, teal push colour, font and display size
  // changes without a restart (configChanges), Expo SDK 57 patch releases.
  cc8f700acdc2dfe5a39902ebb8f7193ad17fab2d: 6,
  // Build 7 (1.28.0): the Seam app icon in six launcher aliases that follow the colour theme
  // (modules/launcher-icon), the Seam notification icon and splash.
  "8653db9ec0cd961a2520738a3a0d05ae11ebc085": 7,
  // Build 8 (1.29.0): gate links open in the app (App Links), a launcher icon switch that retries,
  // unused permissions blocked, Auto Backup off, the real version name, a dark window background.
  ad928b7b21f722ff325845066c71856b2a28435a: 8,
};

/**
 * Show "What's new" once, after an update brings a newer release than the one last shown.
 * `seen` null: never recorded. On a fresh install (the APK's built-in code) there's nothing
 * "new" to announce; on phones updated from before this existed, there is.
 */
export function shouldShowWhatsNew({
  seen,
  current,
  isEmbeddedLaunch,
}: {
  seen: string | null;
  current: string;
  isEmbeddedLaunch: boolean;
}): boolean {
  if (seen === null) return !isEmbeddedLaunch;
  return compareVersions(current, seen) > 0;
}

/** -1, 0 or 1, comparing "1.3.0"-style versions. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}
