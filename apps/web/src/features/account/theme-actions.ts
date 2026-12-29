"use server";

import { cookies } from "next/headers";

import { SOLID_COOKIE, SOLID_ON, THEME_COOKIE, THEME_NAMES, themeCookieOptions } from "@/lib/theme";
import type { FormState } from "@/lib/types";

/**
 * Saves this browser's colour theme. Per device (a cookie, like light or dark), so it needs no
 * account and never reaches the API. Setting the cookie re-renders the page and the root layout,
 * so <html data-theme> changes in the same round trip.
 */
export async function saveTheme(_: FormState, form: FormData): Promise<FormState> {
  const value = form.get("theme");
  if (typeof value !== "string" || !(THEME_NAMES as readonly string[]).includes(value)) {
    return { error: "Choose one of the three themes." };
  }
  (await cookies()).set(THEME_COOKIE, value, themeCookieOptions(process.env.NODE_ENV));
  return { error: null, notice: "Saved. This browser uses it from now on." };
}

/**
 * Turns Solid surfaces on or off for this browser (a cookie, like the theme). The switch posts
 * `solid=on` when ticked and nothing when not, so off is the absence of the field.
 */
export async function saveSolid(_: FormState, form: FormData): Promise<FormState> {
  const jar = await cookies();
  if (form.get("solid") === SOLID_ON) {
    jar.set(SOLID_COOKIE, SOLID_ON, themeCookieOptions(process.env.NODE_ENV));
    return { error: null, notice: "Saved. Surfaces are solid on this browser." };
  }
  jar.delete(SOLID_COOKIE);
  return { error: null, notice: "Saved. Surfaces are see-through again on this browser." };
}
