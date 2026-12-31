import Ionicons from "@expo/vector-icons/Ionicons";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useState, type ReactNode } from "react";
import { Animated, Easing, RefreshControl, Text, View } from "react-native";

import { setSafeReturnTicked } from "@/gate/intent";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { canAsk } from "@/lib/corrections";
import { activeCount } from "@/lib/board";
import { canPostToBoard, everyHostel, isStaff, ROLE_LABEL } from "@/lib/office";
import { office } from "@/lib/office-api";
import {
  asksAgain,
  canAskAt,
  formNeededAt,
  freeEveningAhead,
  plannedReturn,
  requestStep,
  rulesLine,
} from "@/lib/rules";
import {
  clockParts,
  formatDay,
  formatMinutes,
  formatStamp,
  formatTime,
  progress,
} from "@/lib/time";
import { leaveReading, showLeaveCard } from "@/lib/home-leave";
import type {
  BoardPost,
  Campus,
  LeaveList,
  Outing,
  OutingPage,
  OutingRequest,
  OutingSummary,
  Profile,
  Role,
  TodayRules,
} from "@/lib/types";
import { dueLine } from "@/lib/running-late";
import { safeReturnNotice, safeReturnOffer, type SafeReturnOffer } from "@/lib/safe-return";
import { sessionGeneration } from "@/lib/session";
import { student } from "@/lib/student-api";
import {
  offlineView,
  shouldCache,
  todaySnapshot,
  unreachable,
  type OfflineView,
} from "@/lib/today-cache";
import { loadTodayCache, saveTodayCache } from "@/lib/today-cache-store";
import { useData } from "@/lib/use-data";
import { useNow } from "@/lib/use-now";
import { useRefreshOnReturn } from "@/lib/use-refresh-on-return";
import { sentence } from "@/lib/words";
import { syncLeaveChannels } from "@/notify/channels";
import {
  allowNotifications,
  dismissStaleBoardNotifications,
  syncReturnReminders,
} from "@/notify/notify";
import { BoardCard, CARD_POSTS, useMarkSeen, useOnScreen } from "@/screens/board";
import { CorrectionSheet } from "@/screens/correction-sheet";
import { LeaveCard } from "@/screens/leave-card";
import { NotificationProblemCard } from "@/screens/notification-problem";
import { OfflineTrip } from "@/screens/offline-trip";
import { RunningLate } from "@/screens/running-late";
import { NoticeSheet } from "@/screens/office/NoticeSheet";
import { OfficeHome, officeScope } from "@/screens/office/OfficeHome";
import { OutOffice } from "@/screens/out-office";
import { RequestSheet } from "@/screens/outing-request";
import { PhaseStrip } from "@/screens/phase-strip";
import {
  SafeReturnHint,
  SafeReturnStatus,
  SafeReturnTick,
  sendForOuting,
} from "@/screens/safe-return";
import { stopOutingShare } from "@/location/task";
import { useLateCheckAnswered } from "@/notify/late-check";
import { IN, timeLate, timeLeft } from "@/lib/led";
import { tourTarget } from "@/tour/store";
import { haptic } from "@/ui/haptics";
import { BOARD_SPACE, LedBoard } from "@/ui/led";
import {
  Button,
  Card,
  Clock,
  ErrorPane,
  Field,
  FormError,
  LoadFailed,
  Press,
  Screen,
  StatusChip,
  T,
} from "@/ui/kit";
import { FadeIn, useLoop } from "@/ui/motion";
import { OutingRow } from "@/ui/OutingRow";
import { Sheet } from "@/ui/sheet";
import { fonts, radius, space, type, useColors } from "@/ui/theme";

function message(e: unknown): string {
  return e instanceof ApiError ? e.detail : "Something went wrong. Try again.";
}

/** Today's rules: loaded, not set up by the hostel office (campus has none), or not loaded. */
type RulesStatus = "ok" | "none" | "failed";

interface TodayData {
  outing: Outing | null;
  // The rest is nice to have: Today never fails because of it.
  summary: OutingSummary | null;
  rules: TodayRules | null;
  rulesStatus: RulesStatus;
  request: OutingRequest | null;
  recent: Outing[] | null;
  /** For the safe-return tick (null: not loaded, so neither the tick nor the hint). */
  profile: Profile | null;
  /** The hostel board's posts (null: not loaded, so no card). */
  board: BoardPost[] | null;
  /** New home leave bookings are taken (GET /campus leave_booking). */
  leaveBooking: boolean;
  /** The student's home leave (null: no leave area for them, or not loaded, so no card). */
  leave: LeaveList | null;
  /** Lumiback can't be reached: the last trip it showed, read-only (null when online). */
  offline: OfflineView | null;
}

const OFFLINE_RETRY_MS = 30_000;

/** Students get their outing; wardens, head wardens, admins and developers get the hostel
 * office, hostel board included (no tap-out, outing rules or sharing: those are for students). */
export default function Today(): ReactNode {
  const { user } = useAuth();
  return isStaff(user?.role) ? <StaffToday /> : <StudentToday />;
}

const OFFICE_POLL_MS = 30_000;

