import type { ReactNode } from "react";
import { View } from "react-native";

import { officeLateNote, type RunningLateFields } from "@/lib/running-late";
import { formatTime } from "@/lib/time";
import { T } from "@/ui/kit";

/**
 * The student said they were running late: by how much, the time it replaced, and their
 * reason (office only; followers never see the reason). Nothing when they didn't.
 */
export function LateNote({ outing }: { outing: RunningLateFields }): ReactNode {
  const note = officeLateNote(outing, formatTime);
  if (!note) return null;
  return (
    // Two lines of one note: no gap, the caption's 20 dp lines space them.
    <View>
      <T tone="caption">{note.moved}</T>
      {note.reason ? <T tone="caption">{`Reason: ${note.reason}`}</T> : null}
    </View>
  );
}
