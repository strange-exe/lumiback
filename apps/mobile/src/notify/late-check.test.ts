import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { ApiError } from "@/lib/api";
import { answerLateCheck, drawLateCheck, useLateCheckAnswered } from "@/notify/late-check";
import {
  LATE_CHECK_ACTIONS,
  LATE_CHECK_CATEGORY,
  lateAnswer,
  lateAnswerFromTask,
  lateAnswerOutcome,
  lateCheckFromTask,
  pressAnswers,
  SAFETY_CHANNEL,
} from "@/notify/plan";

/**
 * The late check ("Are you OK?" at 30 minutes late) with On my way and I'm safe, which both
 * open the app (so a locked phone asks for the unlock first) and answer there. With the
 * server's LATE_CHECK_DRAWN_BY_APP on, it sends it data-only to apps that draw it
 * (draws_checks), the background task draws it on Safety alerts, and a button press posts the
 * existing late-reply for the alert's own outing.
 */

// jest.mock factories are hoisted: they may read only `mock`-prefixed variables, when called.
jest.mock("expo-notifications", () => ({
  AndroidImportance: { MAX: 5, HIGH: 4, DEFAULT: 3 },
  setNotificationChannelAsync: jest.fn(async () => undefined),
  setNotificationCategoryAsync: jest.fn(async () => ({})),
  scheduleNotificationAsync: jest.fn(async () => "id"),
}));
jest.mock("@/lib/api", () => {
  class MockApiError extends Error {
    status: number;
    detail: string;
    issues: unknown[];
    constructor(mockStatus: number, mockDetail: string, _problem = null, mockIssues = []) {
      super(`${mockStatus}: ${mockDetail}`);
      this.status = mockStatus;
      this.detail = mockDetail;
      this.issues = mockIssues;
    }
  }
  return { api: jest.fn(async () => ({})), ApiError: MockApiError };
});

const Notifications = jest.requireMock<{
  setNotificationCategoryAsync: jest.Mock;
  scheduleNotificationAsync: jest.Mock;
}>("expo-notifications");
const { api } = jest.requireMock<{ api: jest.Mock }>("@/lib/api");

const OUTING = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const sent = {
  lumiback: "late_check",
  title: "Return overdue: 31 min",
  body: "Are you OK? Tap to confirm. No response in 10 min escalates to the hostel office.",
  tag: `late:${OUTING}`,
  url: "/today",
};
const handed = (data: unknown): unknown => ({
  notification: null,
  data: { dataString: JSON.stringify(data), body: JSON.stringify(data) },
});
// A button press, as Expo hands it to the background task (NotificationSerializer.toBundle).
const pressed = (action: string, identifier = `late:${OUTING}`): unknown => ({
  actionIdentifier: action,
  notification: { request: { identifier, content: { title: sent.title } }, date: 0 },
});

beforeEach(() => {
  Notifications.scheduleNotificationAsync.mockClear();
  api.mockReset();
  api.mockResolvedValue({});
});