function StaffToday(): ReactNode {
  const c = useColors();
  const { user } = useAuth();
  const load = useCallback(() => office.overview(), []);
  const { data, error, loading, refreshing, reload, refetch } = useData(load);
  // The board row's "N active posts": loaded on its own, so a failure never hides the office.
  const poster = canPostToBoard(user?.role);
  const loadBoard = useCallback(
    () => (poster ? office.board().then((b) => activeCount(b.posts)) : Promise.resolve(undefined)),
    [poster],
  );
  const board = useData(loadBoard);
  // Back in the app, or a notification tapped: the interval below doesn't fire at that moment.
  useRefreshOnReturn(() => {
    void refetch();
    void board.refetch();
  });
  const [noticing, setNoticing] = useState(false);
  // Keep the counts current while Today is on screen, like the website's register.
  useFocusEffect(
    useCallback(() => {
      const timer = setInterval(() => void refetch(), OFFICE_POLL_MS);
      return () => clearInterval(timer);
    }, [refetch]),
  );
  return (
    <Screen
      edges={["top"]}
      scan
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            void reload();
            void board.refetch();
          }}
          colors={[c.accent]}
          tintColor={c.accent}
        />
      }
    >
      <Greeting name={user?.name ?? ""} role={user?.role} />
      <T tone="muted">{officeScope(user?.role)}</T>
      <OfficeHome
        role={user?.role}
        overview={data}
        error={error}
        loading={loading}
        refreshing={refreshing}
        onRetry={reload}
        onSendNotice={() => setNoticing(true)}
        boardActive={board.data}
      />
      {noticing ? (
        <NoticeSheet everyHostel={everyHostel(user?.role)} onClose={() => setNoticing(false)} />
      ) : null}
    </Screen>
  );
}

/** Date, "Hi, name", and the avatar that opens Profile. */
function Greeting({ name, role }: { name: string; role?: Role }): ReactNode {
  const c = useColors();
  const first = name.split(" ")[0] ?? "";
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space(4) }}>
      <View style={{ flex: 1, gap: space(1) }}>
        <Text style={[type.eyebrow, { color: c.muted }]}>
          {formatDay(new Date())}
          {role && role !== "student" ? ` · ${ROLE_LABEL[role]}` : ""}
        </Text>
        <T tone="title" accessibilityRole="header">
          {first ? `Hi, ${first}` : "Hi"}
        </T>
      </View>
      <Press
        onPress={() => router.navigate("/profile")}
        accessibilityLabel="Profile"
        // A 48 dp circle: the touch area itself.
        style={{
          width: 48,
          height: 48,
          borderRadius: 24,
          backgroundColor: c.accentSoft,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text style={[type.body, { fontFamily: fonts.semibold, color: c.accentText }]}>
          {initials || "?"}
        </Text>
      </Press>
    </View>
  );
}

