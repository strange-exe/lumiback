/**
 * A route param as one string. expo-router turns a key repeated in a link
 * (lumiback://verify?email=a&email=b) into an array, whatever the screen's type says.
 */
export function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}
