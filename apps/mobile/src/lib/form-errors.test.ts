import { ApiError, issuesOf } from "@/lib/api";
import { checkSignUp, fieldErrors, looksLikeEmail, SIGN_UP_FIELDS } from "@/lib/form-errors";

jest.mock("@/lib/config", () => ({ API_URL: "https://api.test" }));

const valid = {
  name: "Riya Sharma",
  email: "riya@geu.ac.in",
  password: "lanterns-at-dusk",
  rollNo: "",
};

describe("sign-up checks before sending", () => {
  it("passes a complete form", () => {
    expect(checkSignUp(valid)).toEqual({});
    expect(checkSignUp({ ...valid, rollNo: "2210123" })).toEqual({});
  });

  it("names every field that's wrong, in the server's own rules", () => {
    expect(checkSignUp({ name: "  ", email: "", password: "", rollNo: "" })).toEqual({
      name: "Enter your full name.",
      email: "Enter your university email.",
      password: "Choose a password.",
    });
    expect(checkSignUp({ ...valid, name: "--- ..." }).name).toBe(
      "Use at least one letter or digit.",
    );
    expect(checkSignUp({ ...valid, name: "a".repeat(101) }).name).toBe(
      "Use 100 characters or fewer.",
    );
    expect(checkSignUp({ ...valid, email: "riya@geu" }).email).toBe(
      "Enter the full email address, like student_id@geu.ac.in.",
    );
    expect(checkSignUp({ ...valid, password: "short1234" }).password).toBe(
      "Use at least 10 characters.",
    );
    expect(checkSignUp({ ...valid, password: "x".repeat(129) }).password).toBe(
      "Use 128 characters or fewer.",
    );
    expect(checkSignUp({ ...valid, rollNo: "1".repeat(33) }).rollNo).toBe(
      "Use 32 characters or fewer.",
    );
  });

  it("counts characters as the server does (code points, not UTF-16 units)", () => {
    // U+1F600 is one character to the server (Python len) but two UTF-16 units in JS.
    const emoji = (count: number) => String.fromCodePoint(0x1f600).repeat(count);
    expect(checkSignUp({ ...valid, password: emoji(128) })).toEqual({});
    expect(checkSignUp({ ...valid, password: emoji(129) }).password).toBe(
      "Use 128 characters or fewer.",
    );
    expect(checkSignUp({ ...valid, password: emoji(9) }).password).toBe(
      "Use at least 10 characters.",
    );
    expect(checkSignUp({ ...valid, name: `R${emoji(99)}` })).toEqual({});
    expect(checkSignUp({ ...valid, name: `R${emoji(100)}` }).name).toBe(
      "Use 100 characters or fewer.",
    );
    expect(checkSignUp({ ...valid, rollNo: emoji(32) })).toEqual({});
    expect(checkSignUp({ ...valid, rollNo: emoji(33) }).rollNo).toBe("Use 32 characters or fewer.");
  });

  it("never trims a password (the server never alters one)", () => {
    expect(checkSignUp({ ...valid, password: "  abcdefgh" })).toEqual({});
  });

  it("accepts a name in any script", () => {
    const hindi = String.fromCodePoint(0x0930, 0x093f, 0x092f, 0x093e);
    expect(checkSignUp({ ...valid, name: hindi })).toEqual({});
  });

  it("recognises a full email address", () => {
    expect(looksLikeEmail("name@gmail.com")).toBe(true);
    expect(looksLikeEmail("name@gmail")).toBe(false);
    expect(looksLikeEmail("name gmail.com")).toBe(false);
  });
});

/** A FastAPI 422 as the API client turns it into an ApiError. */
function invalid(detail: unknown[]): ApiError {
  const payload = { detail };
  return new ApiError(422, "x", null, issuesOf(payload));
}

