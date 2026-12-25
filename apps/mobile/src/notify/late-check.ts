import * as Notifications from "expo-notifications";
import { useEffect, useRef } from "react";

import { api, ApiError } from "@/lib/api";
import { CHANNELS, ensureCategories, ensureChannels } from "@/notify/channels";
import {
  LATE_CHECK_CATEGORY,
  lateAnswerOutcome,
  lateCheckFromTask,
  refusedNewFields,
  SAFETY_CHANNEL,
  type LateAnswer,
  type LateReply,
} from "@/notify/plan";

/**
 * The late check ("Are you OK?" 30 minutes past the return time) with an On my way button that
 * answers it without opening the app, and I'm safe, which opens the app (after the unlock, from
 * a locked screen) and answers there. Once the server's LATE_CHECK_DRAWN_BY_APP is
 * on (after a test on a real phone closed, in the background and open), phones that register
 * with draws_checks (push.ts) get it data-only, and the background task (update-task.ts) draws
 * it here: Android would draw a visible push itself while the app is closed, without the
 * buttons (the same reason as the update notice). Until then, and for older apps, it is the
 * visible push, which opens Today.
 *
 * On my way runs in the background task when the app isn't open and in the app's listener when
 * it is; I'm safe always runs in the app (notify.ts openResponse); both end here. It answers
 * through the same late-reply API as Today's buttons, for the alert's own outing, then replaces
 * the notice with what happened.
 * Every function here never throws: a background task must not, and Today still has the
 * buttons.
 */

export async function drawLateCheck(taskData: unknown): Promise<void> {
  try {
    const check = lateCheckFromTask(taskData);
    if (!check) return; // an update, a button press, or a malformed push
    // The server sends it data-only only to phones that made the channel: drawing must not
    // wait on making it again.
    await ensureChannels().catch(() => undefined);
    await ensureCategories();
    await Notifications.scheduleNotificationAsync({
      identifier: check.identifier, // the outing's tag: a repeat replaces it
      content: {
        title: check.title,
        body: check.body,
        data: check.data,
        categoryIdentifier: LATE_CHECK_CATEGORY,
      },
      trigger: { channelId: SAFETY_CHANNEL },
    });
  } catch {
    // Nothing more to do here: Today shows the same question when the app is opened.
  }
}

// Answers on their way, by notice: the task and the open app's listener can both be told of
// one press when the app runs in the background.
const answering = new Set<string>();

// Screens to tell when an answer went in (or there was nothing to answer): answered from the
// shade, Today changes neither focus nor AppState, so it would still ask "Are you OK?".
const answered = new Set<() => void>();

/** Calls `onAnswered` while mounted, after each late-check answer the API took or didn't need. */
export function useLateCheckAnswered(onAnswered: () => void): void {
  const latest = useRef(onAnswered);
  useEffect(() => {
    latest.current = onAnswered;
  }, [onAnswered]);
  useEffect(() => {
    const listener = (): void => latest.current();
    answered.add(listener);
    return () => {
      answered.delete(listener);
    };
  }, []);
}

export async function answerLateCheck(answer: LateAnswer): Promise<void> {
  if (answering.has(answer.identifier)) return;
  answering.add(answer.identifier);
  try {
    const reply = (body: { reply: LateReply; outing_id?: string }): Promise<unknown> =>
      api("/outings/current/late-reply", {
        method: "POST",
        body,
        self: true, // this phone's own account (the push was for it), never a viewed role
      });
    let status: number | null = null;
    try {
      await reply({ reply: answer.reply, outing_id: answer.outingId }).catch((error: unknown) => {
        if (!refusedNewFields(error)) throw error;
        // An API deployed before this app's release: answer as Today's buttons do (that API
        // can't tell an earlier trip's alert apart anyway).
        return reply({ reply: answer.reply });
      });
    } catch (error) {
      status = error instanceof ApiError ? error.status : 0;
    }
    const outcome = lateAnswerOutcome(answer.reply, status);
    const quiet = outcome.kind === "sent" || outcome.kind === "moot";
    if (quiet) {
      answered.forEach((listener) => {
        try {
          listener();
        } catch {
          // A screen's refresh never stops the notice from saying what happened.
        }
      });
    }
    await ensureChannels().catch(() => undefined);
    await Notifications.scheduleNotificationAsync({
      identifier: answer.identifier, // replaces the alert in place
      content: {
        title: outcome.title,
        body: outcome.body,
        data: { url: "/today" },
        // Not sent: the same buttons, to try again.
        ...(outcome.kind === "retry" ? { categoryIdentifier: LATE_CHECK_CATEGORY } : {}),
      },
      // Sent or nothing to answer: no pop-up ("Sharing and requests", default importance).
      // Not sent: still a safety alert.
      trigger: { channelId: quiet ? CHANNELS.status : SAFETY_CHANNEL },
    });
  } catch {
    // Never throw out of a background task; Today still has the buttons.
  } finally {
    answering.delete(answer.identifier);
  }
}
