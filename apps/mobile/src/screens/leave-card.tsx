import Ionicons from "@expo/vector-icons/Ionicons";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { ApiError } from "@/lib/api";
import { canCancel, canStartNow, datesText, leaveStatus } from "@/lib/home-leave";
import { ELLIPSIS } from "@/lib/marks";
import { student } from "@/lib/student-api";
import type { Leave, LeaveList } from "@/lib/types";
import { useNow } from "@/lib/use-now";
import { allowNotifications } from "@/notify/notify";
import { LeaveSheet } from "@/screens/leave-sheet";
import { haptic } from "@/ui/haptics";
import { Button, FormError, StatusChip, T } from "@/ui/kit";
import { radius, space, useColors } from "@/ui/theme";

/** How long a declined or expired leave stays on the card, so the student sees the answer. */
const RECENT_MS = 7 * 86_400_000;

function message(e: unknown): string {
  return e instanceof ApiError ? e.detail : "Something went wrong. Try again.";
}

/** The latest closed leave, if it was turned down or ran out recently (worth saying why). */
function recentAnswer(past: Leave[], now: number): Leave | null {
  const last = past[0];
  if (!last || (last.status !== "declined" && last.status !== "expired")) return null;
  const at = Date.parse(last.decided_at ?? last.created_at);
  return now - at <= RECENT_MS ? last : null;
}

/**
 * Today's Leave card: book home leave, or the one booked (waiting, approved) with Cancel and, on
 * one of its days, "I've left for home". Once the leave is under way, the Out view takes over.
 * Shown only while bookings are open or the student has an open leave (Today decides).
 */
export function LeaveCard({
  list,
  booking: canBook,
  out,
  onChange,
}: {
  list: LeaveList;
  /** New bookings are taken (GET /campus leave_booking). Off: only an open leave shows. */
  booking: boolean;
  /** On an outing now: a leave can't start until they're back in. */
  out: boolean;
  onChange: () => Promise<void>;
}): ReactNode {
  const c = useColors();
  const now = useNow(60_000);
  const [booking, setBooking] = useState(false);
  const [busy, setBusy] = useState<"start" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = list.open;
  // Under way: the Out view shows it (and its return), so this card steps aside.
  if (open && (open.phase === "away" || open.phase === "overdue")) return null;
  // "Declined, book again" news only while a new booking can follow it.
  const answer = open || !canBook ? null : recentAnswer(list.past, now);
  const shown = open ?? answer;
  const status = shown ? leaveStatus(shown, now) : null;

  const act = async (kind: "start" | "cancel", call: () => Promise<unknown>): Promise<void> => {
    setBusy(kind);
    setError(null);
    try {
      await call();
      haptic.success();
      await onChange();
    } catch (e) {
      haptic.warning();
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <View
      style={{
        gap: space(3),
        backgroundColor: c.surface,
        borderColor: c.line,
        borderWidth: 1,
        borderRadius: radius.card,
        borderCurve: "continuous",
        padding: space(4),
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
        <Ionicons name="home-outline" size={18} color={c.muted} />
        <T tone="label" accessibilityRole="header" style={{ flex: 1 }}>
          Home leave
        </T>
        {status ? <StatusChip label={status.label} tone={status.tone} /> : null}
      </View>
      {shown && status ? (
        <View style={{ gap: space(1) }}>
          <T>{datesText(shown)}</T>
          <T tone="caption">{`To ${shown.destination}`}</T>
          <T tone="small" style={status.tone === "danger" ? { color: c.danger } : undefined}>
            {status.detail}
          </T>
        </View>
      ) : (
        <T tone="small">
          Going home overnight? Book it here for your hostel&apos;s warden to approve, up to 15
          nights, starting within the next 30 days.
        </T>
      )}
      {open && canStartNow(open, now) && !out ? (
        <Button
          label="I've left for home"
          accessibilityLabel="I've left for home: start my home leave without scanning"
          busy={busy === "start"}
          busyLabel={`Starting${ELLIPSIS}`}
          onPress={() =>
            void act("start", async () => {
              await student.startLeave(open.id);
              // For the return reminders and the late check.
              await allowNotifications().catch(() => false);
            })
          }
        />
      ) : null}
      {open && canCancel(open) ? (
        <Button
          label="Cancel leave"
          variant="quiet"
          busy={busy === "cancel"}
          busyLabel={`Cancelling${ELLIPSIS}`}
          onPress={() => void act("cancel", () => student.cancelLeave(open.id))}
        />
      ) : null}
      {!open && canBook ? (
        <Button
          label={answer ? "Book home leave again" : "Book home leave"}
          variant="secondary"
          onPress={() => {
            haptic.tap();
            setBooking(true);
          }}
        />
      ) : null}
      <FormError message={error} />
      <LeaveSheet open={booking} onClose={() => setBooking(false)} onBooked={onChange} />
    </View>
  );
}
