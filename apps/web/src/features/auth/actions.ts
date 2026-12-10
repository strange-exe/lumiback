"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { isDeviceId, signedOutNotice } from "@/features/account/devices";
import { changePasswordProblem, passwordChangedNotice } from "@/features/account/password";
import { isLinkToken } from "@/features/auth/link-token";
import { LINK_RESENT, linkSent, resetRequest } from "@/features/auth/reset-request";
import { endTabShare } from "@/features/auth/sign-out-share";
import { INTENT, RESEND, signInAfterVerify, verifyRequest } from "@/features/auth/verify-request";
import { ApiError, callBackend, visitorIp } from "@/lib/backend";
import { fieldErrorState } from "@/lib/field-errors";
import { safeNext } from "@/lib/safe-next";
import {
  accessToken,
  clearTokens,
  redirectToSignIn,
  refreshToken,
  storeTokens,
} from "@/lib/session";
import type { FormState, PasswordLinkInfo, TokenPair } from "@/lib/types";

function text(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function failure(error: unknown, fields?: Record<string, string>): FormState {
  // A validation refusal names its field, and the form marks that input (lib/field-errors.ts).
  if (error instanceof ApiError) return { ...fieldErrorState(error), code: error.code, fields };
  throw error; // unexpected: let the error boundary handle it
}

/**
 * The browser's User-Agent, for /auth/login to name this sign-in ("Chrome on Windows") in the
 * signed-in devices list. The backend keeps only that name, never the raw string.
 */
async function browserAgent(): Promise<string | undefined> {
  const agent = (await headers()).get("user-agent")?.trim();
  return agent ? agent.slice(0, 512) : undefined;
}

export async function signIn(_: FormState, form: FormData): Promise<FormState> {
  const email = text(form, "email").toLowerCase();
  const password = form.get("password");
  if (!email || typeof password !== "string" || !password) {
    return { error: "Enter your university email and password.", fields: { email } };
  }
  let tokens: TokenPair;
  try {
    tokens = await callBackend<TokenPair>("/auth/login", {
      method: "POST",
      body: { email, password, user_agent: await browserAgent() },
      clientIp: await visitorIp(),
    });
  } catch (error) {
    // 403 is either "Email not verified" (the form sends them on to enter their code, handing
    // the address over in this tab, never in the URL) or an account the hostel office turned
    // off, whose message is shown as the backend wrote it.
    if (
      error instanceof ApiError &&
      error.status === 403 &&
      error.detail === "Email not verified"
    ) {
      return { error: null, unverified: email, fields: { email } };
    }
    return failure(error, { email });
  }
  await storeTokens(tokens);
  // Back to the page that sent them here (an emailed link, a lapsed session), if it's ours.
  redirect(safeNext(form.get("next")) ?? "/home");
}

export async function register(_: FormState, form: FormData): Promise<FormState> {
  const fields = {
    name: text(form, "name"),
    email: text(form, "email").toLowerCase(),
    roll_no: text(form, "roll_no"),
  };
  try {
    await callBackend("/auth/register", {
      method: "POST",
      body: { ...fields, password: form.get("password"), roll_no: fields.roll_no || null },
      clientIp: await visitorIp(),
    });
  } catch (error) {
    return failure(error, fields);
  }
  // No redirect: the sign-up form asks for the code next, on the same page, where the password
  // just typed is still in memory to go with it (verifyEmail). Kept for "Sign up again".
  return { error: null, registered: fields.email, fields };
}

/**
 * The code and the password chosen at sign-up (see verify-request.ts): the inline step after
 * sign-up adds the password it kept; the standalone /verify page asks for it. A right code then
 * signs the student in with that same password and opens Today.
 */
export async function verifyEmail(_: FormState, form: FormData): Promise<FormState> {
  // The standalone page's email field keeps what was typed after a refusal.
  const fields = { email: text(form, "email") };
  const request = verifyRequest(form);
  if ("error" in request) return { error: request.error, fields };
  const { body } = request;
  try {
    await callBackend("/auth/verify-email", {
      method: "POST",
      body,
      clientIp: await visitorIp(),
    });
  } catch (error) {
    return failure(error, fields);
  }
  // Signed straight in with the password that just matched; if that is refused for now, the
  // form says the email is verified and offers sign-in (the address stays out of the URL).
  const clientIp = await visitorIp();
  const userAgent = await browserAgent();
  const tokens = await signInAfterVerify(() =>
    callBackend<TokenPair>("/auth/login", {
      method: "POST",
      body: { email: body.email, password: body.password, user_agent: userAgent },
      clientIp,
    }),
  );
  if (!tokens) return { error: null, verified: body.email };
  await storeTokens(tokens);
  redirect("/home");
}

export async function resendCode(_: FormState, form: FormData): Promise<FormState> {
  try {
    await callBackend("/auth/resend-verification", {
      method: "POST",
      body: { email: text(form, "email").toLowerCase() },
      clientIp: await visitorIp(),
    });
  } catch (error) {
    return failure(error);
  }
  return { error: null, notice: "If that account needs it, a new code is on its way." };
}

/** The verify form's one action: "Send a new code" sends intent=resend (verify-request.ts). */
export async function verifyOrResend(previous: FormState, form: FormData): Promise<FormState> {
  if (form.get(INTENT) !== RESEND) return verifyEmail(previous, form);
  // The address stays in its field (React resets a form once its action finishes).
  const fields = { email: text(form, "email") };
  return { ...(await resendCode(previous, form)), fields, resent: true };
}

export async function signOut(): Promise<void> {
  const access = await accessToken();
  // Ends this browser's live tab share (as yourself, so also while viewing as a role).
  if (access) await endTabShare(access, (path, options) => callBackend(path, options));
  const token = await refreshToken();
  if (token) {
    // Revoke on the server too; a failure here must not keep the student signed in locally.
    await callBackend("/auth/logout", { method: "POST", body: { refresh_token: token } }).catch(
      () => undefined,
    );
  }
  await clearTokens();
  redirect("/");
}

/**
 * Permanently delete the signed-in account. The backend checks the password again (a session
 * left open on a shared laptop isn't enough) and erases everything tied to the account.
 */
export async function deleteAccount(_: FormState, form: FormData): Promise<FormState> {
  const fields = { confirm: text(form, "confirm") };
  if (fields.confirm.toLowerCase() !== "delete") {
    return { error: 'Type "delete" to confirm.', fields };
  }
  const password = form.get("password");
  if (typeof password !== "string" || !password) return { error: "Enter your password.", fields };
  const token = await accessToken();
  if (!token) return redirectToSignIn();
  try {
    await callBackend("/auth/delete-account", { method: "POST", token, body: { password } });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return redirectToSignIn();
    return failure(error, fields);
  }
  await clearTokens();
  redirect("/sign-in?deleted=1");
}

// ---------- signed-in devices (a lost phone) ----------

/** A device action's result failed: a lost session goes to sign in, the rest is shown. */
async function deviceFailure(error: unknown): Promise<FormState> {
  if (error instanceof ApiError && error.status === 401) return redirectToSignIn();
  return failure(error);
}

/** Signs one other device out at once: its sign-in stops working on its next request. */
export async function signOutDevice(_: FormState, form: FormData): Promise<FormState> {
  const id = form.get("device_id");
  if (!isDeviceId(id)) return { error: "That device couldn't be found. Reload the page." };
  // Only for the message, shown to this same person as text.
  const name = text(form, "device_name").slice(0, 80) || "that device";
  const token = await accessToken();
  if (!token) return redirectToSignIn();
  try {
    await callBackend(`/auth/devices/${id}`, { method: "DELETE", token });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      revalidatePath("/account"); // already gone (signed out elsewhere): refresh the list
      return { error: null, notice: `${name} was already signed out.` };
    }
    return deviceFailure(error);
  }
  revalidatePath("/account");
  return { error: null, notice: `Signed out of ${name}.` };
}

