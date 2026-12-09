import { Link, router, useLocalSearchParams } from "expo-router";
import { useRef, useState, type ReactNode } from "react";
import { type TextInput, View } from "react-native";

import { SIGNED_OUT_BY_SERVER, signInRefusal } from "@/lib/accounts";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { firstParam } from "@/lib/route-param";
import { Illustration } from "@/ui/illustration";
import { Button, Field, FormError, Notice, PasswordField, Screen, T } from "@/ui/kit";
import { Sheet } from "@/ui/sheet";
import { fonts, space, useColors } from "@/ui/theme";

export default function SignIn(): ReactNode {
  const { signIn, signedOutByServer } = useAuth();
  const c = useColors();
  // Arrives from verify when the app restarted mid sign-up: the account exists, just sign in.
  const verified = firstParam(useLocalSearchParams<{ verified?: string | string[] }>().verified);
  const [email, setEmail] = useState(verified);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 5 wrong passwords in a row: sign-in is paused for this email; a reset lets them in now.
  const [locked, setLocked] = useState(false);
  const passwordRef = useRef<TextInput>(null);
  const resetPassword = (): void => {
    setLocked(false);
    router.push({ pathname: "/forgot-password", params: { email: email.trim() } });
  };

  const submit = async (): Promise<void> => {
    if (!email.trim() || !password) return setError("Enter your university email and password.");
    setBusy(true);
    setError(null);
    try {
      await signIn(email, password);
    } catch (e) {
      // Only an unverified email goes to the code screen; a turned-off account (also a 403)
      // shows the server's own words.
      const refusal =
        e instanceof ApiError ? signInRefusal(e.status, e.detail, e.problem?.code ?? null) : null;
      if (refusal?.verify) {
        router.push({ pathname: "/verify", params: { email: email.trim().toLowerCase() } });
      } else {
        setError(refusal ? refusal.message : "Something went wrong. Try again.");
        if (refusal?.locked) setLocked(true);
      }
      setPassword(""); // only the password needs typing again
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <View style={{ flex: 1, justifyContent: "center", gap: space(6) }}>
        <View style={{ gap: space(3) }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space(1) }}>
            <Illustration name="lantern-lit" size={56} />
            <T tone="headline" style={{ color: c.accentText }}>
              Lumiback
            </T>
          </View>
          <T tone="display" accessibilityRole="header">
            Head out.{"\n"}Get back safe.
          </T>
          <T tone="muted">Sign in with your university email.</T>
        </View>
        {verified ? (
          <Notice>Email confirmed. Sign in to start using Lumiback.</Notice>
        ) : signedOutByServer ? (
          // The app can't tell which of these happened, so it names none of them alone.
          <Notice tone="warn">{SIGNED_OUT_BY_SERVER}</Notice>
        ) : null}
        <View style={{ gap: space(4) }}>
          <Field
            label="University email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            placeholder="student_id@geu.ac.in"
            returnKeyType="next"
            onSubmitEditing={() => passwordRef.current?.focus()}
          />
          <PasswordField
            ref={passwordRef}
            label="Password"
            value={password}
            onChangeText={setPassword}
            autoComplete="current-password"
            returnKeyType="go"
            onSubmitEditing={() => void submit()}
          />
          <Link
            href={{ pathname: "/forgot-password", params: { email: email.trim() } }}
            style={{
              alignSelf: "flex-end",
              color: c.link,
              fontFamily: fonts.semibold,
              paddingVertical: 4,
            }}
            accessibilityRole="link"
          >
            Forgot password?
          </Link>
          <FormError message={error} />
          <Button
            label="Sign in"
            busy={busy}
            busyLabel="Signing in…"
            onPress={() => void submit()}
          />
        </View>
        <T tone="small" style={{ textAlign: "center" }}>
          New here?{" "}
          <Link href="/register" style={{ color: c.link, fontFamily: fonts.semibold }}>
            Create your account
          </Link>
        </T>
      </View>
      <Sheet open={locked} onClose={() => setLocked(false)} title="Forgot your password?">
        <T tone="muted">
          That&apos;s 5 wrong passwords in a row, so sign-in for this email is paused for up to 15
          minutes. Reset your password with a link we email you to sign in now.
        </T>
        <View style={{ gap: space(3) }}>
          <Button label="Reset password" onPress={resetPassword} />
          <Button label="Not now" variant="secondary" onPress={() => setLocked(false)} />
        </View>
      </Sheet>
    </Screen>
  );
}
