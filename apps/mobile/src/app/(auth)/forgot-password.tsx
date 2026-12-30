import { router, useLocalSearchParams } from "expo-router";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { api, ApiError } from "@/lib/api";
import { cooldownText, useResendCooldown } from "@/lib/resend-cooldown";
import { firstParam } from "@/lib/route-param";
import { Button, Card, Field, FormError, Notice, Screen, T } from "@/ui/kit";
import { space } from "@/ui/theme";

function message(e: unknown): string {
  return e instanceof ApiError ? e.detail : "Something went wrong. Try again.";
}

/**
 * Forgot password: ask for a link by email. The link opens the website's set-password page,
 * where they choose a new password (which signs out every device), then they sign in here.
 * The server answers the same whether or not an account exists, so this screen never says
 * either way.
 */
export default function ForgotPassword(): ReactNode {
  const initial = firstParam(useLocalSearchParams<{ email?: string | string[] }>().email);
  const [email, setEmail] = useState(initial);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cooldown = useResendCooldown();
  const normalized = email.trim().toLowerCase();

  const send = async (): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await api("/auth/forgot-password", {
        method: "POST",
        auth: false,
        body: { email: normalized },
      });
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const sendLink = async (): Promise<void> => {
    if (!normalized.includes("@")) return setError("Enter your university email.");
    setNotice(null);
    if (await send()) setSent(true);
  };

  const again = async (): Promise<void> => {
    setNotice(null);
    if (await send()) setNotice("A new link is on its way. Only the newest link works.");
    cooldown.start();
  };

  if (!sent) {
    return (
      <Screen ambient>
        <View style={{ gap: space(2) }}>
          <T tone="title" accessibilityRole="header">
            Reset your password
          </T>
          <T tone="muted">
            Enter your university email. If it has a Lumiback account, we&apos;ll email you a link
            to choose a new password.
          </T>
        </View>
        {/* The form sits on a pane, never straight on the page's light (spec 2.4). */}
        <Card>
          <Field
            label="University email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            placeholder="student_id@geu.ac.in"
            returnKeyType="send"
            onSubmitEditing={() => void sendLink()}
          />
          <FormError message={error} />
          <Button
            label="Send link"
            busy={busy}
            busyLabel="Sending…"
            onPress={() => void sendLink()}
          />
          <Button label="Back to sign in" variant="quiet" onPress={() => router.back()} />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen ambient>
      <View style={{ gap: space(2) }} accessibilityLiveRegion="polite">
        <T tone="title" accessibilityRole="header">
          Check your email
        </T>
        <T tone="muted">If {normalized} has an account, a link is on its way. Look in Junk too.</T>
      </View>
      <View style={{ gap: space(2) }}>
        <T>1. Open the link in the email. It works for 1 hour, and only the newest link works.</T>
        <T>
          2. Choose a new password on the web page it opens. You&apos;ll be signed out on other
          devices.
        </T>
        <T>3. Then come back and sign in with your new password.</T>
      </View>
      <View accessibilityLiveRegion="polite">{notice ? <Notice>{notice}</Notice> : null}</View>
      {/* The buttons and any error sit on a pane; the steps above are plain text on the light. */}
      <Card>
        <FormError message={error} />
        <Button label="Back to sign in" onPress={() => router.back()} />
        <Button
          label="Send another link"
          variant="quiet"
          busy={busy}
          busyLabel="Sending…"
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
