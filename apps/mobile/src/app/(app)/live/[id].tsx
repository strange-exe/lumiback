import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { ago } from "@/lib/ago";
import { api } from "@/lib/api";
import { followFailure, isUuid, NOT_A_SHARE } from "@/lib/follow";
import { timeLeft } from "@/lib/led";
import { dueLine } from "@/lib/running-late";
import { formatTime } from "@/lib/time";
import type { Watching } from "@/lib/types";
import { useNow } from "@/lib/use-now";
import { mockState, type Positions } from "@/location/mock";
import { DotBackground } from "@/ui/backdrop";
import { haptic } from "@/ui/haptics";
import { Button, Card, Heading, LoadingCard, T } from "@/ui/kit";
import { LedBoard } from "@/ui/led";
import { LiveMap } from "@/ui/LiveMap";
import { MockNotice } from "@/ui/MockNotice";
import { layout, space, type, useColors, useDockClearance } from "@/ui/theme";

const POLL_MS = 5_000;
/** The share's details (its end, the due-back time) are re-read about once a minute. */
const DESCRIBE_MS = 60_000;

type View_ =
  | { kind: "loading" }
  | { kind: "pending" }
  | { kind: "live"; share: Watching; positions: Positions }
  | { kind: "ended"; reason: string }
  | { kind: "failed"; reason: string }
  | { kind: "offline"; previous: View_ };

