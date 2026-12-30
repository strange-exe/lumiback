import type { HTMLAttributes, ReactNode } from "react";

type CardProps = HTMLAttributes<HTMLElement> & {
  /** The element: a section when the card has its own heading. */
  as?: "div" | "section";
  /** Padding: `p-4 sm:p-6` by default; "none" for a card whose rows pad themselves. */
  pad?: "default" | "none";
};

/**
 * The L1 card (redesign.md 2.5 and section 3): the `glass-pane` recipe for cards on ambient
 * light, on the student and auth pages. Form controls and good, warn or danger text on an
 * ambient page sit on one of these (the L0 rule, 2.4), never on the page itself. The office
 * keeps its opaque `bg-surface` cards.
 */
export function Card({
  as: Tag = "div",
  pad = "default",
  className = "",
  children,
  ...rest
}: CardProps): ReactNode {
  const padding = pad === "none" ? "" : "p-4 sm:p-6";
  return (
    <Tag {...rest} className={`glass-pane rounded-sheet ${padding} ${className}`}>
      {children}
    </Tag>
  );
}
