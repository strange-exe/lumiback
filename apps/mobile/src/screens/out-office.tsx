import { useState, type ReactNode } from "react";
import { AccessibilityInfo, Alert, Linking, View } from "react-native";

import {
  CALL_ME_SENT,
  callMeError,
  helpError,
  helpResult,
  officeAction,
  telHref,
} from "@/lib/alerts";
import { ApiError } from "@/lib/api";
import { formatPhone } from "@/lib/office";
import { sessionGeneration } from "@/lib/session";
import { student } from "@/lib/student-api";
import type { OfficeContact } from "@/lib/types";
import { helpFix } from "@/location/help-fix";
import { haptic } from "@/ui/haptics";
import { Button, Card, FormError, Notice, T } from "@/ui/kit";
import { Sheet } from "@/ui/sheet";
import { space, useColors } from "@/ui/theme";

function callOffice(phone: string): void {
  Linking.openURL(telHref(phone)).catch(() =>
    Alert.alert("Couldn't start a call", `Call ${formatPhone(phone)} from your phone app.`),
  );
}

function say(text: string): void {
  AccessibilityInfo.announceForAccessibility(text);
}

/** The office's number as a button, or the line that there is none. Used in every Help step. */
function OfficeCall({
  office,
  variant = "secondary",
}: {
  office: OfficeContact | null | undefined;
  variant?: "primary" | "secondary";
}): ReactNode {
  const action = officeAction(office);
  if (action.kind !== "call") {
    return <T tone="muted">Your hostel office has no number in Lumiback yet.</T>;
  }
  return (
    <View style={{ gap: space(2) }}>
      <T tone="caption">Hostel office: {formatPhone(action.phone)}</T>
      <Button
        label="Call the hostel office"
        variant={variant}
        accessibilityLabel={`Call the hostel office, ${formatPhone(action.phone)}`}
        icon="call"
        onPress={() => {
          haptic.tap();
          callOffice(action.phone);
        }}
      />
    </View>
  );
}

/**
 * While out (or late): call the hostel office, or ask it to call when the hostel has no number,
 * and the Help button (confirmed first; one location fix, never tracking).
 */
