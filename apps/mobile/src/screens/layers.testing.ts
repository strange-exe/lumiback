/**
 * Test helpers for the layer rules (redesign spec 2.4). Only tests import this file, so it is
 * never in the app bundle.
 */
import {
  StyleSheet,
  Switch,
  Text,
  TextInput,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import type { ReactTestInstance } from "react-test-renderer";

import type { Colors } from "@/ui/theme";

/** A node's style, flattened. */
export const flat = (node: ReactTestInstance): ViewStyle & TextStyle & ImageStyle =>
  (StyleSheet.flatten(node.props.style as ViewStyle) ?? {}) as ViewStyle & TextStyle & ImageStyle;

/** The words a Text node holds directly. */
export const words = (node: ReactTestInstance): string =>
  [node.props.children]
    .flat(Infinity)
    .filter((x) => typeof x === "string")
    .join("");

/**
 * Everything that must not sit on L0 (spec 2.4): inputs, switches, and words in the good, warn
 * or danger colour. Each needs an ancestor that is an L1 pane or opaque (and not the page).
 * Returns what fails, by its words.
 */
export function offL1(root: ReactTestInstance, c: Colors): string[] {
  const status = new Set([c.good, c.warn, c.danger]);
  const needs = root.findAll(
    (n) =>
      n.type === TextInput ||
      n.type === Switch ||
      (n.type === Text && status.has(String(flat(n).color))),
  );
  const backed = (n: ReactTestInstance): boolean => {
    for (let p = n.parent; p; p = p.parent) {
      const bg = flat(p).backgroundColor;
      if (typeof bg !== "string" || bg === c.page || bg === "transparent") continue;
      if (bg === c.glassPane || /^#[0-9a-f]{6}$/i.test(bg)) return true;
    }
    return false;
  };
  return needs.filter((n) => !backed(n)).map((n) => words(n) || String(n.type));
}