function StudentToday(): ReactNode {
  const c = useColors();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const cache = shouldCache(user);
  const load = useCallback(async (): Promise<TodayData> => {
    // Whose Today this is: a sign-out or another sign-in mid-load never keeps it for offline.
    const session = sessionGeneration();
    // When the board was asked for: pushes shown after this aren't judged on its answer.
    const boardAsked = Date.now();
    const campusCall = api<Campus>("/campus").catch(() => undefined);
    const rest = Promise.all([
      api<OutingSummary>("/outings/summary").catch(() => null),
      campusCall,
      api<OutingPage>("/outings?limit=4").catch(() => null),
      api<OutingRequest | null>("/outings/request").catch(() => null),
      api<Profile>("/profile").catch(() => null),
      student.board().then(
        (b) => b.posts,
        () => null,
      ),
      // Home leave: only asked for when the server says the leave area shows (switched on, or
      // this student still has an open leave).
      campusCall.then((c) => (c?.leave_enabled ? student.leave().catch(() => null) : null)),
    ]);
    let outing: Outing | null;
    try {
      outing = await api<Outing | null>("/outings/current");
    } catch (e) {
      // Can't reach Lumiback: show the last trip it showed, read-only, if there is one for
      // this account. Anything else (or nothing kept) is the usual error.
      if (e instanceof ApiError && unreachable(e.status)) {
        const offline = offlineView(await loadTodayCache(), userId ?? "", Date.now());
        // (`rest` is left to settle: each of its calls already ignores its own failure.)
        if (offline) {
          return {
            outing: null,
            summary: null,
            rules: null,
            rulesStatus: "failed",
            request: null,
            recent: null,
            profile: null,
            board: null,
            // Read-only offline: no leave actions either.
            leaveBooking: false,
            leave: null,
            offline,
          };
        }
      }
      throw e;
    }
    const [summary, campus, page, request, profile, board, leave] = await rest;
    // Board notifications for posts that ended or were taken down leave the shade.
    if (board) void dismissStaleBoardNotifications(board, boardAsked);
    // Every load (focus, refresh, after an action) re-aligns the reminders, even for an
    // outing changed on the web or one that just ended.
    void syncReturnReminders(outing?.expected_return_at ?? null, Boolean(outing?.home_leave));
    // Android's channel descriptions name home leave only where the student has it (switched
    // on, or an open leave of theirs).
    if (campus) void syncLeaveChannels(campus.leave_enabled === true);
    if (cache && userId) void saveTodayCache(todaySnapshot(userId, outing, Date.now()), session);
    // The trip in progress is already the status card; Recent lists finished ones.
    const recent = page ? page.items.filter((o) => o.status === "returned").slice(0, 3) : null;
    const rules = campus?.today ?? null;
    const rulesStatus: RulesStatus = campus === undefined ? "failed" : rules ? "ok" : "none";
    return {
      outing,
      summary,
      rules,
      rulesStatus,
      request,
      recent,
      profile,
      board,
      // An older server sends no leave_booking: read it as leave_enabled.
      leaveBooking: campus?.leave_booking ?? campus?.leave_enabled === true,
      leave,
      offline: null,
    };
  }, [userId, cache]);
  const { data, error, loading, refreshing, reload, refetch } = useData(load);
  // Answered "Are you OK?" from the notification shade while Today is open: show it here too.
  useLateCheckAnswered(() => void refetch());
  // Back in the app (left open overnight, an approval decided meanwhile) or a notification
  // tapped while Today is on top: neither changes focus, so useData alone wouldn't reload.
  useRefreshOnReturn(() => void refetch());
  const offline = data?.offline ?? null;
  // Offline: try again every so often while Today is on screen (pull down works too).
  useFocusEffect(
    useCallback(() => {
      if (!offline) return;
      const timer = setInterval(() => void refetch(), OFFLINE_RETRY_MS);
      return () => clearInterval(timer);
    }, [offline, refetch]),
  );
  // After a check-out with safe return ticked: what to fix, if anything (shown on the Out card).
  const [safeNotice, setSafeNotice] = useState<string | null>(null);
  // "Can't scan? Log a trip instead" on the scanner lands here with a fresh `at`: open the sheet.
  const { action, at } = useLocalSearchParams<{ action?: string; at?: string }>();
  const logRequest = action === "log" ? (at ?? null) : null;
  // The board card's posts count as read once the card is on screen, not when they load.
  const markSeen = useMarkSeen();
  const board = data?.board ?? null;
  const onSeen = useCallback(() => {
    if (board) markSeen(board.slice(0, CARD_POSTS));
  }, [board, markSeen]);
  const boardView = useOnScreen(onSeen);

  return (
    // Ambient light behind the student's Today (the office's stays plain): the cards are L1
    // panes over it, the status board stays opaque.
    <Screen
      edges={["top"]}
      scan
      ambient
      onViewport={boardView.onViewport}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void reload()}
          colors={[c.accent]}
          tintColor={c.accent}
        />
      }
    >
      <Greeting name={user?.name ?? ""} />

      {loading ? (
        <HeroSkeleton />
      ) : offline ? (
        // Read-only: no tap-out, I'm back, running late or Help until Lumiback answers.
        <OfflineTrip view={offline} busy={refreshing} onRetry={() => void reload()} />
      ) : data?.outing ? (
        <Out outing={data.outing} onChange={reload} safeNotice={safeNotice} />
      ) : !data ? (
        // Never loaded (offline at launch): we don't know if the student is out, so don't
        // offer to tap out.
        <LoadFailed
          title="Couldn't load Today"
          message={error}
          after="Your trip and today's hours show here once Lumiback can be reached."
          busy={refreshing}
          onRetry={reload}
        />
      ) : (
        <AtHostel
          rules={data.rules}
          rulesStatus={data.rulesStatus}
          request={data.request}
          onDone={reload}
          logRequest={logRequest}
          offer={safeReturnOffer(data.profile)}
          onSafeNotice={setSafeNotice}
        />
      )}
      {data ? <ErrorPane message={error} /> : null}
      {data?.rules ? (
        <RulesCard rules={data.rules} request={data.request} onChange={reload} />
      ) : null}
      {/* Waiting for the office's answer: say so if its notification can't arrive. Out, the
          Out view already shows this card. */}
      {data?.request?.status === "pending" && !data.outing ? (
        <NotificationProblemCard offBody="You won't hear when the hostel office decides. Open Lumiback to check: this page shows the answer." />
      ) : null}
      {/* Home leave: only while bookings are open, or for a leave the student already has. */}
      {data?.leave && showLeaveCard(data.leaveBooking, data.leave.open) ? (
        <LeaveCard
          list={data.leave}
          booking={data.leaveBooking}
          out={data.outing !== null}
          onChange={reload}
        />
      ) : null}
      {/* After the live rules: what the hostel office posted. */}
      {board ? <BoardCard posts={board} onLayout={boardView.onLayout} /> : null}

      {/* Before the first trip, how tapping out works is the next thing to read. */}
      {!loading && !data?.recent?.length && data?.summary?.total === 0 ? <HowItWorks /> : null}

      <View style={{ gap: space(2) }}>
        <T tone="label" style={{ color: c.muted }}>
          Quick actions
        </T>
        <Card flat style={{ padding: 0, gap: 0, overflow: "hidden" }}>
          <QuickAction
            icon="navigate-outline"
            title="Share live location"
            detail="Let a friend follow your way back"
            onPress={() => router.navigate({ pathname: "/live", params: { view: "share" } })}
          />
          <View
            style={{ height: 1, backgroundColor: c.line, marginLeft: space(4) + 24 + space(4) }}
          />
          <QuickAction
            icon="people-outline"
            title="Follow someone"
            detail="Enter a code a friend sent you"
            onPress={() => router.navigate({ pathname: "/live", params: { view: "follow" } })}
          />
        </Card>
      </View>

      {!loading && data?.recent?.length ? (
        <Recent outings={data.recent} summary={data.summary} />
      ) : null}
    </Screen>
  );
}

