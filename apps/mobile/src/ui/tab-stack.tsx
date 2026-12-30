import { Stack } from "expo-router";
import type { ReactNode } from "react";

import { type, useColors } from "@/ui/theme";

/**
 * A native header's title: the headline step (20), as a card title is (spec section 3, Profile:
 * "native header 18 becomes headline 20"). A native header takes no line height or tracking.
 */
export const headerTitle = {
  fontFamily: type.headline.fontFamily,
  fontSize: type.headline.fontSize,
} as const;

/**
 * The stack inside each tab. Tab home screens draw their own large heading (no app bar);
 * pushed screens get a native header with a back arrow.
 */
export function TabStack({ children }: { children?: ReactNode }): ReactNode {
  const c = useColors();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: c.page },
        headerTintColor: c.ink,
        headerTitleStyle: headerTitle,
        headerShadowVisible: false,
        contentStyle: { backgroundColor: c.page },
        animation: "default",
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      {children}
    </Stack>
  );
}
