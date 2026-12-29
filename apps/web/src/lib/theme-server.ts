import "server-only";

import { cookies } from "next/headers";

import { parseSolid, parseTheme, SOLID_COOKIE, THEME_COOKIE, type ThemeName } from "@/lib/theme";

/** This browser's colour theme (Gate glass unless it chose another), read from its cookie. */
export async function currentTheme(): Promise<ThemeName> {
  return parseTheme((await cookies()).get(THEME_COOKIE)?.value);
}

/** Whether this browser turned Solid surfaces on (off unless it did). */
export async function currentSolid(): Promise<boolean> {
  return parseSolid((await cookies()).get(SOLID_COOKIE)?.value);
}
