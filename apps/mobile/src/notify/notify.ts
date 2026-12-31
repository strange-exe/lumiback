import { router } from "expo-router";
import * as Notifications from "expo-notifications";
import { useEffect } from "react";
import { Platform } from "react-native";

import { boardTapParams, staleBoardNotifications } from "@/lib/board";
import { loadPrefs } from "@/lib/prefs";
import type { BoardPost, Viewer } from "@/lib/types";
import { notificationOpened } from "@/lib/use-refresh-on-return";
import { loadViewAs } from "@/lib/view-as";
import { CHANNELS, ensureCategories, ensureChannels } from "@/notify/channels";
import { answerLateCheck } from "@/notify/late-check";
import {
  BOARD_ROUTE,
  endedMessage,
  followRequestNotice,
  isDataOnlyPush,
  lateAnswer,
  pressAnswers,
  RETURN_DUE,
  RETURN_SOON,
  returnReminders,
  sendProblemNotice,
  SIGNED_OUT_SHARING,
  tapTarget,
  type NotificationRoute,
} from "@/notify/plan";
import { registerPush } from "@/notify/push";
import { notificationColour } from "@/ui/theme";
import { openAnnouncedUpdate, WHATS_NEW } from "@/updates/announced";

/**
 * Local notifications for what this phone knows itself: the location service that runs while
 * sharing (join requests, share ended) and the outing (return reminders). Server push (see
 * push.ts) adds what only the server knows, and replaces the local join-request alert once this
 * phone has a push token, so nothing arrives twice.
 *
 * Reminders are scheduled with Android's inexact alarms: without the exact-alarm permission
 * (which Play reserves for alarm and calendar apps) they can land a few minutes late in doze.
 */
export { ensureCategories, ensureChannels };

// Show banners while the app is open too: a join request matters even on another tab. A
// data-only push (the update notice, the late check) is the exception: it has no title or body
// of its own, and the background task (update-task.ts) draws the notice for it in the
// foreground too, so showing the push as well would show a blank notice. Read in
// expo-notifications 57.0.25: android/.../service/delegates/FirebaseMessagingDelegate.kt
// onMessageReceived passes every push to this handler (ExpoHandlingDelegate.kt, app in the
// foreground only) AND runs the registered task (runTaskManagerTasks, whatever the app's state).
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const show = !isDataOnlyPush(notification.request.content.data);
    return {
      shouldShowBanner: show,
      shouldShowList: show,
      shouldPlaySound: show,
      shouldSetBadge: false,
    };
  },
});

/** Asks once (Android 13+ shows the system prompt); later calls just report the answer. */
export async function allowNotifications(): Promise<boolean> {
  await ensureChannels();
  await ensureCategories();
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) {
    void registerPush();
    return true;
  }
  if (!current.canAskAgain) return false;
  const granted = (await Notifications.requestPermissionsAsync()).granted;
  if (granted) void registerPush();
  return granted;
}

/** After sign-in and at launch: register for server push if notifications are already allowed. */
export async function syncPush(): Promise<void> {
  await ensureChannels().catch(() => undefined); // Android needs a channel before a token
  await ensureCategories();
  await registerPush();
}

async function show(channelId: string, content: Notifications.NotificationContentInput) {
  try {
    await ensureChannels();
    const color = notificationColour((await loadPrefs()).theme);
    await Notifications.scheduleNotificationAsync({
      content: { ...content, color },
      trigger: { channelId },
    });
  } catch {
    // Notifications are a convenience: the same information is on screen in the app.
  }
}

/** Opened from a notification: where to go. Read by the root layout. */
export interface NotificationData {
  url: NotificationRoute;
}

export async function notifyFollowRequest(viewer: Pick<Viewer, "name" | "kind">): Promise<void> {
  if (!(await loadPrefs()).followRequests) return;
  return show(CHANNELS.requests, {
    ...followRequestNotice(viewer),
    data: { url: "/live" } satisfies NotificationData,
  });
}

export async function notifyShareEnded(reason: string | null): Promise<void> {
  if (!(await loadPrefs()).shareStatus) return;
  return show(CHANNELS.status, {
    title: "Live location sharing ended",
    body: endedMessage(reason),
    data: { url: "/live" } satisfies NotificationData,
  });
}

/**
 * The server is refusing this phone's location for a share, so the people following see no
 * position. Sent once per problem, whatever the switches say: the share isn't working.
 */
export async function notifySendProblem(problem: "clock" | "refused"): Promise<void> {
  return show(CHANNELS.status, {
    ...sendProblemNotice(problem),
    data: { url: "/live" } satisfies NotificationData,
  });
}

/**
 * The server ended the sign-in while this phone was sharing, and sharing stopped. Whatever the
 * switches say, like a send problem: the student must know their location went quiet. No
 * route of its own: a tap opens Today, which sends a signed-out student to sign-in (and why).
 */
export async function notifySignedOutSharing(): Promise<void> {
  return show(CHANNELS.status, { ...SIGNED_OUT_SHARING });
}

