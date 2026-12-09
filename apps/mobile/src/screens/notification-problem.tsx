import type { ReactNode } from "react";

import { problemNotice } from "@/notify/plan";
import { useNotificationProblem } from "@/notify/use-notification-problem";
import { Button, Card, T } from "@/ui/kit";
import { useColors } from "@/ui/theme";

/**
 * "Notifications are off" (or only Safety alerts), with the action that fixes it; nothing when
 * they can reach this phone. Re-checked on focus and when the app comes back to the front, so
 * it goes away once they're allowed. `offBody`: the screen's own words for notifications
 * being off (Notification settings names its switches). `staff`: a warden's or the office's
 * phone, where Safety alerts bring escalations, Help and call requests, never a late check.
 */
export function NotificationProblemCard({
  offBody,
  staff = false,
}: {
  offBody?: string;
  staff?: boolean;
}): ReactNode {
  const c = useColors();
  const { problem, fix } = useNotificationProblem();
  if (!problem) return null;
  const notice = problemNotice(problem, staff);
  const body = problem !== "safety-off" && offBody ? offBody : notice.body;
  return (
    <Card style={{ borderColor: c.accent }}>
      <T tone="headline" accessibilityRole="header">
        {notice.title}
      </T>
      <T tone="muted">{body}</T>
      <Button label={notice.action} onPress={fix} />
    </Card>
  );
}
