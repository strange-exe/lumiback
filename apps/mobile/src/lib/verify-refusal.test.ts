import { CHANGED_SINCE, verifyRefusal } from "./verify-refusal";

const MISMATCH =
  "That password doesn't match this sign-up. Check it, or sign up again to get a new code.";
const RESTART =
  "This email was signed up again with a different password, so this code can't finish the " +
  "sign-up. Sign up again to get a new code.";

describe("what the code screen says when a sign-up can't be finished", () => {
  it("doesn't ask to check a password the screen never showed", () => {
    // The password kept from the sign-up form went with the code: there is no field to check,
    // so the only way on is to sign up again.
    expect(verifyRefusal("signup_password_mismatch", MISMATCH, true)).toEqual({
      message: CHANGED_SINCE,
      signUpAgain: true,
    });
    expect(CHANGED_SINCE).not.toMatch(/check/i);
  });

  it("keeps the server's words for a password typed on the screen", () => {
    expect(verifyRefusal("signup_password_mismatch", MISMATCH, false)).toEqual({
      message: MISMATCH,
      signUpAgain: true,
    });
  });

  it("offers to sign up again after a sign-up that held two passwords", () => {
    for (const kept of [true, false]) {
      expect(verifyRefusal("signup_restart", RESTART, kept)).toEqual({
        message: RESTART,
        signUpAgain: true,
      });
    }
  });

  it("leaves other answers as they are", () => {
    for (const code of [undefined, "login_locked"]) {
      expect(verifyRefusal(code, "Invalid or expired code", true)).toEqual({
        message: "Invalid or expired code",
        signUpAgain: false,
      });
    }
  });
});