/** Every device except this one. 409: this device signed in before devices were named. */
export async function signOutOtherDevices(_: FormState): Promise<FormState> {
  const token = await accessToken();
  if (!token) return redirectToSignIn();
  let count: number;
  try {
    ({ signed_out: count } = await callBackend<{ signed_out: number }>(
      "/auth/devices/sign-out-others",
      { method: "POST", token },
    ));
  } catch (error) {
    return deviceFailure(error);
  }
  revalidatePath("/account");
  return { error: null, notice: signedOutNotice(count) };
}

// ---------- changing the password while signed in ----------

/**
 * A new password, knowing the current one. The backend signs out every other device and keeps
 * this one, unless this sign-in is from before devices had ids (`still_signed_in: false`): then
 * it was revoked too, so the cookies go and the person signs in again with the new password.
 * Its 403 (wrong current password), 422 (a weak new one) and 429 messages are shown as written.
 * Passwords are never handed back to the form.
 */
export async function changePassword(_: FormState, form: FormData): Promise<FormState> {
  const current = form.get("current_password");
  const password = form.get("password");
  const problem = changePasswordProblem(current, password, form.get("confirm"));
  if (problem) return { error: problem };
  const token = await accessToken();
  if (!token) return redirectToSignIn();
  let result: { signed_out: number; still_signed_in: boolean };
  try {
    result = await callBackend("/auth/change-password", {
      method: "POST",
      token,
      body: { current_password: current, password },
      clientIp: await visitorIp(),
    });
  } catch (error) {
    return deviceFailure(error);
  }
  if (!result.still_signed_in) {
    await clearTokens();
    redirect("/sign-in?changed=1");
  }
  revalidatePath("/account");
  return { error: null, notice: passwordChangedNotice(result.signed_out) };
}