/** The board's outline while Today loads: same panel, label line, figure and title blocks. */
function HeroSkeleton(): ReactNode {
  const c = useColors();
  const block = (width: number | `${number}%`, height: number): ReactNode => (
    <View style={{ width, height, borderRadius: 6, backgroundColor: c.line }} />
  );
  return (
    <View
      accessible
      accessibilityLabel="Loading"
      style={{
        backgroundColor: c.board,
        borderColor: c.boardLine,
        borderWidth: 1,
        borderRadius: radius.board,
        borderCurve: "continuous",
        padding: BOARD_SPACE.padding,
        gap: BOARD_SPACE.gap,
      }}
    >
      <View style={{ gap: BOARD_SPACE.head }}>
        {block(96, 14)}
        {block(176, 56)}
      </View>
      <View style={{ gap: space(2) }}>
        {block("60%", 26)}
        {block("90%", 14)}
        {block("70%", 14)}
      </View>
    </View>
  );
}

/** On a form day: has today's request been approved (and not used yet)? */
function approved(request: OutingRequest | null): boolean {
  return request?.status === "approved" && !request.used;
}

/** On a form day with a no-form evening still ahead: when it starts, as a sentence. */
function freeEveningNote(rules: TodayRules, now: number): string {
  const from = freeEveningAhead(rules, now);
  return from ? ` From ${formatTime(from)} you can go out without one.` : "";
}

function AtHostel({
  rules,
  rulesStatus,
  request,
  onDone,
  logRequest,
  offer,
  onSafeNotice,
}: {
  rules: TodayRules | null;
  rulesStatus: RulesStatus;
  request: OutingRequest | null;
  onDone: () => Promise<void>;
  logRequest: string | null;
  offer: SafeReturnOffer;
  onSafeNotice: (notice: string | null) => void;
}): ReactNode {
  const c = useColors();
  const now = useNow(30_000);
  const [tapped, setTapped] = useState(false);
  const [follow, setFollow] = useState(false);
  // Only a visible, ticked box counts (an email removed on the web hides it).
  const safeReturn = follow && offer.kind === "tick";
  // A request opens the sheet once: it stays "handled" after closing until the next one.
  const [handled, setHandled] = useState<string | null>(null);
  const line = rules ? rulesLine(rules, now) : null;
  const formNeeded = rules !== null && formNeededAt(rules, now);
  const needsApproval = formNeeded && !approved(request);
  const used = requestStep(request) === "used";
  // Rules not loaded (offline): the server decides, so offer everything. Not set up at all:
  // there's nothing to tap out against, so the hero steps back like on a closed day.
  const canGoOut = rulesStatus !== "none" && (!line || (line.open && !needsApproval));
  // "Can't scan? Log a trip instead" only opens the sheet when a trip can be logged now;
  // otherwise it just lands here, where the card says why (and it isn't reopened later).
  if (logRequest !== null && logRequest !== handled && !canGoOut) setHandled(logRequest);
  const open = tapped || (canGoOut && logRequest !== null && logRequest !== handled);
  const setOpen = (next: boolean): void => {
    setTapped(next);
    if (!next) setHandled(logRequest);
  };
  const backBy =
    rules && line?.open
      ? plannedReturn(rules, now, { requestedMinutes: request?.requested_minutes })
      : null;

  const body = !line
    ? rulesStatus === "none"
      ? "Outing rules aren't set up yet. Ask the hostel office."
      : "Couldn't load today's outing hours. Pull down to try again, or scan at the gate: it checks the rules itself."
    : line.closed === "after"
      ? "Outings are over for today. See you tomorrow."
      : line.closed === "before"
        ? needsApproval && !used
          ? request?.status === "pending"
            ? `Outings open at ${formatTime(rules!.opens_at)}. Your request is with the hostel office.`
            : `Outings open at ${formatTime(rules!.opens_at)}. Ask for today's outing now so it's approved by then.`
          : `Outings open at ${formatTime(rules!.opens_at)}.`
        : needsApproval
          ? request?.status === "pending"
            ? "Your request is with the hostel office. Once they approve it, scan at the gate."
            : used
              ? `You've used today's approved outing. You can ask the hostel office for another below; it needs their OK too.${freeEveningNote(rules!, now)}`
              : `${rules!.label} outings need the hostel office's OK first. Ask below, then scan at the gate once it's approved.`
          : `Tap Scan below at the gate to tap out. You'll be due back by ${formatTime(backBy!)}${
              // No hostel chosen: these are the default times, not their hostel's.
              rules!.hostel == null ? ", the default time until you choose your hostel" : ""
            }.`;

  // The dock's Scan is the one tap-out action; it reads this visible box while Today is on
  // screen (src/gate/intent.ts), and leaving Today (or the box going away) clears it.
  useFocusEffect(
    useCallback(() => {
      setSafeReturnTicked(canGoOut && safeReturn);
      return () => setSafeReturnTicked(false);
    }, [canGoOut, safeReturn]),
  );

  return (
    <>
      <FadeIn>
        <LedBoard glow label="On campus" labelTone="in" reading={IN}>
          <View style={{ gap: space(2) }}>
            <Text style={[type.title, { color: c.onBoard }]} accessibilityRole="header">
              Heading out?
            </Text>
            <Text style={[type.body, { color: c.boardMuted }]}>{body}</Text>
            {/* The countdown (and on form days, until when): once, here, not on a second card. */}
            {line && line.closed !== "after" ? (
              // The words say it ("Outings close in 40 min"); red only adds weight in the last hour.
              <Text style={[type.caption, { color: line.urgent ? c.ledDanger : c.boardMuted }]}>
                {line.detail}
              </Text>
            ) : null}
          </View>
          {canGoOut ? (
            <SafeReturnTick offer={offer} checked={safeReturn} onChange={setFollow} />
          ) : null}
          {canGoOut ? (
            <Button
              label="Log a trip without scanning"
              variant="onBoardOutline"
              accessibilityLabel="Log a trip without scanning (self-reported)"
              style={{ minHeight: 48 }}
              onPress={() => {
                haptic.tap();
                setOpen(true);
              }}
            />
          ) : null}
        </LedBoard>
      </FadeIn>
      {canGoOut ? <SafeReturnHint offer={offer} /> : null}
      <LogTripSheet
        open={open}
        rules={rules}
        request={request}
        safeReturn={safeReturn}
        onClose={() => setOpen(false)}
        onDone={onDone}
        onSafeNotice={onSafeNotice}
      />
    </>
  );
}