describe("reading what Expo hands over", () => {
  it("reads a data-only late check, keeping its outing's tag", () => {
    expect(lateCheckFromTask(handed(sent))).toEqual({
      identifier: `late:${OUTING}`,
      title: sent.title,
      body: sent.body,
      data: { url: "/today" },
    });
  });

  it("reads nothing else: an update, a bad tag, no title, bad JSON, a button press", () => {
    expect(lateCheckFromTask(handed({ ...sent, lumiback: "app_update" }))).toBeNull();
    expect(lateCheckFromTask(handed({ ...sent, tag: "late:not-an-id" }))).toBeNull();
    expect(lateCheckFromTask(handed({ ...sent, tag: `late:${OUTING}/x` }))).toBeNull();
    expect(lateCheckFromTask(handed({ ...sent, title: " " }))).toBeNull();
    expect(lateCheckFromTask({ data: { dataString: "{" } })).toBeNull();
    expect(lateCheckFromTask(pressed("safe"))).toBeNull();
    expect(lateCheckFromTask(undefined)).toBeNull();
  });

  it("maps each button to its answer and the alert's outing", () => {
    expect(lateAnswer("safe", `late:${OUTING}`)).toEqual({
      identifier: `late:${OUTING}`,
      reply: "safe",
      outingId: OUTING,
    });
    expect(lateAnswer("on_my_way", `late:${OUTING.toUpperCase()}`)?.outingId).toBe(OUTING);
    expect(lateAnswerFromTask(pressed("on_my_way"))?.reply).toBe("on_my_way");
  });

  it("answers nothing for a plain tap, another notice's button, or another tag", () => {
    expect(lateAnswer("expo.modules.notifications.actions.DEFAULT", `late:${OUTING}`)).toBeNull();
    expect(lateAnswer("update", `late:${OUTING}`)).toBeNull();
    expect(lateAnswer("safe", "lumiback-update")).toBeNull();
    expect(lateAnswer("safe", `escalation:${OUTING}`)).toBeNull();
    expect(lateAnswerFromTask(handed(sent))).toBeNull();
    expect(lateAnswerFromTask(undefined)).toBeNull();
  });

  it("both buttons open the app, so a locked phone asks for the unlock first (Android 12+)", () => {
    // Audit run-25 NV: On my way used to answer in the background, from a locked screen too.
    expect(LATE_CHECK_ACTIONS.map((a) => [a.identifier, a.options.opensAppToForeground])).toEqual([
      ["on_my_way", true],
      ["safe", true],
    ]);
    expect(LATE_CHECK_CATEGORY).toMatch(/^[a-z_]+$/); // Android drops ':' and '-'
  });

  it("answers from a press only where opening the app needs the unlock", () => {
    expect(pressAnswers("android", 31)).toBe(true); // Android 12
    expect(pressAnswers("android", 35)).toBe(true);
    expect(pressAnswers("android", 30)).toBe(false); // Android 11: may start behind the lock
    expect(pressAnswers("android", 24)).toBe(false);
    expect(pressAnswers("ios", "18.0")).toBe(false);
  });

  it("says what became of the answer", () => {
    expect(lateAnswerOutcome("safe", null)).toMatchObject({
      kind: "sent",
      body: "The hostel office knows you're safe.",
    });
    expect(lateAnswerOutcome("on_my_way", null).body).toBe(
      "The hostel office knows you're on your way.",
    );
    // Back already, or an earlier trip's alert: nothing to answer.
    expect(lateAnswerOutcome("safe", 404).kind).toBe("moot");
    expect(lateAnswerOutcome("safe", 409).kind).toBe("moot");
    // Offline, a sleeping server, too many requests: try again from the same notice.
    for (const status of [0, 429, 500, 503])
      expect(lateAnswerOutcome("safe", status).kind).toBe("retry");
    // Only no answer at all is "couldn't be reached": a server that answered with an error
    // isn't the phone's connection.
    expect(lateAnswerOutcome("safe", 0).body).toBe(
      "Lumiback couldn't be reached. Try again, or tap to answer in the app.",
    );
    for (const status of [422, 429, 500, 503])
      expect(lateAnswerOutcome("safe", status).body).toBe(
        "Lumiback couldn't take your answer just now. Try again, or tap to answer in the app.",
      );
    // Signed out: the buttons can't work, the app can.
    expect(lateAnswerOutcome("safe", 401).kind).toBe("open");
  });
});

