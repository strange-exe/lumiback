import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState, Platform } from "react-native";

import { clearSafeReturn } from "@/gate/intent";
import { api, ApiError } from "@/lib/api";
import { endingByChoice, refusalWasChosen } from "@/lib/chosen-ending";
import { withDeadline } from "@/lib/deadline";
import { deviceLabel } from "@/lib/devices";
import { clearOfficeFilters } from "@/lib/office-filters";
import {
  clearTokens,
  onSignedOut,
  sessionGeneration,
  signedOutByServer,
  storedRefreshToken,
  storeTokens,
} from "@/lib/session";
import { clearTodayCache } from "@/lib/today-cache-store";
import type { Registered, ShareSession, TokenPair, User, ViewAsRole } from "@/lib/types";
import { clearViewAs, loadViewAs, parseViewAsRole, useViewAs, viewingAs } from "@/lib/view-as";
import { sendingShareIds, stopSending, stopSendingSignedOut } from "@/location/task";
import { syncPush, syncReturnReminders } from "@/notify/notify";
import { forgetPushToken, unregisterPush, watchPushToken } from "@/notify/push";

/** "offline": a session is stored but the launch check couldn't reach the server (no signal,
 * a 5xx or 429). The session is kept, nothing is stopped, and the app retries. */
type Status = "loading" | "signedOut" | "signedIn" | "offline";

/** While offline at launch, how often to try again on its own (also on returning to the app). */
const OFFLINE_RETRY_MS = 15_000;

/**
 * How long sign-out waits for the server (ending a share, removing the push token, revoking the
 * sign-in) before it signs out on this phone anyway. A proposal, not a measured value: long
 * enough for an awake server to answer, short enough that nobody walks away mid sign-out.
 */
export const SIGN_OUT_SERVER_MS = 8_000;

/** The most share ids /auth/logout/app-shares takes in one call (a phone sends one or two). */
const MAX_SHARES_ENDED = 10;

/**
 * Revoke the sign-in on the server too; a failure must not keep the student signed in here.
 * Each request keeps the usual deadline (long enough for a sleeping server to wake, about a
 * minute): sign-out waits for them at most SIGN_OUT_SERVER_MS, and after that nothing waits,
 * so a shorter one would only give up on a server that is waking (audit run-26).
 *
 * `unstopped`: shares this phone was sending that sign-out did not stop on the server. No
 * access token is left once it stops waiting, so the refresh token speaks for them: the server
 * ends only the owner's shares started in the app (a safe-return share keeps running). Before
 * logout, which revokes that token.
 */
async function revoke(token: string, unstopped: readonly string[]): Promise<void> {
  if (unstopped.length > 0) {
    await api<void>("/auth/logout/app-shares", {
      method: "POST",
      auth: false,
      body: { refresh_token: token, session_ids: unstopped.slice(0, MAX_SHARES_ENDED) },
    }).catch(() => undefined);
  }
  await api<void>("/auth/logout", {
    method: "POST",
    auth: false,
    body: { refresh_token: token },
  }).catch(() => undefined);
}

// Android's Platform.Version is the API level (34); Release is the "14" people know.
const release: unknown = (Platform.constants as { Release?: unknown } | undefined)?.Release;
const THIS_DEVICE = deviceLabel({
  OS: Platform.OS,
  Version: Platform.Version,
  release: typeof release === "string" ? release : undefined,
});

interface SignUp {
  name: string;
  email: string;
  password: string;
  rollNo: string;
}

interface AuthValue {
  status: Status;
  user: User | null;
  /**
   * The server ended the last session (not the student): sign-in says so. Until the next
   * sign-in, and across restarts.
   */
  signedOutByServer: boolean;
  signIn(email: string, password: string): Promise<void>;
  /** Starts a sign-up; the account exists only after verify(). */
  register(details: SignUp): Promise<Registered>;
  /**
   * Checks the emailed code, creates the account and signs in to it. Sends the password chosen
   * at sign-up (the server creates the account only with it): the one typed here, or else the
   * one kept in memory from register() for this address; with neither, it throws
   * SignUpPasswordNeeded and sends nothing.
   */
  verify(email: string, code: string, typedPassword?: string): Promise<void>;
  /** Whether register() kept this address's password in memory (false after a restart). */
  hasSignUpPassword(email: string): boolean;
  resend(email: string): Promise<void>;
  signOut(): Promise<void>;
  deleteAccount(password: string): Promise<void>;
  refreshUser(): Promise<void>;
  /** Offline at launch: try the stored session again. Resolves either way. */
  retry(): Promise<void>;
  /** Offline at launch: leave the kept session for the sign-in form (signIn forgets it). */
  switchAccount(): void;
}

