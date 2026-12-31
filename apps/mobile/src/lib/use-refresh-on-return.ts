import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";

// Screens to tell when a tapped notification pointed at the screen already on top: that tap
// changes neither focus nor AppState.
const opened = new Set<() => void>();

// A tap that also brings the app back fires both AppState "active" and notificationOpened():
// one load is enough.
const SKIP_MS = 1_000;

/** A notification was tapped while the app was open (notify.ts openResponse). */
export function notificationOpened(): void {
  opened.forEach((listener) => {
    try {
      listener();
    } catch {
      // A screen's refresh never stops the tap from being routed.
    }
  });
}

/**
 * Calls `refresh` while the screen is focused, when the app comes back to the front and when a
 * notification is tapped. The first load on focus stays with useData. A call within a second
 * of the last one is skipped.
 */
export function useRefreshOnReturn(refresh: () => void): void {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  }, [refresh]);
  useFocusEffect(
    useCallback(() => {
      let lastRun = -Infinity;
      const run = (): void => {
        const now = Date.now();
        if (now - lastRun < SKIP_MS) return;
        lastRun = now;
        latest.current();
      };
      const sub = AppState.addEventListener("change", (state) => {
        if (state === "active") run();
      });
      opened.add(run);
      return () => {
        sub.remove();
        opened.delete(run);
      };
    }, []),
  );
}
