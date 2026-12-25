import { Platform } from "react-native";

import { openResponse, syncPush, syncReturnReminders } from "@/notify/notify";
import {
  APP_UPDATE_ACTIONS,
  APP_UPDATE_CATEGORY,
  DEFAULT_TAP,
  LATE_CHECK_ACTIONS,
  LATE_CHECK_CATEGORY,
} from "@/notify/plan";

/**
 * Wave 5: the update announcement's Changelog and Update buttons are registered when the app
 * starts (syncPush), in JS only. If that fails, the channels and reminders still work, and the
 * next launch tries again.
 */

// jest.mock factories are hoisted: they may read only `mock`-prefixed variables, when called.
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock("expo-router", () => ({ router: { navigate: jest.fn() } }));
jest.mock("expo-constants", () => ({ expoConfig: { extra: { eas: { projectId: "p" } } } }));
jest.mock("expo-notifications", () => ({
  AndroidImportance: { HIGH: 4, DEFAULT: 3 },
  SchedulableTriggerInputTypes: { DATE: "date" },
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: "ExponentPushToken[test]" })),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  setNotificationCategoryAsync: jest.fn(async () => ({})),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  scheduleNotificationAsync: jest.fn(async () => "id"),
  clearLastNotificationResponse: jest.fn(),
}));
jest.mock("@/lib/api", () => ({ api: jest.fn(async () => undefined) }));
jest.mock("@/lib/session", () => ({ sessionGeneration: () => 0 }));
jest.mock("@/lib/prefs", () => ({
  loadPrefs: jest.fn(async () => ({
    followRequests: true,
    returnReminders: true,
    shareStatus: true,
    hostelBoard: true,
    theme: "gate",
  })),
}));

const Notifications = jest.requireMock<{
  setNotificationCategoryAsync: jest.Mock;
  scheduleNotificationAsync: jest.Mock;
}>("expo-notifications");
const { api } = jest.requireMock<{ api: jest.Mock }>("@/lib/api");
const { router } = jest.requireMock<{ router: { navigate: jest.Mock } }>("expo-router");

beforeEach(() => {
  jest.replaceProperty(Platform, "OS", "android");
});

// One test: the module keeps what it registered for the app's whole run.
it("registers the buttons at start; a failure stops nothing and is tried again", async () => {
  Notifications.setNotificationCategoryAsync.mockRejectedValueOnce(new Error("no"));
  await syncPush();
  expect(Notifications.setNotificationCategoryAsync).toHaveBeenCalledWith(APP_UPDATE_CATEGORY, [
    ...APP_UPDATE_ACTIONS,
  ]);
  // The failure didn't stop the channels or the reminders.
  await syncReturnReminders(new Date(Date.now() + 2 * 3_600_000).toISOString());
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalled();
  // Tried again at the next start, and kept once it worked: both sets of buttons.
  await syncPush();
  await syncPush();
  const ids = Notifications.setNotificationCategoryAsync.mock.calls.map((call) => call[0]);
  expect(ids.filter((id) => id === APP_UPDATE_CATEGORY)).toHaveLength(2);
  expect(Notifications.setNotificationCategoryAsync).toHaveBeenCalledWith(LATE_CHECK_CATEGORY, [
    ...LATE_CHECK_ACTIONS,
  ]);
  expect(ids.filter((id) => id === LATE_CHECK_CATEGORY)).toHaveLength(1);
});

const OUTING = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const response = (action: string, identifier = `late:${OUTING}`) =>
  ({
    actionIdentifier: action,
    notification: { request: { identifier, content: { data: { url: "/today" } } } },
  }) as unknown as Parameters<typeof openResponse>[0];

/**
 * With the app open, Android hands a late check's button to the app's listener, not to the
 * background task: the listener answers it. On my way reaching the app later (Expo keeps the
 * last press for the next launch) was answered by the task then: it only opens Today. I'm safe
 * opens the app, so the press that launched it is answered there.
 */
it("answers a late check's button pressed with the app open, without leaving the screen", async () => {
  api.mockClear();
  router.navigate.mockClear();
  openResponse(response("on_my_way"), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(api).toHaveBeenCalledWith("/outings/current/late-reply", {
    method: "POST",
    body: { reply: "on_my_way", outing_id: OUTING },
    self: true,
  });
  expect(router.navigate).not.toHaveBeenCalled();
});

it("answers I'm safe from the press that opened the app, on Today", async () => {
  api.mockClear();
  router.navigate.mockClear();
  openResponse(response("safe"), false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(api).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledWith("/outings/current/late-reply", {
    method: "POST",
    body: { reply: "safe", outing_id: OUTING },
    self: true,
  });
  expect(router.navigate).toHaveBeenCalledWith("/today");
});

it("never answers On my way again at the next launch, and taps still open their screen", () => {
  api.mockClear();
  router.navigate.mockClear();
  openResponse(response("on_my_way"), false);
  expect(api).not.toHaveBeenCalled();
  expect(router.navigate).toHaveBeenCalledWith("/today");
  openResponse(response(DEFAULT_TAP), true); // a plain tap on the late check
  expect(router.navigate).toHaveBeenLastCalledWith("/today");
  expect(api).not.toHaveBeenCalled();
});
