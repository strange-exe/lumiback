/** What a HistoryList's first page holds, by content rather than by object: its newest row, how
 * many rows and the cursor to the next page. Coming back to the screen refetches the first page as
 * a new object; while this stays the same, the older pages already shown still follow on from it. */
export function firstPageKey(page: {
  items: { id: string | number }[];
  next_before: string | number | null;
}): string {
  return JSON.stringify([page.items[0]?.id ?? null, page.items.length, page.next_before]);
}
