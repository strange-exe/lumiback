import Ionicons from "@expo/vector-icons/Ionicons";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState, type ReactNode } from "react";
import { Text, View } from "react-native";

import { api } from "@/lib/api";
import { safeReturnNotice, type OutingShareStart, type SafeReturnOffer } from "@/lib/safe-return";
import type { ShareSession } from "@/lib/types";
import { useRefreshOnReturn } from "@/lib/use-refresh-on-return";
import { openLocationSettings, settingsLabel } from "@/location/settings";
import { isSendingFor, sendProblem, startOutingShare, type SendProblem } from "@/location/task";
import { haptic } from "@/ui/haptics";
import { Button, Press } from "@/ui/kit";
import { useCardSurface } from "@/ui/surfaces";
import { radius, space, type, useColors } from "@/ui/theme";

/** Starts the location service for an outing's safe-return share; never throws. */
export async function sendForOuting(sessionId: string): Promise<OutingShareStart> {
  try {
    return await startOutingShare(sessionId);
  } catch {
    return "error";
  }
}

/**
 * Below the "Heading out?" card, when the profile has no emergency email: a quiet row to add
 * one. It sits on the page, not the board, so the board holds only what tapping out needs.
 */
export function SafeReturnHint({ offer }: { offer: SafeReturnOffer }): ReactNode {
  const c = useColors();
  // A flat L1 pane on Today's ambient light (opaque elsewhere), like the cards around it.
  const surface = useCardSurface({ flat: true });
  if (offer.kind !== "hint") return null;
  return (
    <Press
      onPress={() => {
        haptic.tap();
        router.navigate("/profile/outing-details");
      }}
      accessibilityRole="link"
      accessibilityLabel="Add your emergency contact's email so they can follow you until you're back"
      style={[
        surface,
        {
          flexDirection: "row",
          alignItems: "center",
          gap: space(2),
          minHeight: 48,
          paddingHorizontal: space(4),
          paddingVertical: space(2),
          borderRadius: radius.card,
          borderCurve: "continuous",
        },
      ]}
    >
      <Ionicons name="mail-outline" size={18} color={c.muted} />
      <Text style={[type.caption, { flex: 1, color: c.muted }]}>
        Add your emergency contact&apos;s email to let them follow until you&apos;re back.
      </Text>
      <Ionicons name="chevron-forward" size={16} color={c.muted} />
    </Press>
  );
}

/**
 * On the "Heading out?" card, when the profile has an emergency email: the tick. Applies to
 * both scanning at the gate (the dock's Scan reads it) and logging a trip.
 */
export function SafeReturnTick({
  offer,
  checked,
  onChange,
}: {
  offer: SafeReturnOffer;
  checked: boolean;
  onChange: (next: boolean) => void;
}): ReactNode {
  const c = useColors();
  if (offer.kind !== "tick") return null;
  const label = `Let ${offer.name} follow until I'm back`;
  return (
    <Press
      onPress={() => {
        haptic.tap();
        onChange(!checked);
      }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={`${label}. Emails them a link to your live location; it stops when you're back.`}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: space(4), minHeight: 48 }}
    >
      <Ionicons
        name={checked ? "checkbox" : "square-outline"}
        size={24}
        color={checked ? c.accent : c.onBoard}
      />
      {/* A label-and-value stack: the 4 dp half step. */}
      <View style={{ flex: 1, gap: space(1) }}>
        <Text style={[type.label, { color: c.onBoard }]}>{label}</Text>
        <Text style={[type.caption, { color: c.boardMuted }]}>
          We email them a link to your live location. It stops when you&apos;re back, and
          they&apos;re told if you&apos;re 30 minutes late.
        </Text>
      </View>
    </Press>
  );
}

/** "clock" / "refused": the phone sends, but the server refuses its fixes (see task.ts). */
type Status = "loading" | "sending" | "paused" | "stopped" | SendProblem;

const REFUSED: Record<SendProblem, string> = {
  clock: "Your phone's clock is ahead. Turn on automatic date and time in Settings.",
  refused: "Lumiback isn't accepting this phone's location. Open Live to check the share.",
};

/**
 * On the "You're out" card: whether the emergency contact can follow, and a way to send the
 * location again if this phone isn't (app closed from recents, location turned off).
 */
export function SafeReturnStatus({
  sessionId,
  notice,
}: {
  sessionId: string;
  notice: string | null;
}): ReactNode {
  const c = useColors();
  const [status, setStatus] = useState<Status>("loading");
  const [problem, setProblem] = useState<string | null>(notice);
  // What the last tap couldn't get past, so the settings that fix it are one tap away.
  const [fix, setFix] = useState<"denied" | "servicesOff" | null>(null);
  const [busy, setBusy] = useState(false);

  const check = useCallback(async (): Promise<void> => {
    const [share, sending, refused] = await Promise.all([
      api<ShareSession>(`/sessions/${sessionId}`).catch(() => null),
      // For this share: the service may be running for another one only (a share started on
      // the Live tab, when sending for this one failed at check-out).
      isSendingFor(sessionId),
      sendProblem(sessionId),
    ]);
    // Unknown (offline): what the student chose, so say it's on.
    if (share && share.status !== "active") setStatus("stopped");
    else if (sending && refused) setStatus(refused);
    else setStatus(sending ? "sending" : "paused");
  }, [sessionId]);

  useFocusEffect(
    useCallback(() => {
      void check();
    }, [check]),
  );
  // The share may have been stopped, or Android's location switched off, while away.
  useRefreshOnReturn(() => void check());

  const send = async (): Promise<void> => {
    setBusy(true);
    const result = await sendForOuting(sessionId);
    setProblem(safeReturnNotice(true, sessionId, result));
    setFix(result === "denied" || result === "servicesOff" ? result : null);
    if (result === "started") haptic.success();
    else haptic.warning();
    await check();
    setBusy(false);
  };

  if (status === "loading") return null;
  if (status === "stopped") {
    return (
      <Text style={[type.caption, { color: c.boardMuted }]} accessibilityRole="text">
        You stopped sharing with your emergency contact. Their link no longer works.
      </Text>
    );
  }
  return (
    <View style={{ gap: space(2) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
        <Ionicons
          name={status === "sending" ? "radio" : "pause-circle-outline"}
          size={18}
          color={status === "sending" ? c.ledGood : c.boardMuted}
        />
        <Text style={[type.label, { flex: 1, color: c.onBoard }]}>
          {status === "sending"
            ? "Your emergency contact can follow you until you're back"
            : "Your emergency contact can't see where you are right now"}
        </Text>
      </View>
      {status === "clock" || status === "refused" ? (
        <Text style={[type.caption, { color: c.boardMuted }]} accessibilityRole="alert">
          {REFUSED[status]}
        </Text>
      ) : null}
      {status === "paused" ? (
        <>
          {problem ? (
            <Text style={[type.caption, { color: c.boardMuted }]} accessibilityRole="alert">
              {problem}
            </Text>
          ) : null}
          {fix ? (
            <Button
              label={settingsLabel(fix)}
              variant="onBoardOutline"
              style={{ minHeight: 48 }}
              onPress={() => void openLocationSettings(fix)}
            />
          ) : null}
          <Button
            label="Send my location"
            variant="onBoardOutline"
            busy={busy}
            busyLabel="Starting…"
            style={{ minHeight: 48 }}
            onPress={() => void send()}
          />
        </>
      ) : null}
    </View>
  );
}
