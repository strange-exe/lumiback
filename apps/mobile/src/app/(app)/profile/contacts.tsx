import { useCallback, useState, type ReactNode } from "react";
import { RefreshControl, Text, View } from "react-native";

import { api, ApiError } from "@/lib/api";
import { checkInviteEmail, contactName, COPY, removeQuestion, sections } from "@/lib/contacts";
import type { Contacts, IncomingContact, OutgoingContact } from "@/lib/types";
import { useData } from "@/lib/use-data";
import { haptic } from "@/ui/haptics";
import {
  Button,
  Card,
  ErrorPane,
  Field,
  FormError,
  LoadFailed,
  LoadingRows,
  Screen,
  Section,
  T,
} from "@/ui/kit";
import { Sheet } from "@/ui/sheet";
import { fonts, space, type, useColors } from "@/ui/theme";

function message(e: unknown): string {
  return e instanceof ApiError ? e.detail : "Something went wrong. Try again.";
}

/**
 * Profile > Share contacts: people this student can pick when they start a share, and people
 * who can pick them. Invite, accept, decline and remove; every write loads the lists again
 * (an invite's 202 has no body this app can read).
 */
export default function ShareContacts(): ReactNode {
  const c = useColors();
  const load = useCallback(() => api<Contacts>("/contacts"), []);
  const { data, error, loading, refreshing, reload, refetch } = useData(load);
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [saved, setSaved] = useState(false);
  // Which row action is running ("accept-<id>", "remove-<id>"), and the one that failed.
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  const [confirming, setConfirming] = useState<OutgoingContact | IncomingContact | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const invite = async (): Promise<void> => {
    if (sending) return;
    setSaved(false);
    const checked = checkInviteEmail(email);
    if ("error" in checked) {
      setEmailError(checked.error);
      return;
    }
    setSending(true);
    setEmailError(null);
    try {
      await api("/contacts", { method: "POST", body: { email: checked.email } });
      haptic.success();
      setEmail("");
      setSaved(true);
    } catch (e) {
      haptic.warning();
      setEmailError(message(e));
    } finally {
      setSending(false);
      await refetch();
    }
  };

  /**
   * One row action; resolves to what went wrong, or null. The lists load again either way, and
   * the action stays busy until they have: the old row must not be pressable after its write.
   */
  const run = async (key: string, call: () => Promise<unknown>): Promise<string | null> => {
    if (busy) return null;
    setBusy(key);
    setFailed(null);
    try {
      await call();
      haptic.success();
      return null;
    } catch (e) {
      haptic.warning();
      return message(e);
    } finally {
      await refetch();
      setBusy(null);
    }
  };
  /** A row's own button: a problem shows under that row. */
  const onRow = async (key: string, id: string, call: () => Promise<unknown>): Promise<void> => {
    const problem = await run(key, call);
    if (problem) setFailed({ id, message: problem });
  };

  const deleteRow = (row: OutgoingContact | IncomingContact) => () =>
    api(`/contacts/${encodeURIComponent(row.id)}`, { method: "DELETE" });
  const accept = (row: IncomingContact) =>
    void onRow(`accept-${row.id}`, row.id, () =>
      api(`/contacts/${encodeURIComponent(row.id)}/accept`, { method: "POST" }),
    );
  // Declining, or removing an invite of your own, needs no question.
  const removeNow = (row: OutgoingContact | IncomingContact) =>
    void onRow(`remove-${row.id}`, row.id, deleteRow(row));
  // A pending invite goes at once; an accepted contact is asked about first.
  const askRemove = (row: OutgoingContact | IncomingContact): void => {
    if (row.status === "pending") {
      removeNow(row);
      return;
    }
    setConfirmError(null);
    setConfirming(row);
  };
  const confirmRemove = async (): Promise<void> => {
    if (!confirming || busy) return;
    setConfirmError(null);
    const problem = await run(`remove-${confirming.id}`, deleteRow(confirming));
    if (problem) setConfirmError(problem);
    else setConfirming(null);
  };

  const lists = data ? sections(data) : null;
  const question = confirming ? removeQuestion(confirming) : null;

  return (
    // Ambient light at the top; the invite form and each list on L1 panes (spec 2.4).
    <Screen
      edges={["bottom"]}
      ambient
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void reload()}
          colors={[c.accent]}
          tintColor={c.accent}
        />
      }
    >
      <T tone="muted">{COPY.intro}</T>

      <Card>
        <Field
          label={COPY.emailLabel}
          value={email}
          onChangeText={(text) => {
            setEmail(text);
            setEmailError(null);
            setSaved(false);
          }}
          error={emailError ?? undefined}
          placeholder="studentId@geu.ac.in"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={() => void invite()}
        />
        <Button
          label={COPY.send}
          busy={sending}
          busyLabel={COPY.sending}
          onPress={() => void invite()}
        />
        {saved ? (
          <T tone="muted" accessibilityLiveRegion="polite">
            {COPY.saved}
          </T>
        ) : null}
      </Card>

      {!lists && loading ? (
        <LoadingRows count={2} />
      ) : !lists ? (
        <LoadFailed
          title={COPY.loadFailed}
          message={error}
          after="Your share contacts show here once Lumiback can be reached."
          busy={refreshing}
          onRetry={reload}
        />
      ) : (
        <>
          <ErrorPane message={error} />
          {lists.invites.length > 0 ? (
            <Group title={COPY.invitesTitle}>
              {lists.invites.map((row) => (
                <ContactRow
                  key={row.id}
                  name={row.owner.name}
                  email={row.owner.email}
                  lines={[COPY.invited, COPY.invitedNote]}
                  error={failed?.id === row.id ? failed.message : null}
                  below
                >
                  <Button
                    label={COPY.decline}
                    variant="secondary"
                    accessibilityLabel={`${COPY.decline} ${row.owner.name}`}
                    busy={busy === `remove-${row.id}`}
                    style={{ flex: 1 }}
                    onPress={() => removeNow(row)}
                  />
                  <Button
                    label={COPY.accept}
                    accessibilityLabel={`${COPY.accept} ${row.owner.name}`}
                    busy={busy === `accept-${row.id}`}
                    style={{ flex: 1 }}
                    onPress={() => accept(row)}
                  />
                </ContactRow>
              ))}
            </Group>
          ) : null}

          <Group title={COPY.outgoingTitle}>
            {lists.outgoing.length === 0 ? (
              <Empty text={COPY.outgoingEmpty} />
            ) : (
              lists.outgoing.map((row) => (
                <ContactRow
                  key={row.id}
                  name={contactName(row)}
                  email={row.person ? row.person.email : null}
                  lines={[row.person ? COPY.outgoingAccepted : COPY.outgoingPending]}
                  error={failed?.id === row.id ? failed.message : null}
                >
                  <RemoveButton
                    name={contactName(row)}
                    busy={busy === `remove-${row.id}`}
                    onPress={() => askRemove(row)}
                  />
                </ContactRow>
              ))
            )}
          </Group>

          <Group title={COPY.incomingTitle}>
            {lists.incoming.length === 0 ? (
              <Empty text={COPY.incomingEmpty} />
            ) : (
              lists.incoming.map((row) => (
                <ContactRow
                  key={row.id}
                  name={row.owner.name}
                  email={row.owner.email}
                  lines={[COPY.incomingAccepted]}
                  error={failed?.id === row.id ? failed.message : null}
                >
                  <RemoveButton
                    name={row.owner.name}
                    busy={busy === `remove-${row.id}`}
                    onPress={() => askRemove(row)}
                  />
                </ContactRow>
              ))
            )}
          </Group>
        </>
      )}

      <Sheet
        open={confirming !== null}
        onClose={() => (busy ? undefined : setConfirming(null))}
        title={question?.title ?? ""}
      >
        <T tone="muted">{question?.body ?? ""}</T>
        <FormError message={confirmError} />
        <Button
          label={COPY.remove}
          variant="danger"
          busy={confirming !== null && busy === `remove-${confirming.id}`}
          onPress={() => void confirmRemove()}
        />
        <Button
          label={COPY.keep}
          variant="quiet"
          onPress={() => (busy ? undefined : setConfirming(null))}
        />
      </Sheet>
    </Screen>
  );
}

