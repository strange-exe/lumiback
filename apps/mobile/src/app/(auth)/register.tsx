import { Link, router } from "expo-router";
import { useRef, useState, type ReactNode } from "react";
import { Linking, TextInput, View } from "react-native";

import { useAuth } from "@/lib/auth";
import { WEB_URL } from "@/lib/config";
import {
  checkSignUp,
  fieldErrors,
  SIGN_UP_FIELDS,
  SIGN_UP_ORDER,
  type FieldErrors,
  type SignUpField,
} from "@/lib/form-errors";
import { Button, Card, Field, FormError, PasswordField, Screen, T } from "@/ui/kit";
import { fonts, space, useColors } from "@/ui/theme";

const PRIVACY_URL = `${WEB_URL}/privacy`;

export default function Register(): ReactNode {
  const { register } = useAuth();
  const c = useColors();
  const [values, setValues] = useState({ name: "", email: "", password: "", rollNo: "" });
  // Each field's own problem, shown under it; `error` is for what belongs to no field.
  const [problems, setProblems] = useState<FieldErrors<SignUpField>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<TextInput>(null);
  const emailRef = useRef<TextInput>(null);
  const passwordRef = useRef<TextInput>(null);
  const rollNoRef = useRef<TextInput>(null);
  /** Put the cursor in a field (from a handler, never during render). */
  const focus = (field: SignUpField): void => {
    const ref = { name: nameRef, email: emailRef, password: passwordRef, rollNo: rollNoRef }[field];
    ref.current?.focus();
  };

  const change = (field: SignUpField) => (text: string) => {
    setValues((v) => ({ ...v, [field]: text }));
    // Typing in a field is fixing it: its error goes until the next try.
    setProblems((p) => (p[field] ? { ...p, [field]: undefined } : p));
  };

  /**
   * Show these problems and put the cursor in the first field that has one. TalkBack reads that
   * field's problem as its hint, so the fields don't also announce theirs (`announce={false}`).
   */
  const show = (found: FieldErrors<SignUpField>): boolean => {
    setProblems(found);
    const first = SIGN_UP_ORDER.find((f) => found[f]);
    if (first) focus(first);
    return Boolean(first);
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    setError(null);
    if (show(checkSignUp(values))) return;
    setBusy(true);
    try {
      const { email: sentTo } = await register(values);
      router.push({ pathname: "/verify", params: { email: sentTo } });
    } catch (e) {
      const { fields, form } = fieldErrors(e, SIGN_UP_FIELDS);
      show(fields);
      setError(form);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen ambient>
      <View style={{ gap: space(2) }}>
        <T tone="title" accessibilityRole="header">
          Create your account
        </T>
        <T tone="muted">
          Sign up with your university email. We&apos;ll send a code to confirm it.
        </T>
      </View>
      <View style={{ gap: space(4) }}>
        {/* The form sits on a pane, never straight on the page's light (spec 2.4). */}
        <Card>
          <Field
            ref={nameRef}
            label="Full name"
            value={values.name}
            onChangeText={change("name")}
            error={problems.name}
            announce={false}
            autoComplete="name"
            placeholder="Abhinesh Gangwar"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => focus("email")}
          />
          <Field
            ref={emailRef}
            label="University email"
            value={values.email}
            onChangeText={change("email")}
            error={problems.email}
            announce={false}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            placeholder="student_id@geu.ac.in"
            hint="We'll send a 6-digit code to confirm it's yours."
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => focus("password")}
          />
          <PasswordField
            ref={passwordRef}
            label="Password"
            value={values.password}
            onChangeText={change("password")}
            error={problems.password}
            announce={false}
            autoComplete="new-password"
            hint="At least 10 characters. Avoid your name or email."
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => focus("rollNo")}
          />
          <Field
            ref={rollNoRef}
            label="Roll number (optional)"
            value={values.rollNo}
            onChangeText={change("rollNo")}
            error={problems.rollNo}
            announce={false}
            keyboardType="number-pad"
            returnKeyType="go"
            onSubmitEditing={() => void submit()}
          />
          <FormError message={error} />
          <Button
            label="Create account"
            busy={busy}
            busyLabel="Sending your code…"
            onPress={() => void submit()}
          />
        </Card>
        <T tone="small" style={{ textAlign: "center" }}>
          By creating an account you agree to how we handle your data, described in our{" "}
          <T
            tone="small"
            style={{ color: c.link, fontFamily: fonts.semibold }}
            onPress={() => void Linking.openURL(PRIVACY_URL)}
          >
            privacy notice
          </T>
          .
        </T>
        <T tone="small" style={{ textAlign: "center" }}>
          Already registered?{" "}
          <Link href="/sign-in" style={{ color: c.link, fontFamily: fonts.semibold }}>
            Sign in
          </Link>
        </T>
      </View>
    </Screen>
  );
}