export function OutOffice({ office }: { office: OfficeContact | null | undefined }): ReactNode {
  const c = useColors();
  const action = officeAction(office);
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState<{ text: string; ok: boolean } | null>(null);
  const [helping, setHelping] = useState(false);
  // The help alert lives here, not in its sheet: the card stays mounted, so the student can
  // close the sheet while it sends (or go and call) and still see how it ended.
  const [step, setStep] = useState<Step>(CONFIRM);

  const sendHelp = async (): Promise<void> => {
    // Whose Help this is, read before the wait for a fix: if someone else signs in meanwhile,
    // it's refused rather than sent as them.
    const session = sessionGeneration();
    setStep({ kind: "locating" });
    const fix = await helpFix(); // null without permission or a fix: help still goes
    setStep({ kind: "sending" });
    try {
      const sent = await student.help(fix, session);
      const result = helpResult(sent, fix !== null);
      haptic.success();
      setStep({
        kind: "sent",
        ...result,
        officeTold: sent.office_told > 0,
        office: sent.office ?? office ?? null,
      });
      say(`${result.title}. ${result.detail}`);
    } catch (e) {
      haptic.warning();
      const text =
        e instanceof ApiError ? helpError(e.status, e.detail) : "Something went wrong. Try again.";
      setStep({ kind: "confirm", error: text });
      say(text);
    }
  };

  const closeHelp = (): void => {
    setHelping(false);
    // A result the student has seen is done with: Help starts afresh next time. One still on
    // its way is kept, for the card line and for Help to reopen on. Read from the state, not
    // this render: the sheet calls this after its exit animation, and the request may have
    // settled meanwhile.
    setStep((now) => (isBusy(now) ? now : CONFIRM));
  };

  // With the sheet closed, the card says what the help alert is doing or how it ended.
  const helpLine: { text: string; ok: boolean | null } | null = helping
    ? null
    : isBusy(step)
      ? { text: "Sending your help alert…", ok: null }
      : step.kind === "sent"
        ? { text: step.title, ok: step.officeTold }
        : step.error
          ? { text: step.error, ok: false }
          : null;

  const askForCall = async (): Promise<void> => {
    setAsking(true);
    setAsked(null);
    try {
      await student.callMe();
      haptic.success();
      setAsked({ text: CALL_ME_SENT, ok: true });
      say(CALL_ME_SENT);
    } catch (e) {
      haptic.warning();
      const text =
        e instanceof ApiError
          ? callMeError(e.status, e.detail)
          : "Something went wrong. Try again.";
      setAsked({ text, ok: false });
      say(text);
    } finally {
      setAsking(false);
    }
  };

  const where = office?.hostel ? `${office.hostel} hostel office` : "Your hostel office";
  return (
    // An L1 pane on Today's ambient light: its good or danger answer and buttons need one.
    <Card>
      <View
        accessible
        accessibilityLabel={
          action.kind === "call" ? `${where}, ${formatPhone(action.phone)}` : `${where}, no number`
        }
        style={{ gap: space(1) }}
      >
        <T tone="label">{where}</T>
        <T tone="caption">
          {action.kind === "call"
            ? formatPhone(action.phone)
            : "No office number in Lumiback yet. You can ask them to call you."}
        </T>
      </View>
      {action.kind === "call" ? (
        <Button
          label="Call the hostel office"
          variant="secondary"
          accessibilityLabel={`Call the hostel office, ${formatPhone(action.phone)}`}
          icon="call"
          onPress={() => {
            haptic.tap();
            callOffice(action.phone);
          }}
        />
      ) : (
        <Button
          label="Ask the office to call me"
          variant="secondary"
          busy={asking}
          busyLabel="Asking…"
          icon="call-outline"
          onPress={() => void askForCall()}
        />
      )}
      {asked ? (
        <T
          tone="label"
          accessibilityRole={asked.ok ? "text" : "alert"}
          style={{ color: asked.ok ? c.good : c.danger }}
        >
          {asked.text}
        </T>
      ) : null}
      {helpLine ? (
        <T
          tone="label"
          accessibilityRole={helpLine.ok === false ? "alert" : "text"}
          style={helpLine.ok === null ? undefined : { color: helpLine.ok ? c.good : c.danger }}
        >
          {helpLine.text}
        </T>
      ) : null}
      <Button
        label="Help"
        variant="danger"
        accessibilityLabel="Help: send a help alert to the hostel office"
        icon="alert-circle"
        iconSize={20}
        onPress={() => {
          haptic.tap();
          setHelping(true);
        }}
      />
      {helping ? (
        <HelpSheet office={office} step={step} onSend={() => void sendHelp()} onClose={closeHelp} />
      ) : null}
    </Card>
  );
}

type Step =
  /** Before sending, or after a send that failed (`error` says why). */
  | { kind: "confirm"; error: string | null }
  | { kind: "locating" }
  | { kind: "sending" }
  | {
      kind: "sent";
      title: string;
      detail: string;
      officeTold: boolean;
      office: OfficeContact | null;
    };

const CONFIRM: Step = { kind: "confirm", error: null };

function isBusy(step: Step): step is { kind: "locating" } | { kind: "sending" } {
  return step.kind === "locating" || step.kind === "sending";
}

/**
 * "Send a help alert?" then what happened, with the office number to call in every step: a
 * slow or failed send must never stand between the student and a phone call. It closes at any
 * time; an alert still sending carries on in the card.
 */
function HelpSheet({
  office,
  step,
  onSend,
  onClose,
}: {
  office: OfficeContact | null | undefined;
  step: Step;
  onSend: () => void;
  onClose: () => void;
}): ReactNode {
  if (step.kind === "sent") {
    return (
      <Sheet open onClose={onClose} title={step.title}>
        <Notice tone={step.officeTold ? "good" : "warn"}>{step.detail}</Notice>
        <OfficeCall office={step.office} variant="primary" />
        <Button label="Done" variant="quiet" onPress={onClose} />
      </Sheet>
    );
  }

  const busy = isBusy(step);
  return (
    <Sheet open onClose={onClose} title="Send a help alert?">
      <T>
        The hostel office, the people you share your location with and your emergency contact are
        told. One location is sent, not tracking.
      </T>
      <FormError message={step.kind === "confirm" ? step.error : null} />
      <Button
        label="Send help alert"
        variant="danger"
        busy={busy}
        busyLabel={step.kind === "locating" ? "Getting your location…" : "Sending…"}
        onPress={onSend}
      />
      {busy ? (
        <T tone="caption">Still sending. If it is urgent, call now: the alert keeps going.</T>
      ) : null}
      <OfficeCall office={office} />
      <Button label={busy ? "Close" : "Cancel"} variant="quiet" onPress={onClose} />
    </Sheet>
  );
}
