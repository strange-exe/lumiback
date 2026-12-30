import { Redirect, Stack } from "expo-router";
import type { ReactNode } from "react";

import { useAuth } from "@/lib/auth";
import { isStaff } from "@/lib/office";
import { headerTitle } from "@/ui/tab-stack";
import { useColors } from "@/ui/theme";
import { ViewAsFrame } from "@/ui/view-as-banner";

/** The hostel office: admins and wardens only (the API also checks, on every call). */
export default function OfficeLayout(): ReactNode {
  const { status, user } = useAuth();
  const c = useColors();
  if (status !== "signedIn") return <Redirect href="/sign-in" />;
  if (!isStaff(user?.role)) return <Redirect href="/today" />;
  return (
    <ViewAsFrame>
      <Stack
        screenOptions={{
          title: "Hostel office",
          headerStyle: { backgroundColor: c.page },
          headerTintColor: c.ink,
          headerTitleStyle: headerTitle,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: c.page },
          animation: "none", // switching sections replaces the screen in place
        }}
      >
        {/* Staff open the office from Today (OfficeHome); it has no hub screen of its own. */}
        <Stack.Screen name="students" options={{ animation: "default" }} />
        <Stack.Screen name="scans" options={{ animation: "default" }} />
        <Stack.Screen name="rules" options={{ animation: "default" }} />
        <Stack.Screen name="gates" options={{ animation: "default" }} />
        <Stack.Screen name="corrections" options={{ animation: "default" }} />
        <Stack.Screen name="late" options={{ animation: "default" }} />
        <Stack.Screen name="hostel" options={{ animation: "default" }} />
        {/* The hostel board: the office's list, and writing a post (also from Rules). */}
        <Stack.Screen name="board/index" options={{ animation: "default" }} />
        <Stack.Screen name="board/new" options={{ animation: "default" }} />
        {/* A student's history, opened from Students or the register. */}
        <Stack.Screen name="student/[id]" options={{ animation: "default", title: "History" }} />
      </Stack>
    </ViewAsFrame>
  );
}
