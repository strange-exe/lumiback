import { useCallback, useState, type ReactNode } from "react";
import { View } from "react-native";

import { ApiError } from "@/lib/api";
import { useData } from "@/lib/use-data";
import { firstPageKey } from "@/screens/office/history-page";
import { Button, FormError, LoadFailed, Section, T } from "@/ui/kit";
import { space } from "@/ui/theme";

/** A list that loads its newest page, then appends older pages on request. Key it by what it
 * lists: the first `load` it gets serves for its whole life. `grouped` false: the items are
 * cards of their own, so they stack with a gap instead of sharing one grouped surface. */
export function HistoryList<Item extends { id: string | number }, Cursor extends string | number>({
  noun,
  empty,
  load,
  render,
  grouped = true,
}: {
  noun: string;
  empty: string;
  load: (before: Cursor | null) => Promise<{ items: Item[]; next_before: Cursor | null }>;
  render: (item: Item) => ReactNode;
  grouped?: boolean;
}): ReactNode {
  // `load` is rebuilt each render; the list is keyed by what it lists, so the first one serves.
  const [loader] = useState(() => load);
  const first = useData(useCallback(() => loader(null), [loader]));
  const data = first.data;
  // Older pages are appended here. Coming back to the screen refetches the first page; they stay
  // while it holds the same rows, and a refresh that changed it starts over from the newest.
  const [older, setOlder] = useState<{
    items: Item[];
    next: Cursor | null;
    from: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const extra = older && data && older.from === firstPageKey(data) ? older : null;
  const next = extra ? extra.next : (data?.next_before ?? null);
  const items = [...(data?.items ?? []), ...(extra?.items ?? [])];

  const loadMore = async (): Promise<void> => {
    if (next === null || !data) return;
    setBusy(true);
    setMoreError(null);
    try {
      const page = await loader(next);
      setOlder({
        items: [...(extra?.items ?? []), ...page.items],
        next: page.next_before,
        from: firstPageKey(data),
      });
    } catch (e) {
      setMoreError(e instanceof ApiError ? e.detail : `Couldn't load older ${noun}. Try again.`);
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return first.loading ? (
      <T tone="muted">Loading…</T>
    ) : (
      <LoadFailed
        title={`Couldn't load the ${noun}`}
        message={first.error}
        after="Pull down or try again."
        busy={first.refreshing}
        onRetry={first.reload}
      />
    );
  }
  return (
    <View style={{ gap: space(3) }}>
      {items.length === 0 ? (
        <T tone="muted" style={{ textAlign: "center", paddingVertical: space(6) }}>
          {empty}
        </T>
      ) : grouped ? (
        <Section>{items.map(render)}</Section>
      ) : (
        <View style={{ gap: space(4) }}>{items.map(render)}</View>
      )}
      <FormError message={moreError} />
      {next !== null ? (
        <Button
          label={`Show older ${noun}`}
          variant="secondary"
          busy={busy}
          busyLabel="Loading…"
          onPress={() => void loadMore()}
        />
      ) : null}
    </View>
  );
}
