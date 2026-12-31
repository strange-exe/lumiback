import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { Appearance } from "react-native";

/**
 * Small on-device settings. Kept in SecureStore (not AsyncStorage) because the background
 * location task reads the notification switches too, and SecureStore is already a dependency.
 */
/** The colour themes (src/ui/theme.ts), in the order Profile > Appearance lists them. */
export const THEME_NAMES = ["gate", "led", "dusk"] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

function isThemeName(value: unknown): value is ThemeName {
  return THEME_NAMES.some((name) => name === value);
}

export interface Prefs {
  appearance: "system" | "light" | "dark";
  /** The colour theme. Per phone, not per account. */
  theme: ThemeName;
  /**
   * Profile > Appearance's "Solid surfaces": opaque cards and dock, no ambient light. Android
   * has no reduce-transparency setting, so this stands in for one.
   */
  solidSurfaces: boolean;
  followRequests: boolean;
  returnReminders: boolean;
  shareStatus: boolean;
  /** Notifications for new hostel board posts (server push only). */
  hostelBoard: boolean;
  onboarded: boolean;
}

const KEY = "lumiback.prefs";
export const DEFAULT_PREFS: Prefs = {
  appearance: "system",
  // Gate glass for everyone, existing users included (owner, 2026-11-25).
  theme: "gate",
  solidSurfaces: false,
  followRequests: true,
  returnReminders: true,
  shareStatus: true,
  hostelBoard: true,
  onboarded: false,
};

let current: Prefs = DEFAULT_PREFS;
let loaded: Promise<Prefs> | null = null;
const listeners = new Set<() => void>();

function applyAppearance(p: Prefs): void {
  Appearance.setColorScheme(p.appearance === "system" ? "unspecified" : p.appearance);
}

/** Merges stored values over the defaults, ignoring anything unknown or malformed. */
export function parsePrefs(raw: string | null): Prefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const stored = JSON.parse(raw) as Partial<Record<keyof Prefs, unknown>>;
    const next = { ...DEFAULT_PREFS };
    if (stored.appearance === "light" || stored.appearance === "dark") {
      next.appearance = stored.appearance;
    }
    if (isThemeName(stored.theme)) next.theme = stored.theme;
    for (const key of [
      "solidSurfaces",
      "followRequests",
      "returnReminders",
      "shareStatus",
      "hostelBoard",
      "onboarded",
    ] as const) {
      if (typeof stored[key] === "boolean") next[key] = stored[key];
    }
    return next;
  } catch {
    return DEFAULT_PREFS;
  }
}

/** A switch in Profile -> Notifications. */
export type NotificationSwitch =
  "followRequests" | "returnReminders" | "shareStatus" | "hostelBoard";

/**
 * The switches someone sees. Return reminders and the hostel board are a student's: staff
 * have no outings to be reminded about and get no board pushes, and their escalations, Help
 * and call requests come on Android's "Safety alerts" channel, which no switch mutes.
 */
export function notificationSwitches(student: boolean): NotificationSwitch[] {
  return student
    ? ["followRequests", "returnReminders", "shareStatus", "hostelBoard"]
    : ["followRequests", "shareStatus"];
}

/** Profile's "All on": every switch this person sees is on. */
export function allSwitchesOn(prefs: Prefs, student: boolean): boolean {
  return notificationSwitches(student).every((key) => prefs[key]);
}

/** Whether storage has been read: until then nothing is written, so defaults never overwrite it. */
let readOk = false;
/** Changes made while the stored prefs could not be read: written once they can be. */
let unsaved: Partial<Prefs> = {};

const read = (): Promise<string | null> => SecureStore.getItemAsync(KEY);

/**
 * Reads storage once per process (app or background task). Later calls return the prefs as they
 * are now, so a switch changed with setPrefs takes effect at once. A read that fails twice is not
 * cached: defaults show meanwhile and the next call reads again. Never rejects.
 */
export async function loadPrefs(): Promise<Prefs> {
  const mine = (loaded ??= read()
    .catch(read) // one retry: a Keystore hiccup at start-up
    .then((raw) => {
      readOk = true;
      current = { ...parsePrefs(raw), ...unsaved };
      listeners.forEach((l) => l());
      return current;
    }));
  try {
    await mine;
  } catch {
    if (loaded === mine) loaded = null;
  }
  return current;
}

/**
 * Loads the prefs and applies the stored light or dark choice. The root layout runs this on every
 * mount and waits for it before its first frame, so neither mode nor colour theme flashes. Every
 * mount, not once per process: after a font or display size change Android recreates the Activity
 * while the JS process lives on, and expo-system-ui resets the night mode to app.json's
 * "automatic" in each Activity onCreate, which undoes the earlier Appearance.setColorScheme.
 */
export async function applyStoredAppearance(): Promise<void> {
  applyAppearance(await loadPrefs());
}

export async function setPrefs(patch: Partial<Prefs>): Promise<void> {
  current = { ...current, ...patch };
  if (patch.appearance) applyAppearance(current);
  listeners.forEach((l) => l());
  if (!readOk) {
    unsaved = { ...unsaved, ...patch };
    await loadPrefs(); // reads again; merges `unsaved` when it works
    if (!readOk) return; // still unreadable: kept in memory for this run, nothing overwritten
  }
  unsaved = {};
  await SecureStore.setItemAsync(KEY, JSON.stringify(current));
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
