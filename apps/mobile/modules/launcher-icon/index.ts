import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/** What the Kotlin module (LauncherIconModule.kt) exposes. */
export interface NativeLauncherIcon {
  setIcon(variant: string): Promise<boolean>;
  getIcon(): string | null;
}

export interface LauncherIconApi {
  /**
   * Asks for this icon. true: it is the icon now, or will be once you leave the app. false: an
   * unknown variant, or no native module (web, jest, a binary older than build 7). Never rejects.
   */
  setIcon(variant: string): Promise<boolean>;
  /** The variant whose launcher entry is enabled now, or null (no module, or not exactly one). */
  getIcon(): string | null;
}

/** The stand-in without a native module: asks for nothing, knows nothing. */
export const plainLauncherIcon: LauncherIconApi = {
  setIcon: () => Promise.resolve(false),
  getIcon: () => null,
};

/**
 * The native module exists only on Android, and only in a binary built with it (build 7 on). On
 * web, in jest, or in an older binary running a newer JS update, the icon simply stays as it is.
 * A native error becomes false or null rather than reaching the screen.
 */
export function pickLauncherIcon(os: string, native: NativeLauncherIcon | null): LauncherIconApi {
  if (os !== "android" || native == null) return plainLauncherIcon;
  return {
    setIcon: async (variant) => {
      try {
        return (await native.setIcon(variant)) === true;
      } catch {
        return false;
      }
    },
    getIcon: () => {
      try {
        const icon = native.getIcon();
        return typeof icon === "string" ? icon : null;
      } catch {
        return null;
      }
    },
  };
}

export const LauncherIcon = pickLauncherIcon(
  Platform.OS,
  Platform.OS === "android"
    ? requireOptionalNativeModule<NativeLauncherIcon>("LauncherIcon")
    : null,
);

/** Whether this build can change its launcher icon (false means the plain stand-in). */
export const launcherIconActive = LauncherIcon !== plainLauncherIcon;
