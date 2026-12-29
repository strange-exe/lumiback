import { useSyncExternalStore } from "react";
import { AccessibilityInfo, type ViewStyle } from "react-native";

import { usePrefs } from "@/lib/prefs";
import { useColors } from "@/ui/theme";

/**
 * Whether the phone asks for plain surfaces: Android's "High contrast text" (the one contrast
 * setting React Native reads on Android), or iOS's "Reduce transparency". One listener for the
 * whole app, started by the first screen that asks and stopped when the last one goes.
 */
let asked = { contrast: false, transparency: false };
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function set(patch: Partial<typeof asked>): void {
  asked = { ...asked, ...patch };
  listeners.forEach((l) => l());
}

function start(): () => void {
  let live = true;
  void AccessibilityInfo.isHighTextContrastEnabled()
    .then((contrast) => live && set({ contrast }))
    .catch(() => undefined);
  void AccessibilityInfo.isReduceTransparencyEnabled()
    .then((transparency) => live && set({ transparency }))
    .catch(() => undefined);
  const subs = [
    AccessibilityInfo.addEventListener("highTextContrastChanged", (contrast: boolean) =>
      set({ contrast }),
    ),
    AccessibilityInfo.addEventListener("reduceTransparencyChanged", (transparency: boolean) =>
      set({ transparency }),
    ),
  ];
  return () => {
    live = false;
    subs.forEach((s) => s?.remove());
    asked = { contrast: false, transparency: false };
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  stop ??= start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stop?.();
      stop = null;
    }
  };
}

/**
 * Plain surfaces instead of glass: the phone asks for more contrast or less transparency, or the
 * student turned on Solid surfaces. Then panes are the surface colour, the dock is the opaque
 * dock colour with no blur, and there is no ambient light.
 */
export function useSolidSurfaces(): boolean {
  const chosen = usePrefs().solidSurfaces;
  const phone = useSyncExternalStore(subscribe, () => asked);
  return chosen || phone.contrast || phone.transparency;
}

/**
 * An L1 pane: a card on a page with ambient light. Surface at 72% (glassPane) with the line as
 * its edge and a light highlight along the top; the plain surface when surfaces are solid. Never
 * over a photo, a board or other content, and never a blur: only the page sits behind it.
 */
export function usePane(): Pick<
  ViewStyle,
  "backgroundColor" | "borderColor" | "borderWidth" | "boxShadow"
> {
  const c = useColors();
  const solid = useSolidSurfaces();
  return {
    backgroundColor: solid ? c.surface : c.glassPane,
    borderColor: c.line,
    borderWidth: 1,
    boxShadow: solid ? c.shadow : `${c.shadow}, inset 0 1px 0 ${c.glassEdge}`,
  };
}
