/**
 * What the Settings form sends for the home-leave switch: only a change made on this page.
 * `was` is the value the page was loaded with ("1" on, "0" off, "" from a page that predates
 * it). An unchanged box sends nothing (the API keeps the value), so a page left open while
 * another admin flipped the switch can't flip it back by saving other settings.
 */
export function leaveSwitch(box: {
  shown: boolean;
  on: boolean;
  was: string;
}): boolean | undefined {
  if (!box.shown) return undefined;
  if (box.was === "1" || box.was === "0") {
    return box.on === (box.was === "1") ? undefined : box.on;
  }
  return box.on;
}
