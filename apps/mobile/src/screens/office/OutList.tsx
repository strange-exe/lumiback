import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { office } from "@/lib/office-api";
import { formatMinutes, formatStamp, formatTime } from "@/lib/time";
import type { OfficeOuting } from "@/lib/types";
import { CorrectionSheet } from "@/screens/correction-sheet";
import { LateNote } from "@/screens/office/LateNote";
import { Press, Section, Segmented, StatusChip, T } from "@/ui/kit";
import { fonts, space, useColors } from "@/ui/theme";

type Filter = "all" | "late" | "due";

const REPLY = { on_my_way: "On the way", safe: "Says they're safe" } as const;

/** Everyone out now, most urgent first (the API sorts by return time). Each row can record the
 * student's return (a forgotten tap-in), with a time and a reason. */
export function OutList({
  outings,
  onChanged,
}: {
  outings: OfficeOuting[];
  onChanged: () => void;
}): ReactNode {
  const [filter, setFilter] = useState<Filter>("all");
  const [recording, setRecording] = useState<OfficeOuting | null>(null);
  const late = outings.filter((o) => o.status === "overdue");
  const shown =
    filter === "late"
      ? late
      : filter === "due"
        ? outings.filter((o) => o.status !== "overdue")
        : outings;
  return (
    <View style={{ gap: space(4) }}>
      <Segmented
        label="Show"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: `Everyone (${outings.length})` },
          { value: "late", label: `Late (${late.length})` },
          { value: "due", label: "Not yet due" },
        ]}
      />
      {shown.length === 0 ? (
        <T tone="muted" style={{ textAlign: "center", paddingVertical: space(6) }}>
          {filter === "late"
            ? "Nobody is late."
            : "Nobody is out right now. Students appear here when they tap out at a gate or check out in the app."}
        </T>
      ) : (
        <Section>
          {shown.map((o) => (
            <OutRow key={o.id} outing={o} onRecord={() => setRecording(o)} />
          ))}
        </Section>
      )}
      {recording ? (
        <CorrectionSheet
          key={recording.id}
          target={recording}
          side="office"
          onClose={() => setRecording(null)}
          submit={async (body) => {
            await office.correct(recording.id, body);
          }}
          onDone={() => {
            setRecording(null);
            onChanged();
          }}
        />
      ) : null}
    </View>
  );
}

function OutRow({
  outing: o,
  onRecord,
}: {
  outing: OfficeOuting;
  onRecord: () => void;
}): ReactNode {
  const c = useColors();
  const isLate = o.status === "overdue";
  return (
    <View style={{ padding: space(4), gap: space(1) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
        <T style={{ flex: 1, fontFamily: fonts.semibold }} numberOfLines={1}>
          {o.name}
        </T>
        {o.home_leave ? <StatusChip label="Home leave" tone="muted" /> : null}
        <StatusChip
          label={isLate ? `${formatMinutes(o.late_minutes)} late` : "Out"}
          tone={isLate ? "danger" : "out"}
        />
      </View>
      <T tone="caption" numberOfLines={1}>
        {[o.roll_no, o.hostel, o.destination ? `to ${o.destination}` : null]
          .filter(Boolean)
          .join(" · ")}
      </T>
      <View
        // An icon and its words: the 4 dp half step.
        style={{ flexDirection: "row", alignItems: "center", gap: space(1), flexWrap: "wrap" }}
      >
        {o.out_via === "gate" ? (
          <Ionicons name="checkmark-circle" size={16} color={c.good} />
        ) : null}
        <T tone="caption">
          {[
            `Left ${formatTime(o.left_at)}${o.out_via === "gate" && o.out_gate ? ` at ${o.out_gate}` : o.out_via === "self" ? " (self-reported)" : ""}`,
            // A home leave is due back on another day: say which.
            `due ${o.home_leave ? formatStamp(o.expected_return_at) : formatTime(o.expected_return_at)}`,
            o.late_reply ? REPLY[o.late_reply] : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </T>
      </View>
      <LateNote outing={o} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: space(6) }}>
        <Press
          onPress={onRecord}
          accessibilityLabel={`Record ${o.name}'s return`}
          style={{ minHeight: 48, justifyContent: "center", alignSelf: "flex-start" }}
        >
          <T tone="label" style={{ color: c.link }}>
            Record return
          </T>
        </Press>
        {o.student_id ? (
          <Press
            onPress={() =>
              router.push({
                pathname: "/office/student/[id]",
                params: { id: o.student_id ?? "" },
              })
            }
            accessibilityLabel={`${o.name}'s history`}
            style={{ minHeight: 48, justifyContent: "center", alignSelf: "flex-start" }}
          >
            <T tone="label" style={{ color: c.link }}>
              History
            </T>
          </Press>
        ) : null}
      </View>
    </View>
  );
}
