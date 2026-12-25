import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import {
  APP_UPDATE_ACTIONS,
  APP_UPDATE_CATEGORY,
  APP_UPDATES_CHANNEL,
  BOARD_CHANNEL,
  channelCopy,
  LATE_CHECK_ACTIONS,
  LATE_CHECK_CATEGORY,
  SAFETY_CHANNEL,
} from "@/notify/plan";

/**
 * Android notification channels and categories (action buttons). Apart from notify.ts so
 * push.ts can tell the server whether they exist, and late-check.ts can use them (notify.ts
 * imports both, so the other way round would be an import cycle).
 */
export const CHANNELS = {
  requests: "follow-requests",
  reminders: "return-reminders",
  status: "share-status",
  safety: SAFETY_CHANNEL,
} as const;

let channels: Promise<void> | null = null;

/** Exported for the update task, which can run before anything else in the app has. */
export function ensureChannels(): Promise<void> {
  if (Platform.OS !== "android") return Promise.resolve();
  channels ??= (async () => {
    await Notifications.setNotificationChannelAsync(CHANNELS.requests, {
      name: "Follow requests",
      description: "Someone asked to see your live location.",
      importance: Notifications.AndroidImportance.HIGH,
    });
    // Without home leave in their words: syncLeaveChannels adds it where leave is switched on.
    await setLeaveChannels(false);
    // New: Android sets a channel's importance once, when it's created. Default (sound, no
    // pop-up), and people can turn it off in Android's settings for Lumiback.
    await Notifications.setNotificationChannelAsync(APP_UPDATES_CHANNEL, {
      name: "App updates",
      description: "When a new version of Lumiback is ready.",
      importance: Notifications.AndroidImportance.DEFAULT,
    });
    // New: safety messages on their own channel, so turning "Return reminders" off never
    // silences them. HIGH (pop-up, sound): the top an app may use; Android caps MAX at HIGH
    // for apps (developer.android.com NotificationManager.IMPORTANCE_MAX). Before the board's:
    // a phone that tells the server safety=true (push.ts) has it.
    await Notifications.setNotificationChannelAsync(CHANNELS.safety, {
      name: "Safety alerts",
      description:
        "The are-you-OK check when you're late, Help and call requests, escalations and recalls.",
      importance: Notifications.AndroidImportance.HIGH,
    });
    // The hostel board: default importance (sound, no pop-up), fixed once created. Last, so
    // when it fails the phone tells the server board=false (push.ts) and gets no board pushes
    // in a fallback channel the student couldn't mute.
    await Notifications.setNotificationChannelAsync(BOARD_CHANNEL, {
      name: "Hostel board",
      description: "New posts from your hostel office: timings, mess, laundry.",
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  })().catch((error: unknown) => {
    channels = null; // try again next time
    throw error;
  });
  return channels;
}

/** The two channels that also carry home leave messages, described with or without it. */
async function setLeaveChannels(leave: boolean): Promise<void> {
  const copy = channelCopy(leave);
  await Notifications.setNotificationChannelAsync(CHANNELS.reminders, {
    name: "Return reminders",
    description: copy.reminders,
    importance: Notifications.AndroidImportance.HIGH,
  });
  await Notifications.setNotificationChannelAsync(CHANNELS.status, {
    // Same id as before: Android keeps the student's settings and updates the name.
    name: "Sharing and requests",
    description: copy.status,
    importance: Notifications.AndroidImportance.DEFAULT,
  });
}

/** What the two channels say now: ensureChannels makes them without home leave. */
let leaveDescribed = false;

/**
 * Make Android's descriptions of those two channels match whether the campus has home leave
 * switched on (GET /campus, when Today loads). Same ids, so Android keeps the student's
 * settings and updates only the words. Never rejects: the words are a help, nothing more.
 */
export async function syncLeaveChannels(leave: boolean): Promise<void> {
  if (Platform.OS !== "android" || leave === leaveDescribed) return;
  try {
    await ensureChannels();
    await setLeaveChannels(leave);
    leaveDescribed = leave;
  } catch {
    // Tried again the next time Today loads.
  }
}

let categories: Promise<void> | null = null;

/**
 * The update announcement's Changelog and Update buttons, and the late check's On my way and
 * I'm safe (the pushes name these categories). JS only: no native change, so it ships over the
 * air. Apart from the channels: if it fails, notifications still arrive (without the buttons)
 * and reminders still work. Never rejects. Exported for the background task.
 */
export function ensureCategories(): Promise<void> {
  categories ??= Promise.resolve()
    .then(() =>
      Notifications.setNotificationCategoryAsync(APP_UPDATE_CATEGORY, [...APP_UPDATE_ACTIONS]),
    )
    .then(() =>
      Notifications.setNotificationCategoryAsync(LATE_CHECK_CATEGORY, [...LATE_CHECK_ACTIONS]),
    )
    .then(
      () => undefined,
      () => {
        categories = null; // try again at the next launch or sign-in
      },
    );
  return categories;
}
