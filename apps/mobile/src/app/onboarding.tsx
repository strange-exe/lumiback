import { router } from "expo-router";
import { useRef, useState, type ReactNode } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { reportCaughtError } from "@/lib/error-handler";
import { setPrefs } from "@/lib/prefs";
import { allowNotifications } from "@/notify/notify";
import { DotBackground } from "@/ui/backdrop";
import { haptic } from "@/ui/haptics";
import { Illustration, type IllustrationName } from "@/ui/illustration";
import { Button, T } from "@/ui/kit";
import { FadeIn } from "@/ui/motion";
import { usePane } from "@/ui/surfaces";
import { layout, radius, space, type, useColors } from "@/ui/theme";

interface Step {
  art: IllustrationName;
  eyebrow: string;
  title: string;
  body: string;
}

const STEPS: Step[] = [
  {
    art: "gate",
    eyebrow: "Going out",
    title: "Tap out at the gate",
    body: "Scan the code at the gate when you leave and again when you're back. No register, no queue. On days that need approval, ask the hostel office from Today first.",
  },
  {
    art: "pin",
    eyebrow: "On your terms",
    title: "Share your way back",
    body: "Friends and family see your live location only after you approve them, and only while you're sharing.",
  },
  {
    art: "lantern-lit",
    eyebrow: "Stay in the loop",
    title: "Nudges that matter",
    body: "Reminders 10 minutes before you're due back and when you're due, a check-in if you're running late, word when your outing request is decided, and a ping when someone asks to follow you.",
  },
];

/** How tall the art card is: 300 dp on a typical phone (800 dp tall, default font), smaller on a
 * shorter window (a larger display size) or with a larger font so the step text has room. */
function artCard(height: number, fontScale: number): { card: number; art: number } {
  const card = Math.round(Math.min(300, Math.max(160, (height * 0.375) / fontScale)));
  return { card, art: Math.round((card * 5) / 6) };
}

export default function Onboarding(): ReactNode {
  const c = useColors();
  const { width, height, fontScale } = useWindowDimensions();
  const { card, art } = artCard(height, fontScale);
  const pane = usePane();
  const pager = useRef<ScrollView>(null);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const last = index === STEPS.length - 1;

  const go = (i: number): void => {
    haptic.tap();
    pager.current?.scrollTo({ x: i * width, animated: true });
    setIndex(i);
  };

  const finish = async (askForNotifications: boolean): Promise<void> => {
    setBusy(true);
    try {
      if (askForNotifications) await allowNotifications().catch(() => false);
      // setPrefs updates the in-memory value before it writes, so Today is right even if the
      // write fails; the failure is only reported.
      await setPrefs({ onboarded: true }).catch(reportCaughtError);
      haptic.success();
      router.replace("/today");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.page }}>
      {/* Ambient light behind the tour (spec 2.4). Only link words, plain text and filled
          buttons sit on it; the art is on an L1 pane. */}
      <DotBackground ambient />
      <View style={{ flexDirection: "row", justifyContent: "flex-end", padding: layout.gutter }}>
        {!last ? (
          <Button label="Skip" variant="quiet" onPress={() => void finish(false)} />
        ) : (
          // Skip's own height, so the page doesn't jump on the last step.
          <View style={{ height: 48 }} />
        )}
      </View>

      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
        style={{ flex: 1 }}
      >
        {STEPS.map((step, i) => (
          // Each step scrolls on its own: with a larger display or font size the art and text
          // can be taller than the page, and a fixed page clipped them at both ends.
          <ScrollView
            key={step.art}
            accessibilityElementsHidden={i !== index}
            importantForAccessibility={i === index ? "auto" : "no-hide-descendants"}
            style={{ width }}
            contentContainerStyle={{
              flexGrow: 1,
              paddingHorizontal: layout.gutter,
              paddingVertical: space(2),
              gap: space(6),
              justifyContent: "center",
            }}
            contentInsetAdjustmentBehavior="automatic"
            persistentScrollbar
          >
            <View
              style={[
                // An L1 pane on the light (the plain surface under solid surfaces).
                pane,
                {
                  height: card,
                  borderRadius: radius.sheet,
                  borderCurve: "continuous",
                  alignItems: "center",
                  justifyContent: "center",
                },
              ]}
            >
              {i === index ? (
                <FadeIn>
                  <Illustration name={step.art} size={art} />
                </FadeIn>
              ) : (
                <Illustration name={step.art} size={art} />
              )}
            </View>
            <View style={{ gap: space(2) }}>
              <T style={[type.eyebrow, { color: c.muted }]}>{step.eyebrow}</T>
              <T tone="title" accessibilityRole="header">
                {step.title}
              </T>
              <T tone="muted">{step.body}</T>
            </View>
          </ScrollView>
        ))}
      </ScrollView>

      <View style={{ padding: layout.gutter, gap: space(6) }}>
        <View
          accessibilityLabel={`Step ${index + 1} of ${STEPS.length}`}
          style={{ flexDirection: "row", gap: space(2), justifyContent: "center" }}
        >
          {STEPS.map((step, i) => (
            <View
              key={step.art}
              style={{
                width: i === index ? 24 : 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: i === index ? c.accent : c.line,
              }}
            />
          ))}
        </View>
        {last ? (
          <View style={{ gap: space(2) }}>
            <Button
              label="Turn on notifications"
              busy={busy}
              busyLabel="Setting up…"
              onPress={() => void finish(true)}
            />
            <Button label="Not now" variant="quiet" onPress={() => void finish(false)} />
          </View>
        ) : (
          <Button label="Next" onPress={() => go(index + 1)} />
        )}
      </View>
    </SafeAreaView>
  );
}
