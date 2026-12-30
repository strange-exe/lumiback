import type { ReactNode } from "react";
import { View } from "react-native";

import { formatDate } from "@/lib/time";
import { T } from "@/ui/kit";
import { space, useColors } from "@/ui/theme";

import type { Release } from "./changelog";

/** One release: version and date, its title, and what changed as short points. */
export function ReleaseNotes({
  release,
  heading = true,
}: {
  release: Release;
  /** false when the surrounding sheet already names the release. */
  heading?: boolean;
}): ReactNode {
  const c = useColors();
  return (
    <View style={{ gap: space(2) }}>
      {heading ? (
        // A label-and-value stack: the 4 dp half step.
        <View style={{ gap: space(1) }}>
          <T tone="label">{release.title}</T>
          <T tone="caption">
            Version {release.version} · {formatDate(release.date)}
          </T>
        </View>
      ) : null}
      {release.points.map((point) => (
        <View key={point} style={{ flexDirection: "row", gap: space(2) }}>
          {/* An 8 dp bullet, centred on the body's 24 dp first line. */}
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              marginTop: 8,
              backgroundColor: c.accent,
            }}
          />
          <T style={{ flex: 1 }}>{point}</T>
        </View>
      ))}
    </View>
  );
}
