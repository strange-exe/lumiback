import { createElement, type ReactElement } from "react";
import {
  AccessibilityInfo,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { setPrefs } from "@/lib/prefs";
import { OnAmbient } from "@/ui/surfaces";
import {
  Button,
  Card,
  chipColours,
  Chips,
  Field,
  LoadingCard,
  LoadingRows,
  PasswordField,
  Row,
  Screen,
  Section,
  Segmented,
  StatusChip,
} from "@/ui/kit";
import { layout, palettes, type } from "@/ui/theme";

jest.mock("@expo/vector-icons/Ionicons", () => () => null);
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
}));

let tree: ReactTestRenderer | undefined;

async function render(element: ReactElement): Promise<ReactTestInstance> {
  await act(async () => {
    tree = create(element);
  });
  return tree!.root;
}

const flat = (node: ReactTestInstance): ViewStyle =>
  (StyleSheet.flatten(node.props.style as ViewStyle) ?? {}) as ViewStyle;

const textColour = (root: ReactTestInstance, words: string): unknown =>
  (
    StyleSheet.flatten(
      root.find((n) => n.type === Text && n.props.children === words).props.style as TextStyle,
    ) ?? {}
  ).color;

beforeEach(() => {
  // Press's spring waits for this answer; never giving one keeps animations out of these tests.
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockReturnValue(new Promise<boolean>(() => undefined));
});

afterEach(async () => {
  act(() => tree?.unmount());
  tree = undefined;
  jest.restoreAllMocks();
  await act(async () => setPrefs({ theme: "gate" }));
});

const THEMES = ["gate", "led", "dusk"] as const;

describe("role tokens in the kit", () => {
  it("writes secondary and quiet buttons in the link colour, in every theme", async () => {
    for (const theme of THEMES) {
      await act(async () => setPrefs({ theme }));
      const c = palettes[`${theme}/light`];
      const root = await render(
        createElement(View, null, [
          createElement(Button, {
            key: 1,
            label: "Copy",
            variant: "secondary",
            onPress: jest.fn(),
          }),
          createElement(Button, { key: 2, label: "Cancel", variant: "quiet", onPress: jest.fn() }),
          createElement(Button, { key: 3, label: "I'm back", onPress: jest.fn() }),
        ]),
      );
      expect(textColour(root, "Copy")).toBe(c.link);
      expect(textColour(root, "Cancel")).toBe(c.link);
      expect(textColour(root, "I'm back")).toBe(c.onAccent);
      act(() => tree?.unmount());
    }
  });

  it("marks a focused field, its caret and its selection with the focus colour", async () => {
    await act(async () => setPrefs({ theme: "dusk" }));
    const c = palettes["dusk/light"];
    const root = await render(createElement(Field, { label: "Where to?" }));
    const input = root.findAllByType(TextInput)[0]!;
    expect(input.props.cursorColor).toBe(c.focus);
    expect(input.props.selectionHandleColor).toBe(c.focus);
    expect(String(input.props.selectionColor).startsWith(c.focus)).toBe(true);
    // The box around the input: the field's one View with a 48 dp minimum height.
    const box = (): ReactTestInstance =>
      root.find((n) => n.type === View && flat(n).minHeight === 48);
    expect(flat(box()).borderColor).toBe(c.field);
    act(() => (input.props.onFocus as (e: unknown) => void)({}));
    expect(flat(box()).borderColor).toBe(c.focus);
  });

  it("gives the Out chip its own out colours, apart from the accent", async () => {
    for (const theme of THEMES) {
      await act(async () => setPrefs({ theme }));
      const c = palettes[`${theme}/light`];
      const root = await render(createElement(StatusChip, { label: "Out", tone: "out" }));
      expect(textColour(root, "Out")).toBe(c.outText);
      const chip = root.find((n) => n.type === View && flat(n).backgroundColor !== undefined);
      expect(flat(chip).backgroundColor).toBe(c.outSoft);
      act(() => tree?.unmount());
    }
  });

  it("lets a row be a radio button that says whether it's chosen", async () => {
    const root = await render(
      createElement(Row, {
        title: "Dusk",
        onPress: jest.fn(),
        accessibilityRole: "radio",
        selected: true,
      }),
    );
    // The pressable that reaches Android's accessibility tree (the outermost element with an
    // accessibility state), not the Row element around it.
    const [radio, ...more] = root.findAll(
      (n) => n.props.accessibilityRole === "radio" && n.props.accessibilityState !== undefined,
      { deep: false },
    );
    expect(more).toHaveLength(0);
    expect(radio!.props.onPress).toEqual(expect.any(Function));
    expect(radio!.props.accessibilityState).toEqual({ checked: true });
  });

  it("names a section of radio rows as one radio group", async () => {
    const rows = ["Gate glass", "Dusk"].map((title) =>
      createElement(Row, { key: title, title, onPress: jest.fn(), accessibilityRole: "radio" }),
    );
    // (Section's props type wants children among the props; they're passed as arguments here.)
    type SectionProps = Parameters<typeof Section>[0];
    const root = await render(
      createElement(Section, { title: "Colour theme", radiogroup: true } as SectionProps, rows),
    );
    const groups = root.findAll((n) => n.props.accessibilityRole === "radiogroup", {
      deep: false,
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]!.props.accessibilityLabel).toBe("Colour theme");
    const inside = groups[0]!.findAll(
      (n) => n.props.accessibilityRole === "radio" && n.props.accessibilityState !== undefined,
      { deep: false },
    );
    expect(inside).toHaveLength(2);
    // A plain section stays a plain group of rows.
    act(() => tree?.unmount());
    const plain = await render(createElement(Section, { title: "Account" } as SectionProps, rows));
    expect(plain.findAll((n) => n.props.accessibilityRole === "radiogroup")).toHaveLength(0);
  });
});

