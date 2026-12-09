import assert from "node:assert/strict";
import { test } from "node:test";

import { fieldErrorState, fieldSentence, formLevelError } from "./field-errors.ts";
import { ApiError } from "./api-error.ts";

test("each sign-up field's refusal says which field it is", () => {
  assert.equal(
    fieldSentence("name", "must contain a letter or digit"),
    "Name must contain a letter or digit.",
  );
  assert.equal(
    fieldSentence("name", "must not contain control or invisible formatting characters"),
    "Name must not contain control or invisible formatting characters.",
  );
  assert.equal(
    fieldSentence("roll_no", "String should have at most 32 characters"),
    "Roll number can be at most 32 characters.",
  );
  assert.equal(
    fieldSentence("roll_no", "must not contain control or invisible formatting characters"),
    "Roll number must not contain control or invisible formatting characters.",
  );
  assert.equal(
    fieldSentence("name", "String should have at least 1 character"),
    "Enter your name.",
  );
  assert.equal(
    fieldSentence(
      "email",
      "value is not a valid email address: An email address must have an @-sign.",
    ),
    "Enter a valid university email, like student_id@geu.ac.in.",
  );
});

test("the password check's own 'password' prefix becomes a sentence", () => {
  assert.equal(
    fieldSentence("password", "password must be at least 10 characters"),
    "Password must be at least 10 characters.",
  );
  assert.equal(fieldSentence("password", "password is too common"), "Password is too common.");
  assert.equal(
    fieldSentence("password", "password must not contain your name or email"),
    "Password must not contain your name or email.",
  );
});

test("an unknown field or wording keeps the API's words, with the label in front", () => {
  assert.equal(fieldSentence("name", "Something new."), "Name: Something new.");
  assert.equal(fieldSentence("gate_id", "must be a UUID"), "must be a UUID");
});

test("a message shown under its field isn't repeated at the bottom of the form", () => {
  assert.equal(
    formLevelError({ error: "Name must contain a letter or digit.", fieldErrors: { name: "x" } }, [
      "name",
      "email",
    ]),
    null,
  );
  assert.equal(
    formLevelError({ error: "Invalid email or password" }, ["email", "password"]),
    "Invalid email or password",
  );
  assert.equal(formLevelError({ error: null, fieldErrors: {} }, ["email"]), null);
});

test("a refusal about a field the form doesn't show stays on the form's own line", () => {
  // The step after sign-up: the email is a hidden input and the kept password has no field.
  const state = {
    error: "Password must be at least 10 characters.",
    fieldErrors: { password: "Password must be at least 10 characters." },
  };
  assert.equal(formLevelError(state, ["code"]), "Password must be at least 10 characters.");
  assert.equal(formLevelError(state, ["code", "password"]), null);
  assert.equal(
    formLevelError({ error: "x", fieldErrors: { email: "x", code: "y" } }, ["code"]),
    "x",
  );
});

test("a field refusal becomes form state that marks the field", () => {
  const error = new ApiError(422, "must contain a letter or digit", null, "name");
  assert.deepEqual(fieldErrorState(error), {
    error: "Name must contain a letter or digit.",
    fieldErrors: { name: "Name must contain a letter or digit." },
  });
  // Not about a known field: no field is marked and the message is kept.
  assert.deepEqual(fieldErrorState(new ApiError(401, "Invalid email or password")), {
    error: "Invalid email or password",
  });
});
