import type { ReactNode } from "react";
import { Switch } from "react-native";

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
import { NotificationProblemCard } from "@/screens/notification-problem";
import { haptic } from "@/ui/haptics";
import { Row, Screen, Section } from "@/ui/kit";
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
  const staff = isStaff(user?.role);
  // Return reminders and the hostel board are a student's switches (notificationSwitches).
  const shown = notificationSwitches(!staff);

  const toggle = (key: Toggle, value: boolean): void => {
    haptic.tap();
    // Server push follows the same switches: re-register with the new muted channels.
    void setPrefs({ [key]: value } as Partial<Prefs>).then(() => registerPush());
  };

  return (
    <Screen edges={["bottom"]}>
      {/* Off for the whole app, or only the Safety alerts channel (Android's settings). */}
      <NotificationProblemCard
        staff={staff}
        offBody="Android is blocking notifications from Lumiback, so none of the choices below can reach you."
      />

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