describe("drawing and answering", () => {
  it("draws the late check on Safety alerts with its buttons, replacing the outing's notice", async () => {
    await drawLateCheck(handed(sent));
    expect(Notifications.setNotificationCategoryAsync).toHaveBeenCalledWith(LATE_CHECK_CATEGORY, [
      ...LATE_CHECK_ACTIONS,
    ]);
    expect(Notifications.scheduleNotificationAsync.mock.calls).toEqual([
      [
        {
          identifier: `late:${OUTING}`,
          content: {
            title: sent.title,
            body: sent.body,
            data: { url: "/today" },
            categoryIdentifier: LATE_CHECK_CATEGORY,
          },
          trigger: { channelId: SAFETY_CHANNEL },
        },
      ],
    ]);
  });

  it("draws nothing for anything else, and never throws", async () => {
    await drawLateCheck(handed({ ...sent, lumiback: "app_update" }));
    await drawLateCheck(pressed("safe"));
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
    Notifications.scheduleNotificationAsync.mockRejectedValueOnce(new Error("no permission"));
    await expect(drawLateCheck(handed(sent))).resolves.toBeUndefined();
  });

  it("posts the answer for the alert's outing, then says it was sent", async () => {
    await answerLateCheck({ identifier: `late:${OUTING}`, reply: "safe", outingId: OUTING });
    expect(api).toHaveBeenCalledWith("/outings/current/late-reply", {
      method: "POST",
      body: { reply: "safe", outing_id: OUTING },
      self: true, // this phone's own account, even while a developer views as another role
    });
    const shown = onlyShown();
    expect(shown.identifier).toBe(`late:${OUTING}`); // replaces the alert in place
    expect(shown.content).toEqual({
      title: "Answer sent",
      body: "The hostel office knows you're safe.",
      data: { url: "/today" },
    });
    // No pop-up for a confirmation: the "Sharing and requests" channel (default importance).
    expect(shown.trigger).toEqual({ channelId: "share-status" });
  });

  it("keeps the alert and its buttons when the answer couldn't be sent", async () => {
    api.mockRejectedValueOnce(new ApiError(0, "offline"));
    await answerLateCheck({ identifier: `late:${OUTING}`, reply: "on_my_way", outingId: OUTING });
    const shown = onlyShown();
    expect(shown.content.title).toBe("Your answer wasn't sent");
    expect(shown.content.categoryIdentifier).toBe(LATE_CHECK_CATEGORY);
    expect(shown.content.data).toEqual({ url: "/today" }); // a tap still opens Today
    expect(shown.trigger).toEqual({ channelId: SAFETY_CHANNEL });
  });

  it("says nothing needs answering for an earlier trip's alert", async () => {
    api.mockRejectedValueOnce(new ApiError(409, "That alert was for an earlier outing."));
    await answerLateCheck({ identifier: `late:${OUTING}`, reply: "safe", outingId: OUTING });
    const shown = onlyShown();
    expect(shown.content.title).toBe("No answer needed");
    expect(shown.content.categoryIdentifier).toBeUndefined();
    expect(shown.trigger).toEqual({ channelId: "share-status" });
  });

  /**
   * The student moved their return time later (Running late) after the check arrived: the API
   * says "You're not late yet." (409). The trip hasn't ended, so the notice mustn't say so.
   */
  it("says nothing needs answering when the return time has moved, without calling the trip ended", async () => {
    api.mockRejectedValueOnce(new ApiError(409, "You're not late yet."));
    await answerLateCheck({ identifier: `late:${OUTING}`, reply: "safe", outingId: OUTING });
    const shown = onlyShown();
    expect(shown.content.title).toBe("No answer needed");
    expect(shown.content.body).toBe(
      "Your trip has ended or its return time has changed. Open Lumiback to check.",
    );
  });

  /**
   * The app can reach phones before the API that knows outing_id is deployed: that API refuses
   * unknown fields (422 extra_forbidden). The answer then goes as Today's buttons send it.
   */
  it("answers without the outing when the server is older than the app", async () => {
    const msg = "Extra inputs are not permitted";
    api.mockRejectedValueOnce(
      new ApiError(422, msg, null, [{ type: "extra_forbidden", loc: ["body", "outing_id"], msg }]),
    );
    await answerLateCheck({ identifier: `late:${OUTING}`, reply: "safe", outingId: OUTING });
    expect(api.mock.calls.map((call) => (call[1] as { body: unknown }).body)).toEqual([
      { reply: "safe", outing_id: OUTING },
      { reply: "safe" },
    ]);
    expect(onlyShown().content.title).toBe("Answer sent");
  });

  it("doesn't drop the outing for any other refusal", async () => {
    const msg = "Input should be a valid UUID";
    api.mockRejectedValueOnce(
      new ApiError(422, msg, null, [{ type: "uuid_parsing", loc: ["body", "outing_id"], msg }]),
    );
    await answerLateCheck({ identifier: `late:${OUTING}`, reply: "safe", outingId: OUTING });
    expect(api).toHaveBeenCalledTimes(1); // never answers for a trip the alert wasn't about
    expect(onlyShown().content.title).toBe("Your answer wasn't sent");
  });

  it("sends a double press once, and never throws", async () => {
    let release: () => void = () => undefined;
    api.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    const answer = { identifier: `late:${OUTING}`, reply: "safe", outingId: OUTING } as const;
    const first = answerLateCheck(answer);
    await answerLateCheck(answer); // the task and the open app's listener, both told
    release();
    await first;
    expect(api).toHaveBeenCalledTimes(1);
    Notifications.scheduleNotificationAsync.mockRejectedValueOnce(new Error("no"));
    await expect(answerLateCheck(answer)).resolves.toBeUndefined();
  });
});

/**
 * Answered from the shade while Today is open: pulling the shade changes neither focus nor
 * AppState, so Today is told, and refetches instead of still asking "Are you OK?".
 */
describe("telling the open screen", () => {
  const answer = { identifier: `late:${OUTING}`, reply: "safe", outingId: OUTING } as const;
  let tree: ReactTestRenderer | null = null;
  afterEach(() => {
    if (tree) act(() => tree!.unmount());
    tree = null;
  });

  function Listening({ onAnswered }: { onAnswered: () => void }): null {
    useLateCheckAnswered(onAnswered);
    return null;
  }

  it("calls the screen back once the answer is in, or there was nothing to answer", async () => {
    const onAnswered = jest.fn();
    await act(async () => {
      tree = create(createElement(Listening, { onAnswered }));
    });
    await answerLateCheck(answer);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    api.mockRejectedValueOnce(new ApiError(404, "You're not out."));
    await answerLateCheck(answer);
    expect(onAnswered).toHaveBeenCalledTimes(2);
  });

  it("stays quiet when the answer wasn't sent, and after the screen is gone", async () => {
    const onAnswered = jest.fn();
    await act(async () => {
      tree = create(createElement(Listening, { onAnswered }));
    });
    api.mockRejectedValueOnce(new ApiError(0, "offline"));
    await answerLateCheck(answer);
    expect(onAnswered).not.toHaveBeenCalled();
    act(() => tree!.unmount());
    tree = null;
    await answerLateCheck(answer);
    expect(onAnswered).not.toHaveBeenCalled();
  });
});

interface Shown {
  identifier: string;
  content: { title: string; body: string; data: unknown; categoryIdentifier?: string };
  trigger: unknown;
}

/** The one notification drawn: the answer replaces the alert, nothing else is shown. */
function onlyShown(): Shown {
  const calls = Notifications.scheduleNotificationAsync.mock.calls as [Shown][];
  expect(calls).toHaveLength(1);
  return (calls[0] as [Shown])[0];
}
