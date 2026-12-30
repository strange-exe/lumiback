import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import { useCallback, useState, type ReactNode } from "react";
import { Pressable, RefreshControl, View } from "react-native";

import { api, ApiError } from "@/lib/api";
import { findJoinCode } from "@/lib/join-code";
import { dueLine } from "@/lib/running-late";
import { formatTime } from "@/lib/time";
import type { Redeemed, Watching } from "@/lib/types";
import { useData } from "@/lib/use-data";
import { haptic } from "@/ui/haptics";
import { Illustration } from "@/ui/illustration";
import {
  Button,
  Card,
  ErrorPane,
  Field,
  FormError,
  LoadFailed,
  LoadingRows,
  Screen,
  T,
} from "@/ui/kit";
import { useCardSurface } from "@/ui/surfaces";
import { radius, space, useColors } from "@/ui/theme";

/** The Follow half of the Live tab: join with a code, and the shares you can see. */
export function FollowPanel({ header }: { header: ReactNode }): ReactNode {
  const c = useColors();
  const load = useCallback(() => api<Watching[]>("/sessions/watching"), []);
  const { data: watching, error, loading, refreshing, reload } = useData(load);

  return (
    // Ambient light behind Follow, as behind Share: the join card and the sharers are L1 panes.
    <Screen
      edges={["top"]}
      ambient
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void reload()}
          tintColor={c.accent}
        />
      }
    >
      {header}
      <View style={{ gap: space(2) }}>
        <T tone="title" accessibilityRole="header">
          Someone heading back?
        </T>
        <T tone="muted">
          Enter the code they sent you. You&apos;ll see their location once they approve you.
        </T>
      </View>
      <Join />
      <View style={{ gap: space(2) }}>
        <T tone="label">Sharing with you</T>
        {loading ? (
          <LoadingRows count={1} avatar />
        ) : !watching ? (
          // A failed first load is not "nobody is sharing": say so and offer a retry.
          <LoadFailed
            title="Couldn't load who's sharing with you"
            message={error}
            after="Live shares you can see appear here."
            busy={refreshing}
            onRetry={reload}
          />
        ) : watching.length > 0 ? (
          watching.map((w) => <SharerRow key={w.id} share={w} />)
        ) : (
          <View style={{ alignItems: "center", gap: space(2), paddingVertical: space(4) }}>
            <Illustration name="pin" size={140} />
            <T tone="muted" style={{ textAlign: "center", maxWidth: 280 }}>
              Nobody is sharing with you right now. Live shares appear here while they last.
            </T>
          </View>
        )}
        {/* A failed refresh's red words go on a pane, not on the light (spec 2.4). */}
        {watching ? <ErrorPane message={error} /> : null}
      </View>
    </Screen>
  );
}

function Join(): ReactNode {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    const code = findJoinCode(text);
    if (!code) return setError("That doesn't look like a join code. It has 10 letters and digits.");
    setBusy(true);
    setError(null);
    try {
      const joined = await api<Redeemed>("/codes/redeem", { method: "POST", body: { code } });
      haptic.success();
      setText("");
      router.push({ pathname: "/live/[id]", params: { id: joined.session_id } });
    } catch (e) {
      haptic.warning();
      setError(e instanceof ApiError ? e.detail : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <Field
        label="Join code"
        value={text}
        onChangeText={setText}
        placeholder="7K3MP-QR2XD"
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
        hint="Paste the whole message if you like; we'll find the code."
        style={{ letterSpacing: 2 }}
      />
      <FormError message={error} />
      <Button label="Join" busy={busy} busyLabel="Joining…" onPress={() => void submit()} />
    </Card>
  );
}

function SharerRow({ share }: { share: Watching }): ReactNode {
  const c = useColors();
  // An L1 pane on the ambient light, like the join card above it.
  const surface = useCardSurface();
  const initial = share.sharer.name.trim().charAt(0).toUpperCase() || "?";
  // While they're out on an outing: when they're due back (and the earlier time, if moved).
  const due = dueLine(share.due_back_at, share.original_due_at);
  return (
    <Pressable
      onPress={() => {
        haptic.tap();
        router.push({ pathname: "/live/[id]", params: { id: share.id } });
      }}
      accessibilityRole="button"
      accessibilityLabel={`${share.sharer.name}, sharing until ${formatTime(share.ends_at)}.${due ? ` ${due}.` : ""} Open map.`}
      style={({ pressed }) => ({
        ...surface,
        flexDirection: "row",
        alignItems: "center",
        gap: space(4),
        padding: space(4),
        borderRadius: radius.card,
        borderCurve: "continuous",
        transform: pressed ? [{ scale: 0.98 }] : [],
      })}
    >
      <View
        style={{
          width: 48,
          height: 48,
          borderRadius: radius.pill,
          backgroundColor: c.accentSoft,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <T tone="heading" style={{ color: c.accentText }}>
          {initial}
        </T>
      </View>
      <View style={{ flex: 1, gap: space(1) }}>
        <T tone="label">{share.sharer.name}</T>
        <T tone="small">Live until {formatTime(share.ends_at)}</T>
        {due ? <T tone="small">{due}</T> : null}
      </View>
      <Ionicons name="chevron-forward" size={20} color={c.muted} />
    </Pressable>
  );
}
