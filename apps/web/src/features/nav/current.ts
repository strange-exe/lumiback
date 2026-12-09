/**
 * Whether a nav link points at the page being shown: its own page, or a page under it
 * (/account/password keeps Account current). Pure, so it runs under `node --test`.
 */
export function isCurrentPage(path: string | null, href: string): boolean {
  if (!path) return false;
  return path === href || path.startsWith(`${href}/`);
}
