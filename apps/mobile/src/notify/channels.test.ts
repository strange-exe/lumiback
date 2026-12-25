import { Platform } from "react-native";

import { ensureChannels, syncLeaveChannels } from "@/notify/channels";
import { channelCopy } from "@/notify/plan";

jest.mock("expo-notifications", () => ({
  AndroidImportance: { MAX: 5, HIGH: 4, DEFAULT: 3 },
  setNotificationChannelAsync: jest.fn(async () => undefined),
}));

const Notifications = jest.requireMock<{ setNotificationChannelAsync: jest.Mock }>(
  "expo-notifications",
);

beforeEach(() => {
  jest.replaceProperty(Platform, "OS", "android");
  Notifications.setNotificationChannelAsync.mockClear();
});

afterEach(() => jest.restoreAllMocks());

// Runs first: the channels are made once per app run.
it("tries again after a failure, then makes the hostel board's channel last", async () => {
  Notifications.setNotificationChannelAsync.mockRejectedValueOnce(new Error("no"));
  await expect(ensureChannels()).rejects.toThrow("no");
  await ensureChannels();
  const ids = Notifications.setNotificationChannelAsync.mock.calls.map((call) => call[0]);
  // Last, so a phone that says board=true has every channel the server's pushes name.
  expect(ids.at(-1)).toBe("hostel-board");
  // Default importance (sound, no pop-up): Android fixes it when the channel is created.
  expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith("hostel-board", {
    name: "Hostel board",
    description: "New posts from your hostel office: timings, mess, laundry.",
    importance: 3,
  });
  // "Safety alerts": its own channel, so turning "Return reminders" off in Android's settings
  // never silences a late check, an escalation or a Help request. Made before the board's, so
  // a phone that says board=true (and safety=true, push.ts) has it.
  expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith("safety-alerts", {
    name: "Safety alerts",
    description:
      "The are-you-OK check when you're late, Help and call requests, escalations and recalls.",
    importance: 4, // HIGH: Android caps an app's MAX at HIGH
  });
  expect(ids.indexOf("safety-alerts")).toBeLessThan(ids.indexOf("hostel-board"));
  // The outing-only words, as before home leave existed.
  expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith("return-reminders", {
    name: "Return reminders",
    description: "Before and when you're due back from an outing.",
    importance: 4,
  });
  expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith("share-status", {
    name: "Sharing and requests",
    description:
      "When a live share ends on its own, and when the hostel office decides your outing request.",
    importance: 3,
  });
});

it("makes them once", async () => {
  await ensureChannels();
  expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
});

// Home leave ships switched off: Android's settings name it only on a campus that has it on.
it("says nothing about home leave until the campus has it switched on", async () => {
  expect(JSON.stringify(channelCopy(false))).not.toMatch(/leave/i);
  await syncLeaveChannels(false);
  expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
});

it("adds home leave to the two channels that carry its messages, keeping their ids", async () => {
  await syncLeaveChannels(true);
  // Same ids, names and importance: Android keeps the student's settings and updates the text.
  expect(Notifications.setNotificationChannelAsync.mock.calls).toEqual([
    [
      "return-reminders",
      {
        name: "Return reminders",
        description: "Before and when you're due back from an outing or home leave.",
        importance: 4,
      },
    ],
    [
      "share-status",
      {
        name: "Sharing and requests",
        description:
          "When a live share ends on its own, when the hostel office decides your outing request, and news about your home leave.",
        importance: 3,
      },
    ],
  ]);
  Notifications.setNotificationChannelAsync.mockClear();
  await syncLeaveChannels(true); // already says so
  expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
});

it("takes home leave out again when the campus switches it off", async () => {
  await syncLeaveChannels(false);
  const said = Notifications.setNotificationChannelAsync.mock.calls.map((call) => [
    call[0],
    (call[1] as { description: string }).description,
  ]);
  expect(said).toEqual([
    ["return-reminders", channelCopy(false).reminders],
    ["share-status", channelCopy(false).status],
  ]);
});

it("a failure is tried again on the next load, and never thrown", async () => {
  Notifications.setNotificationChannelAsync.mockRejectedValueOnce(new Error("no"));
  await expect(syncLeaveChannels(true)).resolves.toBeUndefined();
  Notifications.setNotificationChannelAsync.mockClear();
  await syncLeaveChannels(true);
  expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledTimes(2);
});
