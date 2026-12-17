import { useState, type ReactNode } from "react";

import { ApiError } from "@/lib/api";
import { dayText } from "@/lib/corrections";
import { endDayChoices } from "@/lib/home-leave";
import { ELLIPSIS } from "@/lib/marks";
import { office } from "@/lib/office-api";
import type { OfficeLeave } from "@/lib/types";
import { haptic } from "@/ui/haptics";
import { Button, Chips, Field, FormError, T } from "@/ui/kit";
import { Sheet } from "@/ui/sheet";

/**
 * "Change end date": the student phoned to come back on another day. Days from after the start
 * up to 15 nights (once away, not before today); the server checks again. Once away, the return
 * time moves and the late alert runs from the new time. Mount it with a `key` per leave.
 */
export function LeaveEndSheet({
  leave,
  onClose,
  onDone,
}: {
  leave: OfficeLeave;
  onClose: () => void;
  onDone: () => void;
}): ReactNode {
  const [now] = useState(() => Date.now());
  const days = endDayChoices(leave, now);
  const [day, setDay] = useState(() =>
    days.some((d) => d.value === leave.end_day) ? leave.end_day : (days[0]?.value ?? ""),
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (): Promise<void> => {
    if (!day) return;
    if (day === leave.end_day) {
      setError("That's the end date already. Choose another day.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await office.changeLeaveEnd(leave.id, day, note.trim() || null);
      haptic.success();
      onDone();
    } catch (e) {
      haptic.warning();
      setError(e instanceof ApiError ? e.detail : "Couldn't save that. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={() => !busy && onClose()} title="Change end date">
      <T tone="muted">
        {`${leave.name} is booked until ${dayText(leave.end_day)}. They're told the new date, and they're due back by the hostel's return time that day.`}
      </T>
      {days.length > 0 ? (
        <Chips label="New end date" options={days} value={day} onChange={setDay} />
      ) : (
        <T>This leave can&apos;t be moved any further.</T>
      )}
      <Field
        label="Note (optional)"
        hint="For the record, e.g. why the date moved."
        value={note}
        onChangeText={setNote}
        maxLength={200}
      />
      <FormError message={error} />
      <Button
        label="Save end date"
        busy={busy}
        busyLabel={`Saving${ELLIPSIS}`}
        disabled={days.length === 0}
        onPress={() => void save()}
      />
    </Sheet>
  );
}
