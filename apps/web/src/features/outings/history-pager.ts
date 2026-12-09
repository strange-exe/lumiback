/**
 * The paging links under History. The API pages by a cursor that only goes back in time, so an
 * older page leads back to the latest (/history) rather than one page newer.
 */
export function historyPager(
  before: string | undefined,
  nextBefore: string | null,
): { href: string; label: string }[] {
  const links: { href: string; label: string }[] = [];
  if (before) links.push({ href: "/history", label: "Latest outings" });
  if (nextBefore) {
    links.push({
      href: `/history?before=${encodeURIComponent(nextBefore)}`,
      label: "Older outings",
    });
  }
  return links;
}