function LogTripSheet({
  open,
  rules,
  request,
  safeReturn,
  onClose,
  onDone,
  onSafeNotice,
}: {
  open: boolean;
  rules: TodayRules | null;
  request: OutingRequest | null;
  safeReturn: boolean;
  onClose: () => void;
  onDone: () => Promise<void>;
  onSafeNotice: (notice: string | null) => void;
}): ReactNode {
  const c = useColors();
  const now = useNow(30_000); // keeps "back by" honest if the sheet stays open
  const [destination, setDestination] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only a time the server would really set: none while outings are closed (it will refuse).
  const back =
    rules && rulesLine(rules, now).open
      ? plannedReturn(rules, now, { requestedMinutes: request?.requested_minutes })
      : null;
  const parts = back ? clockParts(back) : null;

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const outing = await api<Outing>("/outings", {
        method: "POST",
        body: { destination: destination.trim() || null, safe_return: safeReturn },
      });
      haptic.success();
      setDestination("");
      onClose();
      // For the return reminders and the late check. Refused or blocked: the Out view shown
      // next checks again and says so (NotificationProblemCard).
      await allowNotifications().catch(() => false);
      // Ticked: send location for the share the check-out started, like a manual share.
      const sessionId = outing.safe_return_session_id;
      const started = safeReturn && sessionId ? await sendForOuting(sessionId) : null;
      onSafeNotice(safeReturnNotice(safeReturn, sessionId, started));
      await onDone();
    } catch (e) {
      haptic.warning();
      setError(message(e)); // e.g. outside today's hours: the server says when
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Log a trip">
      {parts ? (
        <View style={{ gap: space(1) }}>
          <T tone="caption">You&apos;ll be due back by</T>
          <Clock time={parts.time} period={parts.period} color={c.accentText} size={48} />
          <T tone="caption">
            Set by your hostel&apos;s rules. If you&apos;re running late, you can move it once.
          </T>
        </View>
      ) : null}
      <Field
        label="Where to? (optional)"
        value={destination}
        onChangeText={setDestination}
        placeholder="Rajpur Road"
        maxLength={100}
        returnKeyType="done"
      />
      <FormError message={error} />
      <Button label="Log trip" busy={busy} busyLabel="Logging…" onPress={() => void submit()} />
    </Sheet>
  );
}

