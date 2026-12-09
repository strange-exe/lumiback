import { notificationProblem, problemNotice } from "@/notify/plan";

/**
 * While a student is out, Today warns them when Lumiback's notifications can't reach them:
 * the "are you OK?" check comes by push (Life360 keeps a "notifications are off" banner on its
 * main screen for the same reason). The fix follows Android: ask again while it still can,
 * else open Android's settings.
 */

const allowed = { granted: true, canAskAgain: true, status: "granted" };

it("is quiet when notifications and the Safety alerts channel are on", () => {
  expect(notificationProblem(allowed, false)).toBeNull();
  // Back from Android settings with notifications allowed: the card goes away.
  expect(
    notificationProblem({ granted: true, canAskAgain: false, status: "granted" }, false),
  ).toBeNull();
});

it("asks again while Android still can, and sends to settings once it can't", () => {
  expect(
    notificationProblem({ granted: false, canAskAgain: true, status: "undetermined" }, false),
  ).toBe("ask");
  expect(notificationProblem({ granted: false, canAskAgain: false, status: "denied" }, false)).toBe(
    "blocked",
  );
});

/**
 * Android 13+: the notification permission can stay granted while the app's notifications are
 * switched off in Android's settings. expo-notifications 57.0.26
 * (NotificationPermissionsModule.getPermissionsWithPromiseImplApi33) then says status "denied"
 * with granted still true. Asking again shows no prompt (the permission is held), so only
 * Android's settings can turn them back on.
 */
it("sends to settings when the permission is held but Android has notifications off", () => {
  expect(notificationProblem({ granted: true, canAskAgain: true, status: "denied" }, false)).toBe(
    "blocked",
  );
});

it("warns when only the Safety alerts channel is off", () => {
  expect(notificationProblem(allowed, true)).toBe("safety-off");
  // Everything off says so first: allowing notifications is the first step.
  expect(
    notificationProblem({ granted: false, canAskAgain: true, status: "undetermined" }, true),
  ).toBe("ask");
});

it("names what can't reach them, and the action that fixes it", () => {
  expect(problemNotice("ask", false)).toEqual({
    title: "Notifications are off",
    body: "You won't get return reminders or the \"are you OK?\" check if you're late. With no answer, the hostel office may call you or your emergency contact.",
    action: "Allow notifications",
  });
  expect(problemNotice("blocked", false).action).toBe("Open Android settings");
  expect(problemNotice("safety-off", false)).toEqual({
    title: "Safety alerts are off",
    body: "Android is hiding Lumiback's safety alerts, so the \"are you OK?\" check can't reach you if you're late.",
    action: "Open Android settings",
  });
});

/**
 * Wardens and the office never get a late check: on their phones the Safety alerts channel
 * brings escalations, Help and call requests (Notification settings shows the card to them).
 */
it("names what can't reach staff: escalations, Help and call requests", () => {
  expect(problemNotice("safety-off", true)).toEqual({
    title: "Safety alerts are off",
    body: "Android is hiding Lumiback's safety alerts, so escalations, Help and call requests from students can't reach you.",
    action: "Open Android settings",
  });
  expect(problemNotice("blocked", true)).toEqual({
    title: "Notifications are off",
    body: "You won't get escalations, Help or call requests from students.",
    action: "Open Android settings",
  });
});
