// One weight per import path, so only the three font files used end up in the update.
import { InstrumentSans_400Regular } from "@expo-google-fonts/instrument-sans/400Regular";
import { InstrumentSans_500Medium } from "@expo-google-fonts/instrument-sans/500Medium";
import { InstrumentSans_600SemiBold } from "@expo-google-fonts/instrument-sans/600SemiBold";
import { useFonts } from "expo-font";
import { Stack, usePathname } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect, useState, type ReactNode } from "react";
import { useColorScheme } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { useAppIconFollowsTheme } from "@/lib/app-icon";
import { AuthProvider, useAuth } from "@/lib/auth";
import { installErrorReporting, reportCaughtError, setErrorRoute } from "@/lib/error-handler";
import { applyStoredAppearance } from "@/lib/prefs";
import { useWakeOnForeground } from "@/lib/wake-server";
// The background tasks (location, update announcements) are defined in index.ts, not here: a
// background launch never loads this layout.
import { AppError } from "@/screens/app-error";
import { OfflineStart } from "@/screens/offline-start";
import { StartingScreen } from "@/screens/StartingScreen";
import { useColors } from "@/ui/theme";
import { UpdatePrompt } from "@/updates/UpdatePrompt";

void SplashScreen.preventAutoHideAsync();
// Uncaught errors go to POST /errors (scrubbed there), then on to React Native as before.
installErrorReporting();

function Navigator(): ReactNode {
  const { status, user } = useAuth();
  // Back in the app: start waking a sleeping server before the first real request needs it.
  useWakeOnForeground();
  // Once the starting screen has handed over (or the launch went offline), it never returns:
  // signing out later goes straight to the sign-in form.
  const [handedOff, setHandedOff] = useState(false);
  if (status === "offline" && !handedOff) setHandedOff(true);
  const pathname = usePathname();
  useEffect(() => setErrorRoute(pathname), [pathname]);
  const colors = useColors();
  const scheme = useColorScheme();
  const [fontsLoaded, fontError] = useFonts({
    InstrumentSans_400Regular,
    InstrumentSans_500Medium,
    InstrumentSans_600SemiBold,
  });
  // A font that fails to load must not keep the splash up for good: the app opens in the
  // system font instead (Help and the offline trip view included), and the error is reported.
  useEffect(() => {
    if (fontError) reportCaughtError(fontError);
  }, [fontError]);
  // Appearance, the colour theme and "seen onboarding" are read before the first frame: no
  // flash of the wrong theme or of the onboarding screen. Light or dark is applied again on each
  // mount, as an Activity relaunch (font or display size change) resets it natively.
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  useEffect(() => {
    void applyStoredAppearance().finally(() => setPrefsLoaded(true));
  }, []);
  // The window behind every screen follows the theme's page colour. Natively it is the default
  // theme's page: light, and from build 8 dark when the phone is (plugins/with-night-background);
  // on older builds light in both modes. Set again on each mount and theme change: an Activity
  // relaunch resets it.
  useEffect(() => {
    if (!prefsLoaded) return;
    void SystemUI.setBackgroundColorAsync(colors.page).catch(() => undefined);
  }, [prefsLoaded, colors.page]);
  // The launcher icon follows the theme and mode, once signed in and onboarded (src/lib/app-icon).
  useAppIconFollowsTheme(prefsLoaded, status === "signedIn");
  // The splash covers only what is local (fonts, preferences); the server check that can take
  // up to a minute (a sleeping server waking) gets the app's own starting screen instead.
  const ready = (fontsLoaded || fontError !== null) && prefsLoaded;

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;
  // The starting screen stays up past the check for its short hand-off ("Server started",
  // "Welcome back"), then hands over once. Offline skips it: "Can't reach Lumiback" takes over.
  if (!handedOff && status !== "offline") {
    return (
      <>
        {/* The starting screen is the status board, light or dark with the mode. */}
        <StatusBar style={scheme === "dark" ? "light" : "dark"} />
        <StartingScreen
          outcome={status === "loading" ? null : status}
          userName={user?.name ?? null}
          onDone={() => setHandedOff(true)}
        />
      </>
    );
  }
  if (status === "offline") {
    return (
      <>
        <StatusBar style={scheme === "dark" ? "light" : "dark"} />
        <OfflineStart />
      </>
    );
  }
  return (
    <>
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.page } }}>
        {/* The gate scanner rises over whichever tab it was opened from. */}
        <Stack.Screen
          name="scan"
          options={{
            presentation: "fullScreenModal",
            animation: "slide_from_bottom",
            contentStyle: { backgroundColor: colors.hero },
          }}
        />
      </Stack>
      {/* Not over sign-in or the gate scanner: the student is mid-task there. */}
      <UpdatePrompt signedIn={status === "signedIn"} pathname={pathname} />
    </>
  );
}

/**
 * Anything that throws while drawing, the layout itself included (expo-router wraps this
 * route, layout and all, in it): reported, then a plain "Try again" screen.
 */
export const ErrorBoundary = AppError;

export default function RootLayout(): ReactNode {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <Navigator />
      </AuthProvider>
    </SafeAreaProvider>
  );
}