function Out({
  outing,
  onChange,
  safeNotice,
}: {
  outing: Outing;
  onChange: () => Promise<void>;
  safeNotice: string | null;
}): ReactNode {
  const c = useColors();
  const now = useNow(15_000);
  const [busy, setBusy] = useState<"return" | "on_my_way" | "safe" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
  const dueMs = new Date(outing.expected_return_at).getTime();
  // Derived from the clock, so the card turns overdue on time without a refetch.
  const overdue = outing.status === "overdue" || now > dueMs;
  const minutesLeft = Math.round((dueMs - now) / 60_000);
  const done = progress(outing.left_at, outing.expected_return_at, new Date(now));
  // Home leave: due back on its end day; it ends only at the gate or by the office, so no
  // "I'm back" or running late (the server refuses both).
  const leave = Boolean(outing.home_leave);
  // The board counts down to the back-by time, then counts how late ("+18 min late"); on home
  // leave, in whole days while a day or more is left.
  const reading = leave
    ? leaveReading(overdue ? Math.min(minutesLeft, -1) : minutesLeft)
    : overdue
      ? timeLate(-minutesLeft)
      : timeLeft(minutesLeft);
  const backBy = leave
    ? formatStamp(outing.expected_return_at)
    : formatTime(outing.expected_return_at);

  const act = async (
    kind: NonNullable<typeof busy>,
    call: () => Promise<unknown>,
  ): Promise<void> => {
    setBusy(kind);
    setError(null);
    try {
      await call();
      haptic.success();
      await onChange();
    } catch (e) {
      haptic.warning();
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  const reply = (answer: "on_my_way" | "safe") =>
    act(answer, () =>
      api("/outings/current/late-reply", { method: "POST", body: { reply: answer } }),
    );

  const gate = outing.out_via === "gate";
  return (
    <FadeIn style={{ gap: space(4) }}>
      <View style={{ gap: space(2) }}>
        <StatusChip
          label={overdue ? "Late" : leave ? "Home leave" : "Out"}
          tone={overdue ? "danger" : "out"}
        />
        <Text style={[type.title, { color: c.ink }]} numberOfLines={2} accessibilityRole="header">
          {leave ? "On home leave" : (outing.destination ?? "Out and about")}
        </Text>
        {leave ? (
          <Text style={[type.body, { color: c.muted }]}>
            {`${outing.destination ? `To ${outing.destination}. ` : ""}Back by ${backBy}.`}
          </Text>
        ) : null}
      </View>
      <View ref={tourTarget("today-board")} collapsable={false}>
        <LedBoard
          glow
          label={overdue ? "Late by" : "Time left"}
          labelTone={overdue ? "late" : "muted"}
          aside={gate ? "Verified at the gate" : "Self-reported"}
          asideTone={gate ? "in" : "muted"}
          reading={reading}
        >
          <TripLine done={done} overdue={overdue} />
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space(4) }}>
            <View style={{ gap: space(1) }}>
              <Text style={[type.caption, { color: c.boardMuted }]}>Left</Text>
              <Text style={[type.label, { color: c.onBoard, fontVariant: ["tabular-nums"] }]}>
                {leave ? formatStamp(outing.left_at) : formatTime(outing.left_at)}
              </Text>
            </View>
            <View style={{ gap: space(1), alignItems: "flex-end" }}>
              <Text style={[type.caption, { color: c.boardMuted }]}>Back by</Text>
              <Text style={[type.label, { color: c.onBoard, fontVariant: ["tabular-nums"] }]}>
                {backBy}
              </Text>
            </View>
          </View>
          {/* Said they're running late: the new time, and the one it replaced. */}
          {outing.original_return_at ? (
            <Text style={[type.caption, { color: c.boardMuted }]}>
              {dueLine(outing.expected_return_at, outing.original_return_at)}
            </Text>
          ) : null}

          {overdue ? (
            outing.late_reply ? (
              <Text style={[type.label, { color: c.ledGood }]} accessibilityRole="text">
                {outing.late_reply === "safe"
                  ? "Thanks. The hostel office knows you're safe."
                  : "Thanks. The hostel office knows you're on your way."}
              </Text>
            ) : (
              <View style={{ gap: space(2) }}>
                <Text style={[type.body, { color: c.onBoard }]}>
                  You&apos;re late. Tell the hostel office you&apos;re OK; answering now is fine.
                  With no answer 10 minutes after the 30-minute alert, or still not back an hour
                  after answering, the hostel office is told and may call you or your emergency
                  contact.
                </Text>
                <View style={{ flexDirection: "row", gap: space(2) }}>
                  <View style={{ flex: 1 }}>
                    <Button
                      label="On my way"
                      variant="onBoard"
                      busy={busy === "on_my_way"}
                      busyLabel="Sending…"
                      onPress={() => void reply("on_my_way")}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Button
                      label="I'm safe"
                      variant="onBoardOutline"
                      busy={busy === "safe"}
                      busyLabel="Sending…"
                      onPress={() => void reply("safe")}
                    />
                  </View>
                </View>
              </View>
            )
          ) : null}

          {outing.safe_return_session_id ? (
            <SafeReturnStatus sessionId={outing.safe_return_session_id} notice={safeNotice} />
          ) : null}
        </LedBoard>
      </View>

      {/* The "are you OK?" check and the reminders come as notifications: say when they can't. */}
      <NotificationProblemCard />

      {/* Who to call while out or late, and Help (confirmed first). */}
      <OutOffice office={outing.office} />

      {/* The strip's times are today's; a leave is due back on another day (the board says). */}
      {leave ? null : <PhaseStrip outing={outing} overdue={overdue} />}

      {/* Once per outing, while the server still offers it (never on home leave). */}
      {leave ? null : <RunningLate outing={outing} onDone={onChange} />}

      {leave ? (
        <Text style={[type.caption, { color: c.muted, textAlign: "center" }]}>
          Your leave ends when you scan in at the gate, or when the hostel office records your
          return. Delayed? Call the hostel office.
        </Text>
      ) : (
        // Tapping in is the Scan button beside the dock; this is the no-scan way back.
        <Button
          label="I'm back"
          variant="secondary"
          accessibilityLabel="I'm back, without scanning (self-reported)"
          busy={busy === "return"}
          busyLabel="Marking…"
          style={{ minHeight: 48 }}
          onPress={() =>
            void act("return", async () => {
              await api("/outings/current/return", { method: "POST" });
              // The server ended the safe-return share; stop this phone sending for it.
              await stopOutingShare(outing.safe_return_session_id).catch(() => undefined);
            })
          }
        />
      )}
      {/* Came back earlier and never tapped in (often noticed the next day): ask the office to
          record when, instead of "I'm back" recording now. */}
      {outing.correction?.status === "pending" ? (
        <Text style={[type.caption, { color: c.muted, textAlign: "center" }]}>
          Your correction is with the hostel office.
        </Text>
      ) : canAsk(outing, now) ? (
        <Press
          onPress={() => setFixing(true)}
          accessibilityLabel="Forgot to tap in? Tell the hostel office when you came back"
          style={{ minHeight: 48, alignItems: "center", justifyContent: "center" }}
        >
          <Text style={[type.label, { color: c.ink, textDecorationLine: "underline" }]}>
            Forgot to tap in?
          </Text>
        </Press>
      ) : null}
      {fixing ? (
        <CorrectionSheet
          key={outing.id}
          target={outing}
          side="student"
          onClose={() => setFixing(false)}
          submit={async (body) => {
            await student.askCorrection(outing.id, body);
          }}
          onDone={() => {
            setFixing(false);
            void onChange();
          }}
        />
      ) : null}
      <ErrorPane message={error} />
    </FadeIn>
  );
}

const MARK = 26;

/**
 * The trip as a route (Flighty): from leaving to the back-by time, the lit part is time used and
 * the glowing dot is now, with a slow ring pulsing out from it. Late: the line is full and red.
 */
