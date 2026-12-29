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
import { usePrefs, type ThemeName } from "@/lib/prefs";
import { AmbientLight } from "@/ui/backdrop";
import { LedBoard } from "@/ui/led";
import { useMotionSetting } from "@/ui/motion";
import { useSolidSurfaces } from "@/ui/surfaces";
import { layout, space, type, useColors } from "@/ui/theme";

const DOTS = require("../../assets/led/dot-dark.png");

/**
 * The launcher icon's mark ("Seam"), cropped close, in each theme's dark colours: the band is
 * dark in every mode. Rendered by scripts/app-icon/render.js from the icon's own SVG sources.
 */
const MARKS: Record<ThemeName, number> = {
  gate: require("../../assets/mark/seam-gate.png"),
  led: require("../../assets/mark/seam-led.png"),
  dusk: require("../../assets/mark/seam-dusk.png"),
};

/** The mark's size, the LED figure's, and the band's padding: small enough that at font scale 1
 *  the whole form, Sign in included, is on a 412x915 dp phone's first screen (sign-in.test.ts). */
export const HERO = {
  mark: 40,
  figure: 48,
  pad: space(4),
  gap: space(4),
  headlineScale: 1.5,
  /** From the band's bottom edge to the form. The page puts layout.section between its parts;
   *  the band's negative bottom margin takes the difference back. */
  formGap: space(4),
} as const;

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
  const { theme } = usePrefs();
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
        // The form sits HERO.formGap under the band, not the page's full section gap.
        marginBottom: HERO.formGap - layout.section,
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
          paddingTop: insets.top + HERO.pad,
          paddingBottom: HERO.pad,
          gap: HERO.gap,
        }}
      >
        <View style={{ gap: space(2) }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space(2) }}>
            <Image
              testID="hero-mark"
              source={MARKS[theme]}
              importantForAccessibility="no"
              accessibilityElementsHidden
              style={{ width: HERO.mark, height: HERO.mark }}
            />
            <Text style={[type.headline, { color: c.onHero }]}>Lumiback</Text>
          </View>
          {/* Already 39 dp: it grows to 1.5x at most, so at font scale 2 the email field still
              starts on the first screen. Everything else in the band grows in full. */}
          <Text
            style={[type.display, { color: c.onHero }]}
            accessibilityRole="header"
            maxFontSizeMultiplier={HERO.headlineScale}
          >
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
      accessibilityLabel="An example of the status board a student sees while out: time left until they're due back at 9:30 PM, after tapping out at the main gate at 8:18 PM."
    >
      {/* No sharing line here: the band stays short enough to leave the form on screen. */}
      <LedBoard
        label="Time left"
        aside="Example"
        reading={timeLeft(minutes)}
        figureSize={HERO.figure}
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
