import { useEffect } from "react";
import { useColorScheme, type ColorSchemeName } from "react-native";

import { LauncherIcon, launcherIconActive } from "../../modules/launcher-icon";

import { THEME_NAMES, usePrefs, type ThemeName } from "@/lib/prefs";

/**
 * The launcher icon follows the colour theme and light or dark ("Match my theme"): one variant
 * per theme and mode, the same six as plugins/with-app-icon.js (src/lib/app-icon.test.ts ties
 * them together). The switch itself happens natively, after the student leaves the app.
 */
export type IconVariant = `${ThemeName}-${"light" | "dark"}`;

const MODES = ["light", "dark"] as const;

/** Every variant, theme by theme, light before dark. */
export const ICON_VARIANTS: readonly IconVariant[] = THEME_NAMES.flatMap((theme) =>
  MODES.map((mode): IconVariant => `${theme}-${mode}`),
);

/** Same rule as useColors: anything but "dark" is light. */
export function iconVariant(
  theme: ThemeName,
  scheme: ColorSchemeName | null | undefined,
): IconVariant {
  return `${theme}-${scheme === "dark" ? "dark" : "light"}`;
}

/**
 * Keeps the launcher icon on the student's theme and mode. Asks only in a signed-in, onboarded
 * session with prefs loaded: a switch removes the app's task (screen state is lost), so it must
 * never happen mid sign-in or onboarding, when students leave to read an email code. Asking again
 * for the same variant does nothing natively; this asks only when the variant changes.
 *
 * Out of such a session (signed out, or onboarding again), a switch asked for earlier in this
 * process would still be waiting natively: asking for the icon the phone has now drops it.
 */
export function useAppIconFollowsTheme(prefsLoaded: boolean, signedIn: boolean): void {
  const { theme, onboarded } = usePrefs();
  const scheme = useColorScheme();
  const variant = iconVariant(theme, scheme);
  const active = launcherIconActive && prefsLoaded && signedIn && onboarded;
  useEffect(() => {
    if (active) {
      void LauncherIcon.setIcon(variant);
      return;
    }
    if (!launcherIconActive) return;
    // An answer that lands after the session came back must not undo the wish made since.
    let stale = false;
    void LauncherIcon.getIcon().then((current) => {
      if (!stale && current) void LauncherIcon.setIcon(current);
    });
    return () => {
      stale = true;
    };
  }, [active, variant]);
}
