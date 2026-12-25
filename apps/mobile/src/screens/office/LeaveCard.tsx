import { router } from "expo-router";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { ApiError } from "@/lib/api";
import { dayText } from "@/lib/corrections";
import { datesText, officeLeaveChip, officeLeaveLines } from "@/lib/home-leave";
import { ELLIPSIS, SEP } from "@/lib/marks";
import { office } from "@/lib/office-api";
import { formatStamp } from "@/lib/time";
import type { OfficeLeave } from "@/lib/types";
import { Contact } from "@/screens/office/Contact";
import { haptic } from "@/ui/haptics";
import { Button, Card, Field, FormError, Press, StatusChip, T } from "@/ui/kit";
import { space, useColors } from "@/ui/theme";
import { Tick } from "@/ui/tick";

/**
 * One home leave in the office: who, when, where, whom to call, and what to do next. Waiting:
 * approve or decline (a note is needed to decline), with the optional "called parent" tick.
 * Approved: change the end date; away: record the return (the outing's correction); back: fix
 * the return. Once started, when and how they left, came back, and how late.
 */
export function LeaveCard({
  leave,
  onChanged,
  onChangeEnd,
  onRecordReturn,
  onCorrect,
}: {
  leave: OfficeLeave;
  onChanged: () => void;
  /** Opens the change-end-date sheet (approved and not back). */
  onChangeEnd?: () => void;
  /** Opens the record-return sheet (away or overdue). */
  onRecordReturn?: () => void;
  /** Opens the correction sheet for its outing (shown only once the return is recorded). */
  onCorrect?: () => void;
}): ReactNode {
  const c = useColors();
  const [note, setNote] = useState("");
  const [called, setCalled] = useState(leave.called_parent);
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chip = officeLeaveChip(leave);
  const lines = leave.outing ? officeLeaveLines(leave.outing) : null;
  const away = leave.phase === "away" || leave.phase === "overdue";
  const movable = leave.status === "approved" && leave.phase !== "back";

  const decide = async (approve: boolean): Promise<void> => {
    const text = note.trim();
    if (!approve && !text) {
      setError("Write a note for the student first: it tells them why.");
      return;
    }
    setBusy(approve ? "approve" : "decline");
    setError(null);
    try {
      await office.decideLeave(leave.id, approve, text || null, called);
      haptic.success();
      onChanged();
    } catch (e) {
      haptic.warning();
      setError(e instanceof ApiError ? e.detail : "Couldn't save that. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <View style={{ gap: space(1) }}>
        <T tone="headline">{leave.name}</T>
        <T tone="caption">{[leave.roll_no, leave.hostel].filter(Boolean).join(SEP)}</T>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
          <StatusChip label={chip.label} tone={chip.tone} />
          {lines?.late ? <StatusChip label={lines.late} tone="danger" /> : null}
          {leave.status === "pending" && leave.waiting_on === "head_office" ? (
            <StatusChip label="With the head wardens" tone="muted" />
          ) : null}
          {leave.called_parent ? <StatusChip label="Parent called" tone="muted" /> : null}
        </View>
      </View>
      <View style={{ gap: space(1) }}>
        <T>{datesText(leave)}</T>
        <T tone="caption">
          {[
            `To ${leave.destination}`,
            leave.original_end_day && leave.original_end_day !== leave.end_day
              ? `end date moved from ${dayText(leave.original_end_day)}`
              : null,
          ]
            .filter(Boolean)
            .join(SEP)}
        </T>
        {away && leave.expected_return_at ? (
          <T tone="caption" style={leave.phase === "overdue" ? { color: c.danger } : undefined}>
            {`Due back ${formatStamp(leave.expected_return_at)}`}
          </T>
        ) : null}
        {lines ? <T tone="caption">{lines.left}</T> : null}
        {lines?.back ? <T tone="caption">{lines.back}</T> : null}
        {leave.reason ? <T tone="caption">{`Reason: ${leave.reason}`}</T> : null}
        <T tone="caption">{`Parent knows (declared ${formatStamp(leave.parent_knows_at)})`}</T>
      </View>
      {/* The student's current profile contact, for an open leave only. */}
      {leave.emergency_phone || leave.emergency_name ? (
        <Contact
          label={`Emergency contact${leave.emergency_relation ? ` (${leave.emergency_relation})` : ""}`}
          name={leave.emergency_name}
          phone={leave.emergency_phone}
        />
      ) : null}
      {leave.status === "pending" ? (
        <View
          style={{ gap: space(3), borderTopWidth: 1, borderTopColor: c.line, paddingTop: space(4) }}
        >
          <Tick
            label="I called their parent or guardian"
            detail="Optional. Recorded with your decision."
            checked={called}
            onChange={setCalled}
          />
          <Field
            label="Note to the student"
            hint="Needed when declining."
            value={note}
            onChangeText={setNote}
            maxLength={200}
          />
          <FormError message={error} />
          {/* Button's style lands inside its pressable, so the halves are sized here. */}
          <View style={{ flexDirection: "row", gap: space(3) }}>
            <View style={{ flex: 1 }}>
              <Button
                label="Approve"
                accessibilityLabel={`Approve ${leave.name}'s home leave`}
                onPress={() => void decide(true)}
                busy={busy === "approve"}
                busyLabel={`Approving${ELLIPSIS}`}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                label="Decline"
                variant="secondary"
                accessibilityLabel={`Decline ${leave.name}'s home leave`}
                onPress={() => void decide(false)}
                busy={busy === "decline"}
                busyLabel={`Declining${ELLIPSIS}`}
              />
            </View>
          </View>
        </View>
      ) : (
        <>
          {leave.decided_by && leave.decided_at ? (
            <T tone="caption">
              {`${leave.status === "declined" ? "Declined" : "Approved"} by ${leave.decided_by}, ${formatStamp(leave.decided_at)}${leave.note ? `: "${leave.note}"` : ""}`}
            </T>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: space(5) }}>
            {away && onRecordReturn ? (
              <LinkPress
                label="Record return"
                accessibilityLabel={`Record ${leave.name}'s return`}
                onPress={onRecordReturn}
              />
            ) : null}
            {leave.outing?.returned_at && onCorrect ? (
              <LinkPress
                label="Fix return"
                accessibilityLabel={`Fix ${leave.name}'s return`}
                onPress={onCorrect}
              />
            ) : null}
            {movable && onChangeEnd ? (
              <LinkPress
                label="Change end date"
                accessibilityLabel={`Change ${leave.name}'s leave end date`}
                onPress={onChangeEnd}
              />
            ) : null}
            {leave.student_id ? (
              <LinkPress
                label="History"
                accessibilityLabel={`${leave.name}'s history`}
                onPress={() =>
                  router.push({
                    pathname: "/office/student/[id]",
                    params: { id: leave.student_id ?? "" },
                  })
                }
              />
            ) : null}
          </View>
        </>
      )}
    </Card>
  );
}

function LinkPress({
  label,
  accessibilityLabel,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
}): ReactNode {
  const c = useColors();
  return (
    <Press
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      style={{ minHeight: 44, justifyContent: "center", alignSelf: "flex-start" }}
    >
      <T tone="label" style={{ color: c.link }}>
        {label}
      </T>
    </Press>
  );
}
