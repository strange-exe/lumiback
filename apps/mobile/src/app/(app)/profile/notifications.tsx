import * as Notifications from "expo-notifications";
import { useFocusEffect } from "expo-router";
import { useCallback, useState, type ReactNode } from "react";
import { Linking, Switch } from "react-native";

import { useAuth } from "@/lib/auth";
import { isStaff } from "@/lib/office";
import {
  notificationSwitches,
  setPrefs,
  usePrefs,
  type NotificationSwitch,
  type Prefs,
} from "@/lib/prefs";
import { registerPush } from "@/notify/push";
import { allowNotifications } from "@/notify/notify";
import { haptic } from "@/ui/haptics";
import { Button, Card, Row, Screen, Section, T } from "@/ui/kit";
import { useColors } from "@/ui/theme";

type Toggle = NotificationSwitch;

const TOGGLES: { key: Toggle; title: string; detail: string }[] = [
  {
    key: "followRequests",
    title: "Follow requests",
    detail: "When someone enters your code while you're sharing.",
  },
  {
    key: "returnReminders",
    title: "Return reminders",
    detail:
      "10 minutes before you're due back, and when you're due. The \"are you OK?\" alert when you're 30 minutes late always comes through.",
  },
  {
    key: "shareStatus",
    title: "Sharing and requests",
    detail:
      "When a live share ends on its own, and when the hostel office decides your outing request.",
  },
  {
    key: "hostelBoard",
    title: "Hostel board",
    detail: "New posts from your hostel office (timings, mess, laundry).",
  },
];

export default function NotificationSettings(): ReactNode {
  const c = useColors();
  const prefs = usePrefs();
  const { user } = useAuth();
  // The hostel board's switch is a student's only (staff get no board pushes).
  const shown = notificationSwitches(!isStaff(user?.role));
  const [system, setSystem] = useState<"granted" | "denied" | "undetermined" | null>(null);

  // Re-checked on focus: the student may come back from Android settings.
  useFocusEffect(
    useCallback(() => {
      void Notifications.getPermissionsAsync().then((p) => setSystem(p.status));
    }, []),
  );

  const toggle = (key: Toggle, value: boolean): void => {
    haptic.tap();
    // Server push follows the same switches: re-register with the new muted channels.
    void setPrefs({ [key]: value } as Partial<Prefs>).then(() => registerPush());
  };

  return (
    <Screen edges={["bottom"]}>
      {system && system !== "granted" ? (
        <Card style={{ borderColor: c.accent }}>
          <T tone="headline">Notifications are off</T>
          <T tone="muted">
            Android is blocking notifications from Lumiback, so none of the choices below can reach
            you.
          </T>
          {system === "undetermined" ? (
            <Button
              label="Allow notifications"
              onPress={() =>
                void allowNotifications().then((ok) => setSystem(ok ? "granted" : "denied"))
              }
            />
          ) : (
            <Button label="Open Android settings" onPress={() => void Linking.openSettings()} />
          )}
        </Card>
      ) : null}

      <Section footer="Changes apply straight away, on this phone.">
        {TOGGLES.filter((t) => shown.includes(t.key)).map((t) => (
          <Row
            key={t.key}
            title={t.title}
            detail={t.detail}
            // One focus stop that reads "title, detail, switch, on/off" (the Switch is hidden).
            accessibilityRole="switch"
            selected={prefs[t.key]}
            onPress={() => toggle(t.key, !prefs[t.key])}
            trailing={
              <Switch
                value={prefs[t.key]}
                onValueChange={(v) => toggle(t.key, v)}
                trackColor={{ true: c.accent, false: c.line }}
                thumbColor={c.surface}
              />
            }
          />
        ))}
      </Section>
    </Screen>
  );
}
