import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { api } from "@/lib/api";
import { loadPrefs } from "@/lib/prefs";
import { sessionGeneration } from "@/lib/session";
import { loadViewAs } from "@/lib/view-as";
import { ensureChannels } from "@/notify/channels";
import { mutedChannels, refusedNewFields } from "@/notify/plan";

/**
 * Server push (follow requests, outing request decisions, and the "Are you OK?" alert at 30
 * minutes late) through Expo's push service.
 *
 * The token is registered after sign-in, once notifications are allowed, and removed on sign-out
 * so a shared phone never shows the previous student's notifications. Everything here fails
 * quietly: without a Firebase config in the build (google-services.json) Android can't issue a
 * token, and the app falls back to its local notifications.
 */
const KEY = "lumiback.push-token";

let registering: Promise<void> | null = null;
let again = false; // asked again mid-flight (e.g. a switch flipped): run once more after

/** Registered with the server on this phone (the location service then skips its local copies). */
export async function hasPushToken(): Promise<boolean> {
  try {
    return Boolean(await SecureStore.getItemAsync(KEY));
  } catch {
    return false;
  }
}

async function register(): Promise<void> {
  if (Platform.OS !== "android") return;
  // A developer viewing as another role: no push-token registration (read-only preview).
  if (await loadViewAs()) return;
  if (!(await Notifications.getPermissionsAsync()).granted) return; // asked elsewhere, in context
  const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
  const muted = mutedChannels(await loadPrefs()); // the switches in Profile -> Notifications
  // Board posts name the "hostel-board" channel: without it Android would draw them in a
  // fallback channel the student can't mute, so the server pushes them only when it exists.
  // Safety messages name "safety-alerts": without it the server uses "Return reminders", as
  // for older apps. ensureChannels makes them all or fails.
  const made = await ensureChannels().then(
    () => true,
    () => false,
  );
  // This app draws the update announcement and the late check itself (update-task.ts), so the
  // server can send them data-only here and they keep their buttons with the app closed (the
  // late check only once the server's LATE_CHECK_DRAWN_BY_APP is on).
  const earlier = { token, platform: "android", muted, draws_updates: true, board: made };
  const session = sessionGeneration();
  try {
    await api("/devices/push-token", {
      method: "POST",
      body: { ...earlier, safety: made, draws_checks: true },
    });
  } catch (error) {
    if (!refusedNewFields(error)) throw error;
    // An API deployed before this app's release: register as the earlier app did, so the
    // phone still gets its pushes (safety ones on "Return reminders", the late check drawn
    // by Android) instead of none.
    await api("/devices/push-token", { method: "POST", body: earlier });
  }
  // Signed out (or someone else signed in) while this was on its way: not this phone's token now.
  if (sessionGeneration() !== session) return;
  await SecureStore.setItemAsync(KEY, token);
}

/**
 * Safe to call often (sign-in, app start, permission granted, a notification switch changed):
 * one attempt runs at a time.
 */
export function registerPush(): Promise<void> {
  if (registering) {
    again = true;
    return registering;
  }
  registering = register()
    .catch(() => undefined) // no Firebase config, offline, ...: local notifications still work
    .finally(() => {
      registering = null;
      if (again) {
        again = false;
        void registerPush();
      }
    });
  return registering;
}

/** The account is gone (deleted): its tokens went with it on the server. */
export async function forgetPushToken(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY).catch(() => undefined);
}

/**
 * Before signing out: stop pushes to this phone for this account. `session` is the sign-in
 * being ended: once another one is current (sign-out gave up waiting and someone signed in),
 * the stored token is theirs and is left alone. `timeoutMs` bounds the server call.
 */
export async function unregisterPush(
  options: { session?: number; timeoutMs?: number } = {},
): Promise<void> {
  const { session, timeoutMs } = options;
  const moved = (): boolean => session !== undefined && sessionGeneration() !== session;
  try {
    if (moved()) return;
    const token = await SecureStore.getItemAsync(KEY);
    if (!token || moved()) return;
    await SecureStore.deleteItemAsync(KEY);
    await api("/devices/push-token/remove", {
      method: "POST",
      body: { token, platform: "android" },
      session,
      timeoutMs,
    });
  } catch {
    // Signing out must never fail because of this; the server also moves a token to whoever
    // signs in next on this phone.
  }
}

/** Expo can rotate the token while the app runs; keep the server's copy current. */
export function watchPushToken(): () => void {
  const subscription = Notifications.addPushTokenListener(() => void registerPush());
  return () => subscription.remove();
}
