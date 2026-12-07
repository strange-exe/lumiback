import { notificationProblem, problemNotice } from "@/notify/plan";

/**
 * While a student is out, Today warns them when Lumiback's notifications can't reach them:
 * the "are you OK?" check comes by push (Life360 keeps a "notifications are off" banner on its
 * main screen for the same reason). The fix follows Android: ask again while it still can,
 * else open Android's settings.
 */

const allowed = { granted: true, canAskAgain: true };

it("is quiet when notifications and the Safety alerts channel are on", () => {
  expect(notificationProblem(allowed, false)).toBeNull();
  // Back from Android settings with notifications allowed: the card goes away.
  expect(notificationProblem({ granted: true, canAskAgain: false }, false)).toBeNull();
});

it("asks again while Android still can, and sends to settings once it can't", () => {
  expect(notificationProblem({ granted: false, canAskAgain: true }, false)).toBe("ask");
  expect(notificationProblem({ granted: false, canAskAgain: false }, false)).toBe("blocked");
});

it("warns when only the Safety alerts channel is off", () => {
  expect(notificationProblem(allowed, true)).toBe("safety-off");
  // Everything off says so first: allowing notifications is the first step.
  expect(notificationProblem({ granted: false, canAskAgain: true }, true)).toBe("ask");
});

it("names what can't reach them, and the action that fixes it", () => {
  expect(problemNotice("ask")).toEqual({
    title: "Notifications are off",
    body: "You won't get return reminders or the \"are you OK?\" check if you're late. With no answer, the hostel office may call you or your emergency contact.",
    action: "Allow notifications",
  });
  expect(problemNotice("blocked").action).toBe("Open Android settings");
  expect(problemNotice("safety-off")).toEqual({
    title: "Safety alerts are off",
    body: "Android is hiding Lumiback's safety alerts, so the \"are you OK?\" check can't reach you if you're late.",
    action: "Open Android settings",
  });
});