describe("server refusals, under the right field", () => {
  it("keeps the validation list on the error", () => {
    const issue = { loc: ["body", "name"], msg: "String should have at least 1 character" };
    expect(issuesOf({ detail: [issue] })).toEqual([issue]);
    expect(issuesOf({ detail: "Taken" })).toEqual([]);
    expect(issuesOf({ detail: [{ msg: 1 }, "x", null] })).toEqual([]);
    expect(issuesOf(null)).toEqual([]);
  });

  it("puts a blank name, a symbol-only name and a long roll number in their own fields", () => {
    const error = invalid([
      {
        type: "string_too_short",
        loc: ["body", "name"],
        msg: "String should have at least 1 character",
        ctx: { min_length: 1 },
      },
      {
        type: "string_too_long",
        loc: ["body", "roll_no"],
        msg: "String should have at most 32 characters",
        ctx: { max_length: 32 },
      },
    ]);
    expect(fieldErrors(error, SIGN_UP_FIELDS)).toEqual({
      fields: { name: "Can't be blank.", rollNo: "Use 32 characters or fewer." },
      form: null,
    });
    const symbols = invalid([
      {
        type: "value_error",
        loc: ["body", "name"],
        msg: "Value error, must contain a letter or digit",
      },
    ]);
    expect(fieldErrors(symbols, SIGN_UP_FIELDS).fields).toEqual({
      name: "Must contain a letter or digit.",
    });
  });

  it("puts the whole-form password check under the password", () => {
    // RegisterIn checks the password after the model is built: the error has no field in loc.
    const error = invalid([
      { type: "value_error", loc: ["body"], msg: "Value error, password is too common" },
    ]);
    expect(fieldErrors(error, SIGN_UP_FIELDS)).toEqual({
      fields: { password: "This password is too common." },
      form: null,
    });
  });

  it("keeps the field as the subject of every whole-form password reason", () => {
    const reasons = {
      "password must not contain your name or email":
        "This password must not contain your name or email.",
      "password must be at least 10 characters": "This password must be at least 10 characters.",
    };
    for (const [msg, shown] of Object.entries(reasons)) {
      const error = invalid([{ type: "value_error", loc: ["body"], msg: `Value error, ${msg}` }]);
      expect(fieldErrors(error, SIGN_UP_FIELDS).fields).toEqual({ password: shown });
    }
  });

  it("says plainly when an email isn't valid", () => {
    const error = invalid([
      {
        type: "value_error",
        loc: ["body", "email"],
        msg: "value is not a valid email address: An email address must have an @-sign.",
      },
    ]);
    expect(fieldErrors(error, SIGN_UP_FIELDS).fields).toEqual({
      email: "Enter a valid email address.",
    });
  });

  it("finds nested fields (contacts) by their last name in loc", () => {
    const error = invalid([
      {
        type: "string_too_short",
        loc: ["body", "contacts", "emergency_relation"],
        msg: "String should have at least 1 character",
        ctx: { min_length: 1 },
      },
      {
        type: "value_error",
        loc: ["body", "contacts", "phone"],
        msg: "Value error, A phone number can only have digits.",
      },
    ]);
    expect(
      fieldErrors(error, { emergency_relation: "relation", phone: "phone" } as const).fields,
    ).toEqual({ relation: "Can't be blank.", phone: "A phone number can only have digits." });
  });

  it("leaves an error that belongs to no field for the form", () => {
    const unknown = invalid([{ type: "extra_forbidden", loc: ["body", "x"], msg: "Extra inputs" }]);
    expect(fieldErrors(unknown, SIGN_UP_FIELDS)).toEqual({ fields: {}, form: "Extra inputs." });
    expect(fieldErrors(new ApiError(409, "Already registered."), SIGN_UP_FIELDS)).toEqual({
      fields: {},
      form: "Already registered.",
    });
    expect(fieldErrors(new Error("boom"), SIGN_UP_FIELDS)).toEqual({
      fields: {},
      form: "Something went wrong. Try again.",
    });
  });
});
