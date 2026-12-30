import Ionicons from "@expo/vector-icons/Ionicons";
import type { ReactNode } from "react";
import { View } from "react-native";

import { haptic } from "@/ui/haptics";
import { Press, T } from "@/ui/kit";
import { space, useColors } from "@/ui/theme";

/** One checkbox with its label (and an optional line under it), a 48 pt target. */
export function Tick({
  label,
  detail,
  checked,
  onChange,
}: {
  label: string;
  detail?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}): ReactNode {
  const c = useColors();
  return (
    <Press
      onPress={() => {
        haptic.tap();
        onChange(!checked);
      }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      // The label replaces the row's text for a screen reader, so it carries the detail too.
      accessibilityLabel={detail ? `${label}. ${detail}` : label}
      style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: space(4) }}
    >
      <Ionicons
        name={checked ? "checkbox" : "square-outline"}
        size={24}
        color={checked ? c.accent : c.muted}
      />
      <View style={{ flex: 1, gap: space(1) }}>
        <T>{label}</T>
        {detail ? <T tone="caption">{detail}</T> : null}
      </View>
    </Press>
  );
}
