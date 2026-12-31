import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import { Platform, View, type ViewProps } from "react-native";

/** "down": the press was refused as it began. "up": an overlay appeared mid-press, so it was cancelled. */
export type BlockedTouchPhase = "down" | "up";

export interface TouchGuardProps extends ViewProps {
  /** A tap on the wrapped control was refused because another app was drawing over the screen. */
  onBlockedTouch?: (event: { nativeEvent: { phase: BlockedTouchPhase } }) => void;
}

/** The plain stand-in: a View that never fires onBlockedTouch. */
export function PlainTouchGuard({ onBlockedTouch: _unused, ...rest }: TouchGuardProps) {
  return <View {...rest} />;
}

/**
 * The native guard exists only on Android, and only in a binary built with this module. On web,
 * in jest, or in an older binary running a newer JS update, the guard is a plain View instead, so
 * the screen still works (without the protection) rather than failing to render.
 */
export function pickTouchGuard(
  os: string,
  hasNativeModule: boolean,
  loadNative: () => ComponentType<TouchGuardProps>,
): ComponentType<TouchGuardProps> {
  if (os !== "android" || !hasNativeModule) return PlainTouchGuard;
  try {
    return loadNative();
  } catch {
    return PlainTouchGuard;
  }
}

/** What the Kotlin module (TouchGuardModule.kt) exposes besides the view. */
export interface NativeTouchGuard {
  /** From build 8. Android reports partly covering windows only from API 29 (Android 10). */
  seesPartialOverlays?: boolean;
}

/** The first Android release whose touch events carry FLAG_WINDOW_IS_PARTIALLY_OBSCURED. */
const PARTIAL_OVERLAY_API = 29;

/**
 * Whether the guard also refuses a tap while another app covers a part of the window away from
 * the touch point. Without it (Android 7 to 9) only an overlay directly over the control is
 * seen. The native module says so from build 8; build 7 has the same guard without the
 * constant, so there the Android version answers. No guard at all sees nothing.
 */
export function pickSeesPartialOverlays(
  active: boolean,
  native: NativeTouchGuard | null,
  apiLevel: unknown,
): boolean {
  if (!active) return false;
  const reported = native?.seesPartialOverlays;
  if (typeof reported === "boolean") return reported;
  return typeof apiLevel === "number" && apiLevel >= PARTIAL_OVERLAY_API;
}

const nativeModule =
  Platform.OS === "android" ? requireOptionalNativeModule<NativeTouchGuard>("TouchGuard") : null;

export const TouchGuard = pickTouchGuard(Platform.OS, nativeModule != null, () =>
  requireNativeView<TouchGuardProps>("TouchGuard"),
);

/** Whether taps are really guarded in this build (false means the plain View stand-in). */
export const touchGuardActive = TouchGuard !== PlainTouchGuard;

/**
 * Whether the guard sees every overlay, or only one at the touch point (see
 * pickSeesPartialOverlays). Always false where touchGuardActive is false.
 */
export const touchGuardSeesPartialOverlays = pickSeesPartialOverlays(
  touchGuardActive,
  nativeModule,
  Platform.Version,
);