/**
 * verify() had no password to send: none typed, and none kept from sign-up for this address
 * (the app restarted, or the kept one is another address's). The code screen asks for it.
 */
export class SignUpPasswordNeeded extends Error {
  constructor() {
    super("Enter the password you chose when you signed up.");
    this.name = "SignUpPasswordNeeded";
  }
}

const AuthContext = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>");
  return value;
}

/** Forget one student's local safety state: an armed safe-return intent, the share this phone
 * sends, and the "due back" reminders. Best effort; each step is idempotent. Resolves once the
 * location service has stopped. */
async function forgetStudentOnPhone(refused: boolean): Promise<void> {
  clearSafeReturn();
  // A session the server ended can't remove its token (that needs the session), and the
  // server stops pushing to a sign-in that ended. Forgetting it here keeps the location task
  // from skipping its local alerts on the belief that pushes still come.
  await forgetPushToken();
  void syncReturnReminders(null).catch(() => undefined);
  await clearTodayCache(); // Today offline's copy of their trip
  // Ended by the server: a share that was sending says it stopped, so it never just goes quiet.
  await (refused ? stopSendingSignedOut() : stopSending()).catch(() => undefined);
}

/**
 * Checks `/auth/me` against the role the app asked to view as. When the server didn't honour
 * it (no `viewing_as`, or another role), the app shows the developer's own view, so the stored
 * role is cleared and the banner never says otherwise. Returns the role `me` was loaded as.
 */
async function settleViewAs(as: ViewAsRole | null, me: User): Promise<ViewAsRole | null> {
  if (!as) return null;
  if (parseViewAsRole(me.viewing_as) === as) return as;
  await clearViewAs(as);
  return null;
}