/**
 * Make the scheduled reminders match the current outing (null: none open). Called whenever the
 * outing is loaded, so a change made on the web is picked up the next time the app opens.
 * `leave`: the outing is a home leave (its own wording: no "I'm back" on leave).
 */
export async function syncReturnReminders(
  expectedReturnAt: string | null,
  leave = false,
): Promise<void> {
  try {
    await Notifications.cancelScheduledNotificationAsync(RETURN_SOON);
    await Notifications.cancelScheduledNotificationAsync(RETURN_DUE);
    // Viewing as another role (developers): no reminders from a preview.
    const prefs = await loadPrefs();
    const enabled = prefs.returnReminders && !(await loadViewAs());
    const plan = enabled ? returnReminders(expectedReturnAt, Date.now(), leave) : [];
    if (plan.length === 0) return;
    await ensureChannels();
    if (!(await Notifications.getPermissionsAsync()).granted) return;
    for (const r of plan) {
      await Notifications.scheduleNotificationAsync({
        identifier: r.id,
        content: {
          title: r.title,
          body: r.body,
          data: { url: "/today" } satisfies NotificationData,
          color: notificationColour(prefs.theme),
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: r.at,
          channelId: CHANNELS.reminders,
        },
      });
    }
  } catch {
    // Same as above: reminders help, they are not the record.
  }
}

/**
 * Takes board notifications for posts that are no longer up out of the notification shade
 * (ended, or taken down by the office). `active`: the board as just loaded; `asked`: when it
 * was asked for (Date.now() just before the request), so a push that landed while the answer
 * was on its way stays. Never throws.
 */
export async function dismissStaleBoardNotifications(
  active: BoardPost[],
  asked: number,
): Promise<void> {
  try {
    if (await loadViewAs()) return; // a preview's board isn't this phone's
    const presented = await Notifications.getPresentedNotificationsAsync();
    const shown = presented.map(({ request, date }) => {
      const url = (request.content.data as { url?: unknown } | null)?.url;
      return {
        identifier: request.identifier,
        title: request.content.title,
        url: typeof url === "string" ? url : null,
        date,
      };
    });
    for (const identifier of staleBoardNotifications(shown, active, asked)) {
      await Notifications.dismissNotificationAsync(identifier);
    }
  } catch {
    // Tidying the shade is a convenience; the board itself is the record.
  }
}

/**
 * Opens the screen a tapped notification points at, including the tap that launched the app.
 * Waits until signed in, so a tap that launched the app is handled after sign-in, not lost.
 * Every server push names its screen in `url` (escalations open Escalations); one without a
 * known `url` opens Today. An "app updated" announcement checks for the update instead (see
 * UpdatePrompt), and its Changelog button opens What's new.
 */
export function useNotificationRoutes(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const last = Notifications.getLastNotificationResponse();
    if (last) openResponse(last, false);
    const subscription = Notifications.addNotificationResponseReceivedListener((response) =>
      openResponse(response, true),
    );
    return () => subscription.remove();
  }, [enabled]);
}

/**
 * One tapped notification or button. `live`: it came while the app was running (the
 * listener), not as the press that launched it (Expo keeps that one for the next launch).
 *
 * A late check's button: both open the app (plan.ts), so a locked phone asks for the unlock
 * first, and only the app answers (the background task never does). On Android 12 and up the
 * press went through that unlock, so it is answered here: in place when the app was open
 * (`live`), on Today when it launched the app. On Android 7 to 11 a button can start the app
 * without the unlock (plan.ts pressAnswers), so the press only opens Today, where the person
 * answers on screen.
 */
export function openResponse(response: Notifications.NotificationResponse, live: boolean): void {
  Notifications.clearLastNotificationResponse(); // handled: don't reopen on the next mount
  const { identifier, content } = response.notification.request;
  const answer = lateAnswer(response.actionIdentifier, identifier);
  if (answer) {
    const inPlace = pressAnswers(Platform.OS, Platform.Version);
    if (inPlace) void answerLateCheck(answer);
    // In place, answerLateCheck tells Today itself (useLateCheckAnswered).
    else if (live) notificationOpened();
    if (!live || !inPlace) router.navigate("/today");
    return;
  }
  // Before routing: the screen on top now reloads (a tap for it changes no focus); one that
  // gains focus from the navigation loads through useData as usual. Not for the press that
  // launched the app: every screen is loading for the first time then.
  if (live) notificationOpened();
  const target = tapTarget(content.data, response.actionIdentifier);
  if (target.to === "update") openAnnouncedUpdate();
  else if (target.to === "whats-new") router.navigate(WHATS_NEW);
  else if (target.route === BOARD_ROUTE) {
    // Which post: the board then says so when it's no longer up.
    router.navigate({
      pathname: BOARD_ROUTE,
      params: boardTapParams(identifier, content.title),
    });
  } else router.navigate(target.route);
}
