import { router, useLocalSearchParams } from "expo-router";
import { useRef, useState, type ReactNode } from "react";
import { View } from "react-native";

import { ApiError } from "@/lib/api";
import { SignUpPasswordNeeded, useAuth } from "@/lib/auth";
import { cooldownText, useResendCooldown } from "@/lib/resend-cooldown";
import { firstParam } from "@/lib/route-param";
import { verifyRefusal } from "@/lib/verify-refusal";
import { Button, Card, Field, FormError, Notice, PasswordField, Screen, T } from "@/ui/kit";
import { space, type } from "@/ui/theme";

const ELLIPSIS = String.fromCodePoint(0x2026);

export default function Verify(): ReactNode {
  const email = firstParam(useLocalSearchParams<{ email?: string | string[] }>().email);
  const { verify, resend, hasSignUpPassword } = useAuth();
  // The password from sign-up goes with the code. When it isn't in memory (the app restarted,
  // a lumiback://verify link, signing in to an unverified address), it's asked for here: kept
  // in this screen's state only. verify() says so if the kept one is gone by the time of sending.
  const [kept, setKept] = useState(() => hasSignUpPassword(email));
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [startAgain, setStartAgain] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cooldown = useResendCooldown();

  const submit = async (): Promise<void> => {
    if (!/^\d{6}$/.test(code.replace(/\s/g, "")))
      return setError("Enter the 6-digit code from your email.");
    if (!kept && !password) return setError("Enter the password you chose when you signed up.");
    setBusy(true);
    setError(null);
    setStartAgain(false);
    try {
      // Signed in with the password sent, so the app moves on by itself.
      await verify(email, code, kept ? undefined : password);
    } catch (e) {
      if (e instanceof SignUpPasswordNeeded) {
        setKept(false);
        setError(e.message);
      } else if (e instanceof ApiError) {
        const refusal = verifyRefusal(e.problem?.code, e.detail, kept);
        setError(refusal.message);
        setStartAgain(refusal.signUpAgain);
      } else {
        setError("Something went wrong. Try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  const signUpAgain = (): void => {
    // Back to the sign-up form, still filled in when this screen was opened from it.
    if (router.canGoBack()) router.back();
    else router.replace("/register");
  };

  // Busy while a send is on its way: each tap would ask for another email, and a slow server
  // would let a few taps use up the 3 codes per 15 minutes. The ref stops a second tap that
  // lands before the busy button is drawn.
  const [resending, setResending] = useState(false);
  const sending = useRef(false);
  const again = async (): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setResending(true);
    setError(null);
    setStartAgain(false);
    try {
      await resend(email);
      setNotice("If that sign-up is still waiting, a new code is on its way.");
    } catch (e) {
      setError(e instanceof ApiError ? e.detail : "Something went wrong. Try again.");
    } finally {
      cooldown.start();
      sending.current = false;
      setResending(false);
    }
  };

  return (
    <Screen ambient>
      <View style={{ gap: space(2) }}>
        <T tone="title" accessibilityRole="header">
          Check your inbox
        </T>
        <T tone="muted">
          We sent a 6-digit code to {email || "your email"}. It expires in 15 minutes. Look in Junk
          too.
        </T>
      </View>
      {notice ? <Notice>{notice}</Notice> : null}
      {/* The form and its buttons sit on a pane, never straight on the page's light (spec 2.4). */}
      <Card>
        <Field
          label="Code"
          value={code}
          onChangeText={setCode}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          maxLength={7}
          placeholder="482915"
          // Six digits set large and apart, easy to check against the email.
          style={{ fontSize: type.subtitle.fontSize, letterSpacing: 6 }}
        />
        {kept ? null : (
          <PasswordField
            label="Password"
            value={password}
            onChangeText={setPassword}
            autoComplete="current-password"
            hint="The one you chose when you signed up."
          />
        )}
        <FormError message={error} />
        {startAgain ? (
          <Button label="Sign up again" variant="secondary" onPress={signUpAgain} />
        ) : null}
        <Button
          label="Verify email"
          busy={busy}
          busyLabel="Checking…"
          onPress={() => void submit()}
        />
        <Button
          label="Send a new code"
          variant="quiet"
          busy={resending}
          busyLabel={`Sending${ELLIPSIS}`}
          disabled={cooldown.wait > 0}
          onPress={() => void again()}
        />
        {cooldown.wait > 0 ? (
          <T tone="muted" style={{ textAlign: "center" }}>
            {cooldownText(cooldown.wait)}
          </T>
        ) : null}
      </Card>
    </Screen>
  );
}