/** Only the server refusing the session ends it, as in refresh(): not a 5xx or 429. */
function refusedSession(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function AuthProvider({ children }: { children: ReactNode }): ReactNode {
  const [status, setStatus] = useState<Status>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [refused, setRefused] = useState(false);
  // Kept in memory between "create account" and "enter the code" only: it goes with the code
  // (the account is created only with it) and signs the student in after verifying without
  // typing it again. Never written anywhere, never in router params, never logged.
  const pendingPassword = useRef<{ email: string; password: string } | null>(null);
  // Developer View as: which role `user` was loaded as (null: the developer's own), and the
  // load under way, so a View as change and a screen asking at once share one request.
  const loadedFor = useRef<ViewAsRole | null>(null);
  const userLoad = useRef<{ as: ViewAsRole | null; run: Promise<void> } | null>(null);

  const loadUser = useCallback(async () => {
    const as = await loadViewAs();
    const running = userLoad.current;
    if (running && running.as === as) return running.run;
    const run = (async () => {
      const me = await api<User>("/auth/me");
      // View as changed while this was loading: the load for the new role sets the user.
      if (viewingAs() !== as) return;
      loadedFor.current = await settleViewAs(as, me);
      setUser(me);
      setStatus("signedIn");
      void syncPush(); // skipped while viewing as a role (push.ts)
    })();
    userLoad.current = { as, run };
    try {
      await run;
    } finally {
      if (userLoad.current?.run === run) userLoad.current = null;
    }
  }, []);

  // The latest status for callbacks that outlive a render (a retry still in flight).
  const statusRef = useRef<Status>("loading");
  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  /** The launch check of a stored session, and its retries while offline. */
  const checkStored = useCallback(async () => {
    // Only while launching or offline: a sign-in or "use another account" since then wins.
    const stillChecking = (): boolean =>
      statusRef.current === "loading" || statusRef.current === "offline";
    try {
      const as = await loadViewAs();
      const me = await api<User>("/auth/me");
      if (!stillChecking()) return;
      loadedFor.current = await settleViewAs(as, me);
      setUser(me);
      setStatus("signedIn");
      void syncPush();
    } catch (error) {
      if (!stillChecking()) return;
      // A refusal ends the session. Offline, rate-limited or a server error keeps it, as
      // refresh() does: the student stays signed in (a safe-return share keeps sending) and
      // the app shows "Can't reach Lumiback" and tries again.
      if (refusedSession(error)) {
        await clearTokens("refused");
        setRefused(true);
        setStatus("signedOut");
      } else {
        setStatus("offline");
      }
    }
  }, []);

  useEffect(() => (status === "signedIn" ? watchPushToken() : undefined), [status]);

  // View as chosen, stopped, or ended by the server ("developers only"): load the role the app
  // now shows. A flow that already asked (refreshUser) shares that request.
  const viewAsRole = useViewAs();
  useEffect(() => {
    if (statusRef.current !== "signedIn" || loadedFor.current === viewAsRole) return;
    void loadUser().catch(() => undefined);
  }, [viewAsRole, loadUser]);

  useEffect(() => {
    const off = onSignedOut((reason) => {
      void clearViewAs(); // nobody views as a role once signed out
      void clearOfficeFilters(); // nor sees the last person's hostel choices
      setUser(null);
      setStatus("signedOut");
      if (reason === "refused") {
        // Asked now: a refusal that lands while the account is being deleted is the student's
        // own doing once the delete goes through, and sign-in then says nothing about it.
        void refusalWasChosen().then((chosen) => setRefused(!chosen));
      } else {
        setRefused(false);
      }
      // Also when the server ended the session (a refused refresh): nothing of this student
      // stays on the phone for the next one to sign in, best effort. (Stopping a share for a
      // refusal asks the same question before it posts its notice.)
      void forgetStudentOnPhone(reason === "refused");
    });
    void (async () => {
      if (!(await storedRefreshToken())) {
        // The session may have ended while no screen was open (the location task got the
        // refusal), so this listener never ran: clean up before anyone signs in, and say why.
        const byServer = await signedOutByServer();
        await forgetStudentOnPhone(byServer);
        setRefused(byServer);
        return setStatus("signedOut");
      }
      await checkStored();
    })();
    return off;
  }, [checkStored]);

  const retry = useCallback(async () => {
    if (statusRef.current === "offline") await checkStored();
  }, [checkStored]);

  const switchAccount = useCallback(() => {
    if (statusRef.current !== "offline") return;
    statusRef.current = "signedOut"; // a retry still in flight no longer applies
    setStatus("signedOut");
  }, []);

  // Offline at launch: try again every so often and whenever the student comes back to the app.
  useEffect(() => {
    if (status !== "offline") return;
    const timer = setInterval(() => void retry(), OFFLINE_RETRY_MS);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void retry();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [status, retry]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const tokens = await api<TokenPair>("/auth/login", {
        method: "POST",
        auth: false,
        // Names this phone in the signed-in devices list ("Lumiback app on Android 14").
        body: { email: email.trim().toLowerCase(), password, device: THIS_DEVICE },
      });
      // A session kept through a server error at launch (see above) may be another student's:
      // forget its local state and end it on the server before this one takes its place.
      const kept = await storedRefreshToken();
      if (kept) {
        // Waits for the location service, so no queued fix of theirs goes out with our tokens.
        await forgetStudentOnPhone(false);
        await api("/auth/logout", {
          method: "POST",
          auth: false,
          body: { refresh_token: kept },
        }).catch(() => undefined);
      }
      await clearViewAs(); // a new sign-in starts as itself
      await clearOfficeFilters(); // with its own office filters
      await storeTokens(tokens); // also forgets a refusal kept for the sign-in screen
      setRefused(false);
      // After the session changes: a Today load of the previous session still in flight then
      // sees a new generation and won't keep (or will undo) its write.
      await clearTodayCache(); // and no one else's trip kept for Today offline
      await loadUser();
    },
    [loadUser],
  );

  const register = useCallback(async (details: SignUp) => {
    const email = details.email.trim().toLowerCase();
    const result = await api<Registered>("/auth/register", {
      method: "POST",
      auth: false,
      body: {
        name: details.name.trim(),
        email,
        password: details.password,
        roll_no: details.rollNo.trim() || null,
      },
    });
    pendingPassword.current = { email, password: details.password };
    return result ?? { email, code_expires_in_minutes: 15 };
  }, []);

  const hasSignUpPassword = useCallback(
    (email: string) => pendingPassword.current?.email === email.trim().toLowerCase(),
    [],
  );

  const verify = useCallback(
    async (email: string, code: string, typedPassword?: string) => {
      const normalized = email.trim().toLowerCase();
      const pending = pendingPassword.current;
      // Audit run-17: the account is created only with the password sent here, so whoever
      // enters the code knows it. Never one kept for another address, and never no password:
      // the server still finishes some sign-ups on the code alone, for apps from before this.
      const password =
        typedPassword ?? (pending?.email === normalized ? pending.password : undefined);
      if (password === undefined) throw new SignUpPasswordNeeded();
      await api<User>("/auth/verify-email", {
        method: "POST",
        auth: false,
        body: { email: normalized, code: code.replace(/\s/g, ""), password },
      });
      pendingPassword.current = null; // kept through a wrong code, for the retry
      await signIn(normalized, password);
    },
    [signIn],
  );

  const resend = useCallback(async (email: string) => {
    await api("/auth/resend-verification", {
      method: "POST",
      auth: false,
      body: { email: email.trim().toLowerCase() },
    });
  }, []);

  const signOut = useCallback(async () => {
    // First, so everything below (the push token, shares, the logout call) goes out without the
    // read-only View as header.
    await clearViewAs();
    clearSafeReturn();
    // A share must not keep sending this phone's location (or keep its stored session) after
    // the student signs out. Best effort: a failure here never keeps them signed in.
    // Read before stopSending clears them.
    const sending = await sendingShareIds().catch((): string[] => []);
    await stopSending().catch(() => undefined);
    await syncReturnReminders(null).catch(() => undefined); // no "you're due back" for them

    // The server part runs while still signed in, under one deadline (SIGN_OUT_SERVER_MS): on a
    // stalled connection the phone signs out anyway when it passes. What is left of it then
    // must not run under a later sign-in: each call names this session (api() refuses it once
    // another is current), and nothing new starts once the wait is over.
    const session = sessionGeneration();
    const call = { session } as const;
    let waited = false;
    const mine = (): boolean => !waited && sessionGeneration() === session;
    let logoutSent = false;
    // Shares not yet ended on the server: an app share not stopped, or one whose source could
    // not be read (the server decides then). revoke() ends what is left with the refresh token.
    const unstopped = new Set(sending);
    const onServer = async (): Promise<void> => {
      // End a share started from this app on the server too, or viewers keep seeing the last
      // position. After the service stops, so the loop never reports it as "ended elsewhere".
      // A safe-return share stays: ending it would also cancel the contact's overdue email
      // while the student is still out (the website leaves it running as well).
      for (const id of sending) {
        if (!mine()) return;
        const share = await api<ShareSession>(`/sessions/${id}`, call).catch(() => null);
        if (share !== null && share.source !== "app") unstopped.delete(id);
        if (share?.source === "app" && mine()) {
          const stopped = await api(`/sessions/${id}/stop`, {
            ...call,
            method: "POST",
            body: {},
          }).then(
            () => true,
            () => false,
          );
          if (stopped) unstopped.delete(id);
        }
      }
      if (!mine()) return;
      await unregisterPush(call); // while still signed in: the server checks who owns the token
      if (!mine()) return;
      const token = await storedRefreshToken();
      if (!mine()) return;
      logoutSent = true;
      if (token) await revoke(token, [...unstopped]);
    };
    await withDeadline(SIGN_OUT_SERVER_MS, onServer).catch(() => undefined);
    waited = true;

    // Another sign-in since (a refusal ended this one during the wait, then someone signed
    // in): the stored token is theirs. Leave it, and their session, alone.
    if (sessionGeneration() !== session) return;
    // Read after the wait, not before: a token refresh during it rotates the stored token.
    const left = logoutSent ? null : await storedRefreshToken().catch(() => null);
    if (sessionGeneration() !== session) return;
    // The deadline passed before logout was sent: still revoke on the server, without waiting.
    // Sent before clearing, so a failure to clear the stored token can't skip it.
    if (left) void revoke(left, [...unstopped]);
    await clearTokens("user");
  }, []);

  const deleteAccount = useCallback(
    (password: string) =>
      // A location fix on its way when the account goes gets a 401 and a refused refresh: until
      // the tokens are cleared here, that refusal is the student's choice, not a forced sign-out.
      endingByChoice(async () => {
        // The server refuses (409) while the student is out or has an open escalation: then
        // nothing here may stop, so the safe-return share and the "due back" reminders keep
        // going (which is why sharing can't stop before this call, as it does on sign-out).
        await api("/auth/delete-account", { method: "POST", body: { password } });
        clearSafeReturn();
        // Deleted: stop sending location and drop the stored share (best effort, as on sign-out).
        await stopSending().catch(() => undefined);
        await syncReturnReminders(null).catch(() => undefined);
        await forgetPushToken();
        await clearTokens("user");
      }),
    [],
  );

  const value = useMemo<AuthValue>(
    () => ({
      status,
      user,
      signedOutByServer: refused,
      signIn,
      register,
      verify,
      hasSignUpPassword,
      resend,
      signOut,
      deleteAccount,
      refreshUser: loadUser,
      retry,
      switchAccount,
    }),
    [
      status,
      user,
      refused,
      signIn,
      register,
      verify,
      hasSignUpPassword,
      resend,
      signOut,
      deleteAccount,
      loadUser,
      retry,
      switchAccount,
    ],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