function TripLine({ done, overdue }: { done: number; overdue: boolean }): ReactNode {
  const c = useColors();
  const tone = overdue ? c.ledDanger : c.led;
  const at = overdue ? 1 : done;
  const [ring] = useState(() => new Animated.Value(0));
  useLoop(
    () =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(ring, {
            toValue: 1,
            duration: 1600,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.delay(600),
          Animated.timing(ring, { toValue: 0, duration: 0, useNativeDriver: true }),
        ]),
      ),
    () => ring.setValue(0),
  );
  const node = {
    position: "absolute",
    top: MARK / 2 - 8,
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 3,
    borderColor: c.onBoard,
    backgroundColor: c.board,
  } as const;
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel="Time used of your planned outing"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(at * 100) }}
      style={{ height: MARK, marginHorizontal: MARK / 2 }}
    >
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: MARK / 2 - 2,
          height: 4,
          borderRadius: 2,
          backgroundColor: c.boardLine,
        }}
      />
      <View
        style={{
          position: "absolute",
          left: 0,
          width: `${Math.round(at * 100)}%`,
          top: MARK / 2 - 2,
          height: 4,
          borderRadius: 2,
          backgroundColor: tone,
          boxShadow: `0 0 10px ${tone}b3`,
        }}
      />
      <View style={[node, { left: -8 }]} />
      <View style={[node, { right: -8 }]} />
      <View
        style={{
          position: "absolute",
          left: `${Math.round(at * 100)}%`,
          top: 0,
          width: MARK,
          height: MARK,
          marginLeft: -MARK / 2,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Animated.View
          style={{
            position: "absolute",
            width: MARK,
            height: MARK,
            borderRadius: MARK / 2,
            backgroundColor: tone,
            opacity: ring.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] }),
            transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 2.2] }) }],
          }}
        />
        <View
          style={{
            width: MARK,
            height: MARK,
            borderRadius: MARK / 2,
            backgroundColor: tone,
            boxShadow: `0 0 16px ${tone}cc`,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.board }} />
        </View>
      </View>
    </View>
  );
}

/**
 * Today's rules (from the student's hostel), and on form days the outing request: ask, wait,
 * approved, or declined with the office's note.
 */
function RulesCard({
  rules,
  request,
  onChange,
}: {
  rules: TodayRules;
  request: OutingRequest | null;
  onChange: () => Promise<void>;
}): ReactNode {
  const c = useColors();
  const now = useNow(30_000);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const line = rulesLine(rules, now);
  // False in a no-form evening: the request controls step aside, like on a weekday.
  const formNeeded = formNeededAt(rules, now);
  // Asking works from the morning, before outings open, so it can be approved in time.
  const canAsk = canAskAt(rules, now);
  const live = request && request.status !== "cancelled" ? request : null;
  const step = requestStep(request);
  // After using today's approved outing, the next ask is for another one (approved the same way).
  const again = asksAgain(request);
  const askLabel = again ? "Ask for another outing" : "Ask for today's outing";

  const cancel = async (id: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await api(`/outings/request/${id}`, { method: "DELETE" });
      haptic.success();
      await onChange();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  // Today's hours and countdown are on the Heading out? card; this card is only for what the
  // student can do about them: choose a hostel, and on form days, the request.
  const used = formNeeded && step === "used";
  if (rules.hostel != null && !canAsk && !used && !asking) return null;
  // A rule between the hostel prompt and the request part, only when both show.
  const divider =
    rules.hostel == null ? { borderTopWidth: 1, borderTopColor: c.line, paddingTop: space(4) } : {};

  return (
    <Card flat style={{ padding: space(4) }}>
      {rules.hostel == null ? (
        <Press
          onPress={() => {
            haptic.tap();
            router.navigate("/profile/outing-details");
          }}
          accessibilityLabel="Choose your hostel so these are your hostel's times"
          style={{ flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 48 }}
        >
          {/* Its own tone: a setup gap to close, not the accent's "go" and not an error. */}
          <Ionicons name="home-outline" size={18} color={c.warn} />
          <T tone="label" style={{ flex: 1, color: c.warn }}>
            Choose your hostel so these are your hostel&apos;s times
          </T>
          <Ionicons name="chevron-forward" size={16} color={c.warn} />
        </Press>
      ) : null}

      {canAsk ? (
        <View style={[{ gap: space(2) }, divider]}>
          {!live || step === "ask" || step === "declined" ? (
            <>
              {live?.status === "declined" ? (
                <T tone="small" style={{ color: c.danger }}>
                  Declined{live.note ? `: ${live.note}` : "."} You can ask again.
                </T>
              ) : null}
              <Button
                label={askLabel}
                variant={live ? "secondary" : "primary"}
                onPress={() => setAsking(true)}
              />
            </>
          ) : step === "used" ? (
            <>
              <StatusChip label="Used today" tone="accent" />
              <T tone="small">
                {`Your approved outing for today is done. You can ask the hostel office for another; it needs their OK like the first.${freeEveningNote(rules, now)}`}
              </T>
              <Button label={askLabel} variant="secondary" onPress={() => setAsking(true)} />
            </>
          ) : live.status === "pending" ? (
            <>
              <RequestChips again={live.again} label="Waiting for approval" tone="accent" />
              <T tone="small">
                {sentence(live.purpose)} You&apos;ll get a notification when the hostel office
                decides.
              </T>
              <Button
                label="Cancel request"
                variant="quiet"
                busy={busy}
                busyLabel="Cancelling…"
                onPress={() => void cancel(live.id)}
              />
            </>
          ) : (
            <>
              <RequestChips again={live.again} label="Approved" tone="good" />
              <T tone="small">
                {line.closed === "before"
                  ? `Scan at the gate when you leave, from ${formatTime(rules.opens_at)}.`
                  : "Scan at the gate when you leave."}
                {live.requested_minutes
                  ? ` You asked for ${formatMinutes(live.requested_minutes)}.`
                  : ""}
              </T>
              {/* Not going after all: an approved request can be cancelled until it's used. */}
              <Button
                label="Cancel request"
                variant="quiet"
                busy={busy}
                busyLabel="Cancelling…"
                onPress={() => void cancel(live.id)}
              />
            </>
          )}
          <FormError message={error} />
        </View>
      ) : used ? (
        // Too late to ask for another today: just say it's done.
        <View style={[{ gap: space(2) }, divider]}>
          <StatusChip label="Used today" tone="accent" />
          <T tone="small">Your approved outing for today is done.</T>
        </View>
      ) : null}
      {rules.needs_form ? (
        <RequestSheet
          open={asking}
          rules={rules}
          again={again}
          onClose={() => setAsking(false)}
          onSent={onChange}
        />
      ) : null}
    </Card>
  );
}

/** A request's status chip, after an "Another outing" one when it's a second outing today. */
function RequestChips({
  again,
  label,
  tone,
}: {
  again: boolean;
  label: string;
  tone: "accent" | "good";
}): ReactNode {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
      {again ? <StatusChip label="Another outing" tone="muted" /> : null}
      <StatusChip label={label} tone={tone} />
    </View>
  );
}