/** A section whose title is a heading for screen readers. */
function Group({ title, children }: { title: string; children: ReactNode }): ReactNode {
  const c = useColors();
  return (
    <View style={{ gap: space(2) }}>
      <Text
        accessibilityRole="header"
        style={[type.eyebrow, { color: c.muted, paddingHorizontal: space(1) }]}
      >
        {title}
      </Text>
      <Section>{children}</Section>
    </View>
  );
}

function Empty({ text }: { text: string }): ReactNode {
  return (
    <View style={{ padding: space(4) }}>
      <T tone="muted">{text}</T>
    </View>
  );
}

function RemoveButton({
  name,
  busy,
  onPress,
}: {
  name: string;
  busy: boolean;
  onPress: () => void;
}): ReactNode {
  return (
    <Button
      label={COPY.remove}
      variant="quiet"
      accessibilityLabel={`${COPY.remove} ${name}`}
      busy={busy}
      style={{ minHeight: 48, minWidth: 48, paddingHorizontal: space(2) }}
      onPress={onPress}
    />
  );
}

/**
 * One person: name, email and what the row means, then its buttons. The buttons sit on the
 * right while they fit, and wrap under the text when a long email or a large font needs the
 * room (`below` keeps them under it always: an invite's two buttons).
 */
function ContactRow({
  name,
  email,
  lines,
  error,
  below = false,
  children,
}: {
  name: string;
  email: string | null;
  lines: string[];
  error: string | null;
  below?: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <View style={{ padding: space(4), gap: space(4) }}>
      <View
        style={{
          flexDirection: below ? "column" : "row",
          flexWrap: "wrap",
          alignItems: below ? "stretch" : "center",
          gap: space(4),
        }}
      >
        {/* A label-and-value stack: the 4 dp half step. */}
        <View
          style={{ flexGrow: 1, flexShrink: 1, flexBasis: below ? "auto" : 180, gap: space(1) }}
        >
          <T tone="body" style={{ fontFamily: fonts.medium }}>
            {name}
          </T>
          {email ? (
            <T tone="caption" selectable>
              {email}
            </T>
          ) : null}
          {lines.map((line) => (
            <T key={line} tone="caption">
              {line}
            </T>
          ))}
        </View>
        <View style={{ flexDirection: "row", gap: space(2) }}>{children}</View>
      </View>
      <FormError message={error} />
    </View>
  );
}