/** WCAG contrast of two #rrggbb colours. */
function ratio(a: string, b: string): number {
  const lum = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("status chips", () => {
  const TONES = ["good", "danger", "accent", "muted"] as const;

  it("keep the out colours for Out alone, with readable words, in all six palettes", () => {
    const clashes: string[] = [];
    const faint: string[] = [];
    for (const [name, c] of Object.entries(palettes)) {
      const [outFill] = chipColours(c, "out");
      expect(chipColours(c, "out")).toEqual([c.outSoft, c.outText]);
      for (const tone of TONES) {
        const [fill, words] = chipColours(c, tone);
        // Teal in Gate glass (orange in LED night) means "out": no other chip is filled with it.
        if (fill === outFill) clashes.push(`${name} ${tone}`);
        if (ratio(words, fill) < 4.5) faint.push(`${name} ${tone}`);
      }
    }
    expect(clashes).toEqual([]);
    expect(faint).toEqual([]);
  });

  it("draws an accent chip (Waiting, a staff role) apart from the Out chip beside it", async () => {
    const c = palettes["gate/light"];
    const root = await render(createElement(StatusChip, { label: "Warden", tone: "accent" }));
    const chip = root.find((n) => n.type === View && flat(n).backgroundColor !== undefined);
    expect(flat(chip).backgroundColor).not.toBe(c.outSoft);
    expect(flat(chip).backgroundColor).toBe(chipColours(c, "accent")[0]);
    expect(textColour(root, "Warden")).toBe(chipColours(c, "accent")[1]);
  });
});

describe("button icons", () => {
  const iconColour = (root: ReactTestInstance, name: string): unknown =>
    root.find((n) => n.props.name === name && typeof n.type === "function").props.color;

  it("take the button's own word colour, so an icon never drifts from its label", async () => {
    for (const theme of THEMES) {
      await act(async () => setPrefs({ theme }));
      const c = palettes[`${theme}/light`];
      const root = await render(
        createElement(View, null, [
          createElement(Button, {
            key: 1,
            label: "Copy code",
            variant: "secondary",
            icon: "copy-outline",
            onPress: jest.fn(),
          }),
          createElement(Button, {
            key: 2,
            label: "Send on WhatsApp",
            icon: "logo-whatsapp",
            iconSize: 20,
            onPress: jest.fn(),
          }),
          createElement(Button, {
            key: 3,
            label: "I need help",
            variant: "danger",
            icon: "alert-circle",
            onPress: jest.fn(),
          }),
        ]),
      );
      expect(iconColour(root, "copy-outline")).toBe(c.link);
      expect(iconColour(root, "logo-whatsapp")).toBe(c.onAccent);
      expect(iconColour(root, "alert-circle")).toBe(c.surface);
      expect(root.find((n) => n.props.name === "logo-whatsapp").props.size).toBe(20);
      expect(root.find((n) => n.props.name === "copy-outline").props.size).toBe(18);
      act(() => tree?.unmount());
    }
  });
});

describe("cards and layers", () => {
  const fill = (root: ReactTestInstance): unknown =>
    flat(root.find((n) => n.type === View && flat(n).borderRadius !== undefined)).backgroundColor;

  it("are opaque surface by default (office, sheets, anything without ambient light)", async () => {
    const root = await render(createElement(Card, null, createElement(Text, null, "Hi")));
    expect(fill(root)).toBe(palettes["gate/light"].surface);
  });

  it("are the L1 glass pane on a page with ambient light", async () => {
    const root = await render(
      createElement(
        OnAmbient.Provider,
        { value: true },
        createElement(Card, null, createElement(Text, null, "Hi")),
      ),
    );
    expect(fill(root)).toBe(palettes["gate/light"].glassPane);
  });

  it("are padded 16 dp inside, on the 8 dp grid (spec 2.1, 2.3 rule 4)", async () => {
    const root = await render(createElement(Card, null, createElement(Text, null, "Hi")));
    const card = flat(root.find((n) => n.type === View && flat(n).borderRadius !== undefined));
    expect(card.padding).toBe(16);
    expect(card.gap).toBe(16);
  });
});

describe("the page shell", () => {
  // Sign-in's band takes part of this back to sit 16 dp over its form (sign-in.test.ts), so
  // the two tests together pin that distance.
  it("spaces its parts layout.section (32 dp) apart", async () => {
    const metrics = {
      frame: { x: 0, y: 0, width: 412, height: 915 },
      insets: { top: 32, right: 0, bottom: 24, left: 0 },
    };
    const root = await render(
      createElement(
        SafeAreaProvider,
        { initialMetrics: metrics },
        createElement(Screen, null, createElement(Text, null, "Hi")),
      ),
    );
    const scroll = root.find((n) => n.type === ScrollView);
    const content = StyleSheet.flatten(scroll.props.contentContainerStyle as ViewStyle);
    expect(layout.section).toBe(32);
    expect(content.gap).toBe(layout.section);
  });
});

describe("control heights", () => {
  it("are 48 dp: buttons, fields and the segmented switch", async () => {
    let root = await render(createElement(Button, { label: "Sign in", onPress: jest.fn() }));
    const button = root.find(
      (n) => n.props.accessibilityLabel === "Sign in" && n.props.style !== undefined,
    );
    expect(flat(button).minHeight).toBe(48);
    act(() => tree?.unmount());

    root = await render(createElement(Field, { label: "Email" }));
    expect(root.findAll((n) => n.type === View && flat(n).minHeight === 48)).toHaveLength(1);
    act(() => tree?.unmount());

    root = await render(
      createElement(Segmented, {
        label: "Live location",
        value: "share",
        onChange: jest.fn(),
        options: [
          { value: "share", label: "Share mine" },
          { value: "follow", label: "Follow someone" },
        ],
      }),
    );
    const segments = root.findAll(
      (n) => n.props.accessibilityRole === "tab" && typeof n.props.onPress === "function",
      { deep: false },
    );
    expect(segments).toHaveLength(2);
    for (const s of segments) expect(flat(s).minHeight).toBe(48);
  });

  it("give a row Material's 56 dp list height, and the show-password button 48 dp", async () => {
    let root = await render(createElement(Row, { title: "Appearance", onPress: jest.fn() }));
    expect(root.findAll((n) => n.type === View && flat(n).minHeight === 56)).toHaveLength(1);
    act(() => tree?.unmount());

    root = await render(createElement(PasswordField, { label: "Password" }));
    const eye = root.findAll(
      (n) => n.props.accessibilityLabel === "Show password" && n.props.style !== undefined,
      { deep: false },
    );
    expect(eye).toHaveLength(1);
    expect(flat(eye[0]!).width).toBe(48);
  });
});

describe("kit words on the type scale (spec 2.2)", () => {
  const style = (root: ReactTestInstance, words: string): TextStyle =>
    (StyleSheet.flatten(
      root.find((n) => n.type === Text && n.props.children === words).props.style as TextStyle,
    ) ?? {}) as TextStyle;
  const step = (s: TextStyle): [unknown, unknown] => [s.fontSize, s.lineHeight];

  it("set button labels at body, choices at label and chips at the caption step", async () => {
    let root = await render(createElement(Button, { label: "Sign in", onPress: jest.fn() }));
    expect(step(style(root, "Sign in"))).toEqual([type.body.fontSize, type.body.lineHeight]);
    act(() => tree?.unmount());

    root = await render(
      createElement(Chips, {
        label: "Back by",
        value: "a",
        onChange: jest.fn(),
        options: [{ value: "a", label: "9 pm" }],
      }),
    );
    expect(step(style(root, "9 pm"))).toEqual([type.label.fontSize, type.label.lineHeight]);
    act(() => tree?.unmount());

    root = await render(
      createElement(Segmented, {
        label: "Live location",
        value: "share",
        onChange: jest.fn(),
        options: [{ value: "share", label: "Share mine" }],
      }),
    );
    expect(step(style(root, "Share mine"))).toEqual([type.label.fontSize, type.label.lineHeight]);
    act(() => tree?.unmount());

    root = await render(createElement(StatusChip, { label: "Late", tone: "danger" }));
    expect(step(style(root, "Late"))).toEqual([type.caption.fontSize, type.caption.lineHeight]);
  });
});

describe("button labels at large font sizes", () => {
  it("wrap a long label instead of cutting it off", async () => {
    const label = "Back to Follow someone";
    const root = await render(createElement(Button, { label, onPress: jest.fn() }));
    const words = root.find((n) => n.type === Text && n.props.children === label);
    // An ellipsis loses the words; a second line keeps them (font scale 2.0 on a 360 dp phone).
    expect(words.props.numberOfLines).toBeUndefined();
    expect(StyleSheet.flatten(words.props.style as TextStyle).textAlign).toBe("center");
    expect(StyleSheet.flatten(words.props.style as TextStyle).flexShrink).toBe(1);
  });
});

/** The pressable that reaches Android's accessibility tree (inside the Row element). */
const pressable = (root: ReactTestInstance, role: string): ReactTestInstance[] =>
  root.findAll(
    (n) =>
      n.type !== Row && n.props.accessibilityRole === role && typeof n.props.onPress === "function",
    { deep: false },
  );

describe("rows for screen readers", () => {
  it("read the detail line with the title", async () => {
    const root = await render(
      createElement(Row, {
        title: "Notifications",
        detail: "Blocked in Android settings",
        onPress: jest.fn(),
      }),
    );
    const [row] = pressable(root, "button");
    expect(row!.props.accessibilityLabel).toBe("Notifications, Blocked in Android settings");
  });

  it("keep a caller's own label, and a title alone when there's no detail", async () => {
    const root = await render(
      createElement(View, null, [
        createElement(Row, { key: 1, title: "Help", onPress: jest.fn() }),
        createElement(Row, {
          key: 2,
          title: "Email support",
          detail: "help@lumiback.app",
          accessibilityLabel: "Email Lumiback support",
          onPress: jest.fn(),
        }),
      ]),
    );
    expect(pressable(root, "button").map((n) => n.props.accessibilityLabel)).toEqual([
      "Help",
      "Email Lumiback support",
    ]);
  });

  it("make a row with a switch one switch element that says on or off", async () => {
    const root = await render(
      createElement(Row, {
        title: "Hostel board",
        detail: "New posts from your hostel office.",
        accessibilityRole: "switch",
        selected: false,
        onPress: jest.fn(),
      }),
    );
    const [row, ...more] = pressable(root, "switch");
    expect(more).toHaveLength(0);
    expect(row!.props.accessibilityState).toEqual({ checked: false });
    expect(row!.props.accessibilityLabel).toBe("Hostel board, New posts from your hostel office.");
  });
});

describe("field errors", () => {
  it("draw the box in the danger colour and say what's wrong under it, in place of the hint", async () => {
    const c = palettes["gate/light"];
    const root = await render(
      createElement(Field, {
        label: "Full name",
        hint: "As on your ID card.",
        error: "Enter your full name.",
      }),
    );
    const box = root.find((n) => n.type === View && flat(n).minHeight === 48);
    expect(flat(box).borderColor).toBe(c.danger);
    const message = root.find(
      (n) => n.type === Text && n.props.children === "Enter your full name.",
    );
    expect(StyleSheet.flatten(message.props.style as TextStyle).color).toBe(c.danger);
    // Announced when it appears, and read again with the field when it's focused.
    expect(message.props.accessibilityLiveRegion).toBe("polite");
    const input = root.findAllByType(TextInput)[0]!;
    expect(input.props.accessibilityHint).toBe("Enter your full name.");
    expect(
      root.findAll((n) => n.type === Text && n.props.children === "As on your ID card."),
    ).toEqual([]);
  });

  it("leave the announcing to the field when the form moves focus to it", async () => {
    // The focused field reads its label and the error (its hint); a live region on top would
    // make TalkBack say the same problem twice.
    const root = await render(
      createElement(Field, { label: "Full name", error: "Enter your full name.", announce: false }),
    );
    const message = root.find(
      (n) => n.type === Text && n.props.children === "Enter your full name.",
    );
    expect(message.props.accessibilityLiveRegion).toBeUndefined();
    expect(root.findAllByType(TextInput)[0]!.props.accessibilityHint).toBe("Enter your full name.");
  });

  it("go back to the hint and the field colour once fixed", async () => {
    const c = palettes["gate/light"];
    const root = await render(
      createElement(Field, { label: "Full name", hint: "As on your ID card." }),
    );
    const box = root.find((n) => n.type === View && flat(n).minHeight === 48);
    expect(flat(box).borderColor).toBe(c.field);
    expect(root.findAllByType(TextInput)[0]!.props.accessibilityHint).toBe("As on your ID card.");
  });
});

describe("loading placeholders", () => {
  it("say Loading once, politely, and draw rows shaped like the coming list", async () => {
    const root = await render(createElement(LoadingRows, { count: 2 }));
    const [box, ...more] = root.findAll((n) => n.props.accessibilityLabel === "Loading", {
      deep: false,
    });
    expect(more).toHaveLength(0);
    expect(box!.props.accessible).toBe(true);
    expect(box!.props.accessibilityLiveRegion).toBe("polite");
    expect(root.findAll((n) => n.props.testID === "bone-row", { deep: false })).toHaveLength(2);
  });

  it("draw a card with a map-sized block for a live share", async () => {
    const root = await render(createElement(LoadingCard, { map: true }));
    expect(
      root.findAll((n) => n.props.accessibilityLabel === "Loading", { deep: false }),
    ).toHaveLength(1);
    expect(root.findAll((n) => n.props.testID === "bone-map", { deep: false })).toHaveLength(1);
  });
});