function QuickAction({
  icon,
  title,
  detail,
  onPress,
}: {
  icon: "navigate-outline" | "people-outline";
  title: string;
  detail: string;
  onPress: () => void;
}): ReactNode {
  const c = useColors();
  // A list row (Material's one-line-plus-supporting-text item): secondary to the board, so
  // no tinted tile and no card of its own.
  return (
    <Press
      onPress={() => {
        haptic.tap();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${detail}`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: space(4),
        paddingHorizontal: space(4),
        paddingVertical: space(2),
        minHeight: 64,
      }}
    >
      <Ionicons name={icon} size={24} color={c.muted} />
      <View style={{ flex: 1 }}>
        <T tone="body" style={{ fontFamily: fonts.semibold }}>
          {title}
        </T>
        <T tone="caption">{detail}</T>
      </View>
      <Ionicons name="chevron-forward" size={18} color={c.muted} />
    </Press>
  );
}

/** The last few finished trips, with the on-time rate; the full list is on History. */
function Recent({
  outings,
  summary,
}: {
  outings: Outing[];
  summary: OutingSummary | null;
}): ReactNode {
  const c = useColors();
  const rate =
    summary?.on_time_rate == null ? null : `${Math.round(summary.on_time_rate * 100)}% on time`;
  return (
    <View style={{ gap: space(2) }}>
      {/* With a large font the link drops under the heading instead of running into it and off
          the right edge (recent-header.test.ts). */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          columnGap: space(4),
        }}
      >
        <T tone="label" style={{ color: c.muted }}>
          Recent trips
        </T>
        <Press
          onPress={() => router.navigate("/history")}
          accessibilityLabel={`${rate ? `${rate}. ` : ""}See all trips in History`}
          hitSlop={8}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: space(1),
            minHeight: 32,
          }}
        >
          <T tone="label" style={{ flexShrink: 1, color: c.ink, fontVariant: ["tabular-nums"] }}>
            {rate ? `${rate}, see all` : "See all"}
          </T>
          <Ionicons name="chevron-forward" size={16} color={c.ink} />
        </Press>
      </View>
      <View>
        {outings.map((o, i) => (
          <OutingRow key={o.id} outing={o} first={i === 0} last={i === outings.length - 1} />
        ))}
      </View>
    </View>
  );
}

const STEPS = [
  {
    title: "Scan the code on the gate tablet",
    detail: "Your phone checks that you're really at the gate.",
  },
  {
    title: "You're due back by your hostel's time",
    detail: "On days that need approval, ask the hostel office first. Today tells you when.",
  },
  {
    title: "Scan again when you're back",
    detail: "The trip is saved as verified at the gate.",
  },
] as const;

/** First run, before any trips: what the main action does, in three steps. */
function HowItWorks(): ReactNode {
  const c = useColors();
  return (
    <View style={{ gap: space(2) }}>
      <T tone="label" style={{ color: c.muted }}>
        How tapping out works
      </T>
      <Card flat>
        {STEPS.map((step, i) => (
          <View
            key={step.title}
            accessible
            accessibilityLabel={`Step ${i + 1}: ${step.title}. ${step.detail}`}
            style={{ flexDirection: "row", gap: space(4) }}
          >
            <View
              style={{
                width: 32,
                height: 32,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: c.line,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <T tone="label">{i + 1}</T>
            </View>
            {/* The title's first line sits level with the number. */}
            <View style={{ flex: 1, paddingTop: space(1) }}>
              <T tone="body" style={{ fontFamily: fonts.semibold }}>
                {step.title}
              </T>
              <T tone="caption">{step.detail}</T>
            </View>
          </View>
        ))}
      </Card>
    </View>
  );
}
