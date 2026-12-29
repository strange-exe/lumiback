import { useEffect, useState, type ReactNode } from "react";
import {
  Image,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { timeLeft } from "@/lib/led";
import { AmbientLight } from "@/ui/backdrop";
import { Illustration } from "@/ui/illustration";
import { LedBoard } from "@/ui/led";
import { useMotionSetting } from "@/ui/motion";
import { useSolidSurfaces } from "@/ui/surfaces";
import { layout, space, type, useColors } from "@/ui/theme";

const DOTS = require("../../assets/led/dot-dark.png");

/** The example countdown: 1:12 h down to 58 min, a minute every few seconds, then again. */
const START = 72;
const END = 58;
const STEP_MS = 3_000;

/** The band's least height: 40% of the window, never under 200 or over 320 dp. */
export function bandMinHeight(windowHeight: number): number {
  return Math.min(320, Math.max(200, windowHeight * 0.4));
}

/**
 * Sign-in's hero (redesign spec 2.6): a full-bleed band of the always-dark hero colour under the
 * status bar, lit by two still fields of the hero accent over a faint dot grid, holding the mark,
 * the name, the headline and the live board at work. No photo. It has no fixed height: at a
 * large font size it grows with its words. It holds nothing to press.
 */
export function SignInHero({
  onLayout,
}: {
  /** The band's height, for the status bar's switch once it scrolls away. */
  onLayout: (e: LayoutChangeEvent) => void;
}): ReactNode {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const solid = useSolidSurfaces();
  const [band, setBand] = useState({ width, height: bandMinHeight(height) });
  return (
    <View
      testID="hero-band"
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setBand({ width: w, height: h });
        onLayout(e);
      }}
      style={{
        // Edge to edge, from the top of the screen: it undoes the page's gutter.
        marginHorizontal: -layout.gutter,
        marginTop: -layout.gutter,
        minHeight: bandMinHeight(height),
        backgroundColor: c.hero,
        overflow: "hidden",
      }}
    >
      <View
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={StyleSheet.absoluteFill}
      >
        <Image
          testID="hero-dots"
          source={DOTS}
          resizeMode="repeat"
          style={{ width: "100%", height: "100%", tintColor: c.heroLine }}
        />
        {solid ? null : (
          <AmbientLight
            size={band.width * 1.2}
            fields={[
              {
                id: "hero-ambient-a",
                colour: c.heroAmbient,
                x: band.width * 0.2,
                y: band.height * 0.1,
              },
              {
                id: "hero-ambient-b",
                colour: c.heroAmbient,
                x: band.width * 0.85,
                y: band.height * 0.7,
              },
            ]}
          />
        )}
      </View>
      <View
        testID="hero-content"
        style={{
          paddingHorizontal: space(4),
          paddingTop: insets.top + space(6),
          paddingBottom: space(6),
          gap: space(6),
        }}
      >
        <View style={{ gap: space(4) }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space(1) }}>
            <Illustration name="lantern-lit" size={56} variant="hero" />
            <Text style={[type.headline, { color: c.onHero }]}>Lumiback</Text>
          </View>
          <Text style={[type.display, { color: c.onHero }]} accessibilityRole="header">
            {"Head out.\nGet back safe."}
          </Text>
        </View>
        <ExampleBoard />
      </View>
    </View>
  );
}

/**
 * The status board a student sees while out, running an example countdown so it reads as live.
 * Marked "Example", and one stop for screen readers with the same example in words. Still with
 * Android's Remove animations.
 */
function ExampleBoard(): ReactNode {
  const reduced = useMotionSetting();
  const [minutes, setMinutes] = useState(START);
  useEffect(() => {
    if (reduced !== false) return;
    const timer = setInterval(() => setMinutes((m) => (m <= END ? START : m - 1)), STEP_MS);
    return () => clearInterval(timer);
  }, [reduced]);
  return (
    <View
      testID="hero-board"
      accessible
      accessibilityLabel="An example of the status board a student sees while out: time left until they're due back at 9:30 PM, after tapping out at the main gate at 8:18 PM, while sharing their location with two people."
    >
      <LedBoard
        label="Time left"
        aside="Example"
        reading={timeLeft(minutes)}
        figureSize={64}
        ticker="Sharing your location with Ananya and Dad until you're back"
      >
        <View style={{ flexDirection: "row", gap: space(4) }}>
          <Fact term="Left" value="Main Gate, 8:18 PM" />
          <Fact term="Back by" value="9:30 PM" />
        </View>
      </LedBoard>
    </View>
  );
}

function Fact({ term, value }: { term: string; value: string }): ReactNode {
  const c = useColors();
  return (
    <View style={{ flex: 1, gap: space(1) }}>
      <Text style={[type.caption, { color: c.boardMuted }]}>{term}</Text>
      <Text style={[type.label, { color: c.onBoard }]}>{value}</Text>
    </View>
  );
}
