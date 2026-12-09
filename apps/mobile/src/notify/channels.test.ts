import { Platform } from "react-native";

import { ensureChannels } from "@/notify/channels";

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
});

it("makes them once", async () => {
  await ensureChannels();
  expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
});
