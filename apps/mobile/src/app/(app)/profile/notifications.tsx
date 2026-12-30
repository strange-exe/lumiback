import { useCallback, type ReactNode } from "react";
import { Switch } from "react-native";

import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { isStaff } from "@/lib/office";
import {
  notificationSwitches,
  setPrefs,
  usePrefs,
  type NotificationSwitch,
  type Prefs,
} from "@/lib/prefs";
import type { Campus } from "@/lib/types";
import { useData } from "@/lib/use-data";
import { registerPush } from "@/notify/push";
import { NotificationProblemCard } from "@/screens/notification-problem";
import { haptic } from "@/ui/haptics";
import { Row, Screen, Section } from "@/ui/kit";
import { useColors } from "@/ui/theme";

type Toggle = NotificationSwitch;

/**
 * `leave`: home leave shows for this student (switched on, or a leave of theirs still open).
 * Its messages come under two of these
 * switches (the server's channels, backend/app/services/alerts.py), so they say so; while
 * leave is off, nothing here mentions it.
 */
function toggles(leave: boolean): { key: Toggle; title: string; detail: string }[] {
  return [
    {
      key: "followRequests",
      title: "Follow requests",
      detail: "When someone enters your code while you're sharing.",
    },
    {
      key: "returnReminders",
      title: "Return reminders",
      detail: `10 minutes before you're due back, and when you're due. The "are you OK?" alert when you're 30 minutes late always comes through.${
        leave ? " Also the reminder on the morning your home leave ends." : ""
      }`,
    },
    {
      key: "shareStatus",
      title: "Sharing and requests",
      detail: `When a live share ends on its own, and when the hostel office decides your outing request.${
        leave ? " Also news about your home leave, such as a decision or changed dates." : ""
      }`,
    },
    {
      key: "hostelBoard",
      title: "Hostel board",
      detail: "New posts from your hostel office (timings, mess, laundry).",
    },
  ];
}

export default function NotificationSettings(): ReactNode {
  const c = useColors();
  const prefs = usePrefs();
  const { user } = useAuth();
  const staff = isStaff(user?.role);
  // Return reminders and the hostel board are a student's switches (notificationSwitches).
  const shown = notificationSwitches(!staff);
  // Whether home leave shows for this student, as Today asks (absent from an older server, or no
  // answer: off). The words are a student's, so staff are not asked.
  const campus = useData(
    useCallback(
      () =>
        staff
          ? Promise.resolve(false)
          : api<Campus>("/campus").then(
              (c) => c.leave_enabled === true,
              () => false,
            ),
      [staff],
    ),
  );
  const leave = campus.data === true;

  const toggle = (key: Toggle, value: boolean): void => {
    haptic.tap();
    // Server push follows the same switches: re-register with the new muted channels.
    void setPrefs({ [key]: value } as Partial<Prefs>).then(() => registerPush());
  };

  return (
    // Ambient light at the top; the switches sit in a Section, an L1 pane (spec 2.4).
    <Screen edges={["bottom"]} ambient>
      {/* Off for the whole app, or only the Safety alerts channel (Android's settings). */}
      <NotificationProblemCard
        staff={staff}
        offBody="Android is blocking notifications from Lumiback, so none of the choices below can reach you."
      />

      <Section footer="Changes apply straight away, on this phone.">
        {toggles(leave)
          .filter((t) => shown.includes(t.key))
          .map((t) => (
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
                  trackColor={{ true: c.accent, false: c.field }}
                  thumbColor={c.surface}
                />
              }
            />
          ))}
      </Section>
    </Screen>
  );
}