export default function Watch(): ReactNode {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const now = useNow();
  const clearance = useDockClearance(); // the dock floats over this pushed screen too
  const [view, setView] = useState<View_>({ kind: "loading" });
  const share = useRef<Watching | null>(null);
  // When `share` was last described: re-read now and then, so a moved due-back time shows.
  const describedAt = useRef(0);
  const wasPending = useRef(false);

  const poll = useCallback(async (): Promise<boolean> => {
    if (!isUuid(id)) {
      // A mistyped or crafted link: never put it in a backend path, and nothing to retry.
      setView({ kind: "failed", reason: NOT_A_SHARE });
      return false;
    }
    try {
      if (!share.current || Date.now() - describedAt.current >= DESCRIBE_MS) {
        const described = await api<Partial<Watching>>(`/sessions/${id}`);
        if (!described.sharer) {
          // Our own share (e.g. a link to it): the owner's view has no `sharer`. Show it where
          // owners manage it instead of a follower's page.
          router.replace("/live");
          return false;
        }
        share.current = described as Watching;
        describedAt.current = Date.now();
      }
      const positions = await api<Positions>(`/sessions/${id}/location`);
      if (wasPending.current) haptic.success(); // just approved
      wasPending.current = false;
      setView({ kind: "live", share: share.current, positions });
      return true;
    } catch (e) {
      const failure = followFailure(e);
      if (failure.kind === "pending") {
        wasPending.current = true;
        setView({ kind: "pending" });
        return true;
      }
      if (failure.kind === "ended" || failure.kind === "failed") {
        setView(failure);
        return false; // nothing more to fetch: retrying would get the same answer
      }
      // Only "can't reach" (offline, a 5xx, rate limited) is retried.
      setView((prev) => ({
        kind: "offline",
        previous: prev.kind === "offline" ? prev.previous : prev,
      }));
      return true;
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = async (): Promise<void> => {
        const more = await poll();
        if (more && !stopped) timer = setTimeout(() => void tick(), POLL_MS);
      };
      void tick();
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    }, [poll]),
  );

  const shown = view.kind === "offline" ? view.previous : view;
  const name = shown.kind === "live" ? shown.share.sharer.name : "Live location";
  const first = name.split(" ")[0] ?? name;

  return (
    <SafeAreaView edges={[]} style={{ flex: 1, backgroundColor: c.page }}>
      {/* No ambient light here: the map is the page (spec 2.4), so its cards stay opaque. */}
      <DotBackground scan={shown.kind === "live"} />
      <Stack.Screen
        options={{ title: shown.kind === "live" ? `Following ${first}` : "Live location" }}
      />
      <ScrollView
        contentContainerStyle={{
          padding: layout.gutter,
          paddingBottom: clearance,
          gap: layout.section,
        }}
      >
        {shown.kind === "loading" ? (
          <LoadingCard map />
        ) : shown.kind === "pending" ? (
          <>
            <Heading
              eyebrow="Requested"
              title="Waiting for approval"
              lede="They'll get a request on their phone. This page updates by itself once they say yes."
            />
            <LiveMap point={null} label="Map, waiting for approval" height={220} />
          </>
        ) : shown.kind === "ended" || shown.kind === "failed" ? (
          <>
            <Heading
              eyebrow={shown.kind === "ended" ? "Ended" : "Couldn't open"}
              tone="muted"
              title={shown.kind === "ended" ? "Not sharing any more" : "Can't show this share"}
              lede={shown.reason}
            />
            <Button
              label="Back to Follow someone"
              variant="secondary"
              // Always land on Live's Follow view: back to it when it's below in the stack,
              // otherwise (opened from a link or notification) this screen is replaced by it.
              onPress={() => router.dismissTo({ pathname: "/live", params: { view: "follow" } })}
            />
          </>
        ) : shown.kind === "live" ? (
          <Live first={first} share={shown.share} positions={shown.positions} now={now} />
        ) : null}

        {view.kind === "offline" ? (
          <T tone="small" style={{ color: c.danger }}>
            Can&apos;t reach Lumiback. Showing the last known position; retrying…
          </T>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function Live({
  first,
  share,
  positions,
  now,
}: {
  first: string;
  share: Watching;
  positions: Positions;
  now: number;
}): ReactNode {
  const c = useColors();
  const { location } = positions;
  const mock = mockState(positions);
  const fake = mock.kind === "now" ? mock.fake : null;
  const updated = location ? ago(new Date(location.recorded_at).getTime(), now) : null;
  const stale = !location || location.stale;

  const minutesLeft = Math.round((new Date(share.ends_at).getTime() - now) / 60_000);
  // Out on an outing: when they're due back (and the earlier time, if they're running late).
  const due = dueLine(share.due_back_at, share.original_due_at);

  return (
    <>
      <LedBoard
        glow
        label={fake ? "Location faked" : stale ? "Paused" : "Live"}
        labelTone={fake ? "late" : stale ? "muted" : "in"}
        aside={`Sharing until ${formatTime(share.ends_at)}`}
        reading={timeLeft(minutesLeft)}
      >
        <Text style={[type.title, { color: c.onBoard }]} accessibilityRole="header">
          {`${first}'s way back`}
        </Text>
        {due ? <Text style={[type.label, { color: c.boardMuted }]}>{due}</Text> : null}
      </LedBoard>
      <LiveMap
        point={location}
        fake={fake}
        paused={stale || fake !== null}
        height={340}
        label={[
          location
            ? `${first}'s last real location, updated ${updated}, accurate to about ${Math.round(location.accuracy_m)} metres`
            : `Map, no real location from ${first} yet`,
          fake ? "A faked location is shown in red" : null,
        ]
          .filter(Boolean)
          .join(". ")}
      />
      <MockNotice state={mock} first={first} now={now} />
      <Card>
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space(4) }}>
          <View style={{ flex: 1 }}>
            <T tone="small">{fake ? "Last real update" : "Last update"}</T>
            <T tone="heading">{updated ?? "Not yet"}</T>
          </View>
          <View style={{ flex: 1, alignItems: "flex-end" }}>
            <T tone="small">Accuracy</T>
            <T tone="heading">{location ? `±${Math.round(location.accuracy_m)} m` : "–"}</T>
          </View>
        </View>
        {stale && !fake ? (
          <T tone="small" style={{ color: c.muted }}>
            {location
              ? `${first}'s phone hasn't sent a new position for a while. It may be in a pocket with no signal.`
              : `Waiting for ${first}'s phone to send the first position.`}
          </T>
        ) : null}
      </Card>
    </>
  );
}