/**
 * Forgot password: the API emails a one-time link to /set-password, which does the rest. It
 * answers the same whether or not the account exists.
 */
export async function requestPasswordReset(_: FormState, form: FormData): Promise<FormState> {
  const request = resetRequest(form);
  if ("error" in request) return request;
  try {
    await sendResetLink(request.email);
  } catch (error) {
    return failure(error, { email: request.email });
  }
  return linkSent(request.email);
}

/** "Send a new link" on the sent page: stays on the page and says what happened. */
export async function resendPasswordReset(_: FormState, form: FormData): Promise<FormState> {
  const request = resetRequest(form);
  if ("error" in request) return { error: "Start again with your university email." };
  try {
    await sendResetLink(request.email);
  } catch (error) {
    return failure(error);
  }
  return { error: null, notice: LINK_RESENT };
}

async function sendResetLink(email: string): Promise<void> {
  await callBackend("/auth/forgot-password", {
    method: "POST",
    body: { email },
    clientIp: await visitorIp(),
  });
}

// ---------- set-password links (Forgot password, imported students, or sent by an admin) ----------

const LINK_GONE = "This link has expired or was already used.";

/** Whose link this is, so the page can greet them. `gone`: the link doesn't work any more. */
export type LinkLookup = { info: PasswordLinkInfo } | { error: string; gone: boolean };

/**
 * The page reads the token from the URL fragment and passes it here; it travels only in
 * request bodies (Server Action, then the backend's POST), never in a URL.
 */
export async function lookUpPasswordLink(token: string): Promise<LinkLookup> {
  if (!isLinkToken(token)) return { error: LINK_GONE, gone: true };
  try {
    const info = await callBackend<PasswordLinkInfo>("/auth/password-link", {
      method: "POST",
      body: { token },
      clientIp: await visitorIp(),
    });
    return { info: { name: info.name, email: info.email, invite: info.invite } };
  } catch (error) {
    if (error instanceof ApiError) {
      // Malformed, expired or used: the page's own line already says what to do next, so the
      // alert says only what is wrong (the API's sentence adds "Use Forgot password").
      if (error.status === 422 || error.status === 404) return { error: LINK_GONE, gone: true };
      return { error: error.detail, gone: false };
    }
    throw error;
  }
}

export interface SetPasswordState extends FormState {
  /** Set once the password is saved: the account's email, to sign in with. */
  email?: string | null;
  /** The link expired or was used meanwhile. */
  gone?: boolean;
}

export async function setPasswordWithLink(
  _: SetPasswordState,
  form: FormData,
): Promise<SetPasswordState> {
  const token = form.get("token");
  const password = form.get("password");
  const confirm = form.get("confirm");
  if (!isLinkToken(token)) return { error: LINK_GONE, gone: true };
  if (typeof password !== "string" || !password) return { error: "Choose a password." };
  if (password !== confirm) return { error: "The two passwords don't match. Type them again." };
  try {
    const done = await callBackend<{ email: string }>("/auth/set-password", {
      method: "POST",
      body: { token, password },
      clientIp: await visitorIp(),
    });
    return { error: null, email: done.email };
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.detail, gone: error.status === 404 };
    }
    throw error;
  }
}
