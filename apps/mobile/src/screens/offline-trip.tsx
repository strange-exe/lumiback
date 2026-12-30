import Ionicons from "@expo/vector-icons/Ionicons";
import type { ReactNode } from "react";
import { Alert, Linking, Text, View } from "react-native";

import { telHref } from "@/lib/alerts";
import { IN } from "@/lib/led";
import { formatPhone } from "@/lib/office";
import {
  offlineBackBy,
  offlineFooter,
  offlineLeftAt,
  offlineReading,
  type OfflineView,
} from "@/lib/today-cache";
import { useNow } from "@/lib/use-now";
import { haptic } from "@/ui/haptics";
import { Button, Card, T } from "@/ui/kit";
import { LedBoard } from "@/ui/led";
import { radius, space, type, useColors } from "@/ui/theme";

function call(phone: string): void {
  Linking.openURL(telHref(phone)).catch(() =>
    Alert.alert("Couldn't start a call", `Call ${formatPhone(phone)} from your phone app.`),
  );
}

/**
 * Today while Lumiback can't be reached: the last trip it showed, marked with when, and
 * read-only. Only what works without the server is offered: calling the hostel office.
 */
export function OfflineTrip({
  view,
  onRetry,
  busy = false,
}: {
  view: OfflineView;
  /** Today's pull-down retry as a button; the launch screen has its own. */
  onRetry?: () => void;
  busy?: boolean;
}): ReactNode {
  const c = useColors();
  const now = useNow(15_000);
  const o = view.outing;
  const dueMs = o ? Date.parse(o.expected_return_at) : 0;
  // The due time can't move while offline, so the countdown stays true from the phone's clock.
  const late = o !== null && now > dueMs;
  const phone = o?.office?.phone ?? null;

  return (
    <View style={{ gap: space(4) }}>
      <View
        accessible
        accessibilityRole="text"
        accessibilityLabel={`${view.asOf}. Lumiback can't be reached, so this can't change until it can.`}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: space(4),
          // Opaque: its warn line never sits on the ambient light itself (spec 2.4).
          backgroundColor: c.warnSoft,
          borderRadius: radius.control,
          borderCurve: "continuous",
          padding: space(4),
        }}
      >
        <Ionicons name="cloud-offline-outline" size={22} color={c.warn} />
        <View style={{ flex: 1, gap: space(1) }}>
          <T tone="label" style={{ color: c.warn }}>
            {view.asOf}
          </T>
          <T tone="caption" style={{ color: c.ink }}>
            Lumiback can&apos;t be reached, so this is the last thing it showed.
          </T>
        </View>
      </View>

      {o ? (
        <LedBoard
          label={late ? "Late by" : "Time left"}
          labelTone={late ? "late" : "muted"}
          aside={o.out_via === "gate" ? "Verified at the gate" : "Self-reported"}
          asideTone={o.out_via === "gate" ? "in" : "muted"}
          reading={offlineReading(o, now)}
        >
          <Text style={[type.title, { color: c.onBoard }]} numberOfLines={2}>
            {o.destination ?? (o.home_leave ? "Home leave" : "Out and about")}
          </Text>
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space(4) }}>
            <View style={{ gap: space(1) }}>
              <Text style={[type.caption, { color: c.boardMuted }]}>Left</Text>
              <Text style={[type.label, { color: c.onBoard, fontVariant: ["tabular-nums"] }]}>
                {offlineLeftAt(o)}
              </Text>
            </View>
            <View style={{ gap: space(1), alignItems: "flex-end" }}>
              <Text style={[type.caption, { color: c.boardMuted }]}>Back by</Text>
              <Text style={[type.label, { color: c.onBoard, fontVariant: ["tabular-nums"] }]}>
                {offlineBackBy(o)}
              </Text>
            </View>
          </View>
          {o.original_return_at && view.due ? (
            <Text style={[type.caption, { color: c.boardMuted }]}>{view.due}</Text>
          ) : null}
        </LedBoard>
      ) : (
        <LedBoard label="On campus" labelTone="in" reading={IN}>
          <Text style={[type.title, { color: c.onBoard }]}>You were on campus</Text>
        </LedBoard>
      )}

      {/* The trip card: an L1 pane on Today's ambient light, opaque on the launch screen. */}
      <Card>
        <T tone="muted">{offlineFooter(o)}</T>
        {phone ? (
          <Button
            label="Call the hostel office"
            variant="secondary"
            accessibilityLabel={`Call the hostel office, ${formatPhone(phone)}`}
            icon="call"
            onPress={() => {
              haptic.tap();
              call(phone);
            }}
          />
        ) : null}
        {onRetry ? (
          <Button
            label="Try again"
            variant={phone ? "quiet" : "secondary"}
            busy={busy}
            busyLabel="Connecting…"
            onPress={onRetry}
          />
        ) : null}
      </Card>
    </View>
  );
}
