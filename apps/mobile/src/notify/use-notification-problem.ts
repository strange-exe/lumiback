import * as Notifications from "expo-notifications";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState, Linking, Platform } from "react-native";

import { allowNotifications } from "@/notify/notify";
import { notificationProblem, SAFETY_CHANNEL, type NotificationProblem } from "@/notify/plan";

/**
 * Whether Lumiback's notifications can reach this phone (notificationProblem), checked when
 * the screen comes into view and when the app comes back to the front: the person may have
 * just changed it in Android's settings. `fix` asks again while Android still can, else opens
 * Android's settings for Lumiback (where its channels are too).
 */
export function useNotificationProblem(): { problem: NotificationProblem; fix: () => void } {
  const [problem, setProblem] = useState<NotificationProblem>(null);

  const check = useCallback(async (): Promise<void> => {
    try {
      const permission = await Notifications.getPermissionsAsync();
      let safetyOff = false;
      // status, not granted: see notificationProblem (Android 13+ switched off in settings).
      if (permission.status === "granted" && Platform.OS === "android") {
        // Null before the app has made it: nothing is off yet.
        const channel = await Notifications.getNotificationChannelAsync(SAFETY_CHANNEL);
        safetyOff = channel?.importance === Notifications.AndroidImportance.NONE;
      }
      setProblem(notificationProblem(permission, safetyOff));
    } catch {
      setProblem(null); // can't tell: no warning rather than a wrong one
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void check();
    }, [check]),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    return () => subscription.remove();
  }, [check]);

  const fix = useCallback((): void => {
    if (problem !== "ask") {
      void Linking.openSettings();
      return;
    }
    // Android's own prompt; checked again after, whatever the answer.
    void allowNotifications().then(check, check);
  }, [problem, check]);

  return { problem, fix };
}
