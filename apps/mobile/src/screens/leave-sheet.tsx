import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";

import { api, ApiError } from "@/lib/api";
import { dayText } from "@/lib/corrections";
import {
  bookingProblem,
  leaveBody,
  NIGHT_CHOICES,
  nightsText,
  startChoices,
  type LeaveDraft,
} from "@/lib/home-leave";
import { ELLIPSIS } from "@/lib/marks";
import { contentOf, keyFor, type HeldKey } from "@/lib/request-key";
import { student } from "@/lib/student-api";
import type { Profile } from "@/lib/types";
import { haptic } from "@/ui/haptics";
import { Button, Chips, Field, FormError, T } from "@/ui/kit";
import { Sheet } from "@/ui/sheet";
import { space } from "@/ui/theme";
import { Tick } from "@/ui/tick";

function message(e: unknown): string {
  return e instanceof ApiError ? e.detail : "Something went wrong. Try again.";
}

/**
 * Book home leave: the start day (today to 30 days ahead), 1 to 15 nights, where to, an
 * optional reason, and the declaration that a parent or guardian knows. The hostel's warden
 * decides; the student gets a notification. Days are chips (no native date picker), so this
 * ships in an update without a new build. The server checks every limit again.
 */
export function LeaveSheet({
  open,
  onClose,
  onBooked,
}: {
  open: boolean;
  onClose: () => void;
  onBooked: () => Promise<void>;
}): ReactNode {
  const [now] = useState(() => Date.now());
  const days = startChoices(now);
  const [startDay, setStartDay] = useState(days[0]?.value ?? "");
  const [nights, setNights] = useState("1");
  const [destination, setDestination] = useState("");
  const [reason, setReason] = useState("");
  const [parentKnows, setParentKnows] = useState(false);
  // The emergency contact the office will call (from the profile): the server needs one.
  const [contact, setContact] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per booking, reused on a retry after a lost answer, so it books and notifies once.
  const requestKey = useRef<HeldKey | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void api<Profile>("/profile")
      .then((p) => {
        if (alive) setContact(p);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open]);

  const draft: LeaveDraft = {
    startDay,
    nights: Number(nights),
    destination,
    reason,
    parentKnows,
  };

  const send = async (): Promise<void> => {
    const problem = bookingProblem(draft); // checked against the clock at the tap
    if (problem) {
      haptic.warning();
      setError(problem);
      return;
    }
    const body = leaveBody(draft);
    requestKey.current = keyFor(requestKey.current, contentOf(body));
    setBusy(true);
    setError(null);
    try {
      await student.bookLeave(body, requestKey.current.key);
      requestKey.current = null;
      haptic.success();
      setDestination("");
      setReason("");
      setParentKnows(false);
      onClose();
      await onBooked();
    } catch (e) {
      haptic.warning();
      setError(message(e)); // e.g. no emergency contact, or a leave already open
    } finally {
      setBusy(false);
    }
  };

  const endDay = leaveBody(draft).end_day;

  return (
    <Sheet open={open} onClose={() => !busy && onClose()} title="Book home leave">
      <T tone="muted">
        For going home overnight. Your hostel&apos;s warden decides, and you get a notification.
        Scan out at the gate when you leave and scan in when you&apos;re back.
      </T>
      <Chips label="Leaving on" options={days} value={startDay} onChange={setStartDay} />
      <View style={{ gap: space(1) }}>
        <Chips
          label="How many nights"
          options={NIGHT_CHOICES}
          value={nights}
          onChange={setNights}
        />
        <T tone="caption">
          {`Back on ${dayText(endDay)}, by your hostel's return time that day (${nightsText(Number(nights))}).`}
        </T>
      </View>
      <Field
        label="Where are you going?"
        value={destination}
        onChangeText={setDestination}
        placeholder="Home town or city"
        maxLength={100}
      />
      <Field
        label="Reason (optional)"
        value={reason}
        onChangeText={setReason}
        placeholder="Diwali at home"
        maxLength={200}
      />
      <View style={{ gap: space(1) }}>
        <T tone="label">Emergency contact</T>
        <T tone="caption">
          {contact?.emergency_phone
            ? `${contact.emergency_name ?? "Your contact"}${contact.emergency_relation ? ` (${contact.emergency_relation})` : ""}, ${contact.emergency_phone}. The hostel office may call them. Change it in Profile, Hostel and contacts.`
            : "Add your emergency contact first, in Profile, Hostel and contacts: the hostel office needs someone to call."}
        </T>
      </View>
      <Tick
        label="My parent or guardian knows I'm going home"
        checked={parentKnows}
        onChange={setParentKnows}
      />
      <FormError message={error} />
      <Button
        label="Send for approval"
        busy={busy}
        busyLabel={`Sending${ELLIPSIS}`}
        onPress={() => void send()}
      />
    </Sheet>
  );
}
