import { createContext, useContext, useSyncExternalStore } from "react";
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
  const next = { ...asked, ...patch };
  if (next.contrast === asked.contrast && next.transparency === asked.transparency) return;
  asked = next;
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
 * Whether what's drawn here sits on a page with ambient light (a Screen with `ambient`). Cards
 * read it to become L1 panes. Sheets set it back to false: they are opaque.
 */
export const OnAmbient = createContext(false);

export function useOnAmbient(): boolean {
  return useContext(OnAmbient);
}

/**
 * An L1 pane: a card on a page with ambient light. Surface at 72% (glassPane) with the line as
 * its edge and a light highlight along the top; the plain surface when surfaces are solid. Never
 * over a photo, a board or other content, and never a blur: only the page sits behind it.
 * `flat` drops the shadow (a card inside another surface) and keeps the highlight.
 */
export function usePane({ flat = false }: { flat?: boolean } = {}): Pick<
  ViewStyle,
  "backgroundColor" | "borderColor" | "borderWidth" | "boxShadow"
> {
  const c = useColors();
  const solid = useSolidSurfaces();
  const edge = `inset 0 1px 0 ${c.glassEdge}`;
  return {
    backgroundColor: solid ? c.surface : c.glassPane,
    borderColor: c.line,
    borderWidth: 1,
    boxShadow: solid ? (flat ? undefined : c.shadow) : flat ? edge : `${c.shadow}, ${edge}`,
  };
}

/**
 * A card's surface: an L1 pane on a page with ambient light, the opaque surface anywhere else
 * (office, sheets, screens not moved to the redesign yet). `flat` drops the shadow.
 */
export function useCardSurface({ flat = false }: { flat?: boolean } = {}): ReturnType<
  typeof usePane
> {
  const c = useColors();
  const pane = usePane({ flat });
  if (useOnAmbient()) return pane;
  return {
    backgroundColor: c.surface,
    borderColor: c.line,
    borderWidth: 1,
    boxShadow: flat ? undefined : c.shadow,
  };
}
