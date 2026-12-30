import Ionicons from "@expo/vector-icons/Ionicons";
import { useCallback, useState, type ReactNode } from "react";
import { View } from "react-native";

import { api, ApiError } from "@/lib/api";
import { fieldErrors, looksLikeEmail, type FieldErrors } from "@/lib/form-errors";
import type { HostelChoice, Profile } from "@/lib/types";
import { useData } from "@/lib/use-data";
import { haptic } from "@/ui/haptics";
import {
  Button,
  Card,
  ErrorPane,
  Field,
  FormError,
  Notice,
  Press,
  Row,
  Screen,
  Section,
  T,
} from "@/ui/kit";
import { Sheet } from "@/ui/sheet";
import { radius, space, useColors } from "@/ui/theme";

/**
 * What the outing rules need from a student: their hostel (which decides the rules) and contacts
 * for when they're late and don't answer (also prefilled on the outing request form, for days that
 * need approval).
 */
export default function OutingDetails(): ReactNode {
  const c = useColors();
  const load = useCallback(
    async () =>
      Promise.all([api<Profile>("/profile"), api<HostelChoice[]>("/hostels")]).then(
        ([profile, hostels]) => ({ profile, hostels }),
      ),
    [],
  );
  const { data, error, reload } = useData(load);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hostelError, setHostelError] = useState<string | null>(null);

  const pickHostel = async (id: string): Promise<void> => {
    setPicking(false);
    setSaving(true);
    setHostelError(null);
    try {
      await api("/profile", { method: "PATCH", body: { hostel_id: id } });
      haptic.success();
      await reload();
    } catch (e) {
      haptic.warning();
      setHostelError(e instanceof ApiError ? e.detail : "Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const hostels = data?.hostels ?? [];
  const chosen = hostels.find((h) => h.id === data?.profile.hostel_id) ?? null;
  // Chosen once; after that only the hostel office moves a student.
  const locked = data?.profile.hostel_locked === true;
  // Grouped by the rules they follow: "Boys' hostels", "Girls' hostels".
  const groups = [...new Set(hostels.map((h) => h.rule_set))]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, hostels: hostels.filter((h) => h.rule_set === name) }));

  return (
    // Ambient light at the top; the hostel picker and the contacts form each on an L1 card, with
    // their red words (spec 2.4).
    <Screen edges={["bottom"]} ambient>
      <ErrorPane message={error} />
      <Card>
        <View style={{ gap: space(2) }}>
          <T tone="label">Your hostel</T>
          <Press
            onPress={() => {
              haptic.tap();
              setPicking(true);
            }}
            disabled={!data || hostels.length === 0 || locked}
            accessibilityLabel={
              locked
                ? `Your hostel: ${chosen?.name ?? data?.profile.hostel ?? ""}. Ask the hostel office to change it.`
                : `Your hostel: ${chosen ? chosen.name : "not chosen"}. Opens the list of hostels.`
            }
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: space(4),
              // The kit's control height; its second line grows it.
              minHeight: 48,
              paddingHorizontal: space(4),
              borderRadius: radius.control,
              borderCurve: "continuous",
              borderWidth: 1,
              borderColor: c.line,
              backgroundColor: c.raised,
            }}
          >
            <View style={{ flex: 1, gap: space(1), paddingVertical: space(2) }}>
              <T style={{ color: chosen ? c.ink : c.muted }}>
                {saving
                  ? "Saving…"
                  : chosen
                    ? chosen.name
                    : hostels.length === 0
                      ? "No hostels yet"
                      : "Choose your hostel"}
              </T>
              {chosen ? <T tone="caption">{chosen.rule_set}</T> : null}
            </View>
            <Ionicons
              name={locked ? "lock-closed-outline" : "chevron-down"}
              size={20}
              color={c.muted}
            />
          </Press>
        </View>
        <FormError message={hostelError} />
        <T tone="caption">
          {hostels.length === 0
            ? "The hostel office adds hostels. Check back later."
            : locked
              ? "Your hostel decides your outing hours and how long outings can be on days that need approval. Moved? Ask the hostel office to change it."
              : "Your hostel decides your outing hours and how long outings can be on days that need approval (currently Sundays and holidays). You choose it once: after that, only the hostel office can change it."}
        </T>
      </Card>

      <Sheet open={picking} onClose={() => setPicking(false)} title="Choose your hostel">
        <T tone="muted">You choose once. After that, only the hostel office can change it.</T>
        {groups.map((g) => (
          <Section key={g.name} title={g.name}>
            {g.hostels.map((h) => (
              <Row
                key={h.id}
                title={h.name}
                trailing={
                  chosen?.id === h.id ? (
                    <Ionicons name="checkmark-circle" size={22} color={c.accentText} />
                  ) : null
                }
                onPress={() => void pickHostel(h.id)}
              />
            ))}
          </Section>
        ))}
      </Sheet>
      {/* Mounted once the profile has loaded, so the fields start with what's saved. */}
      {data ? <ContactsForm initial={data.profile} onSaved={reload} /> : null}
    </Screen>
  );
}

/** The contacts body's field names (contacts.* and emergency_email), mapped to the form's. */
const CONTACT_FIELDS = {
  phone: "phone",
  emergency_name: "name",
  emergency_relation: "relation",
  emergency_phone: "emergency",
  emergency_email: "email",
} as const;
type ContactField = (typeof CONTACT_FIELDS)[keyof typeof CONTACT_FIELDS];

function ContactsForm({
  initial,
  onSaved,
}: {
  initial: Profile;
  onSaved: () => Promise<void>;
}): ReactNode {
  const [phone, setPhone] = useState(initial.phone ?? "");
  const [name, setName] = useState(initial.emergency_name ?? "");
  const [relation, setRelation] = useState(initial.emergency_relation ?? "");
  const [emergency, setEmergency] = useState(initial.emergency_phone ?? "");
  const [email, setEmail] = useState(initial.emergency_email ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<FieldErrors<ContactField>>({});
  const [saved, setSaved] = useState(false);

  /** Typing in a field is fixing it: its error goes until the next save (as on sign-up). */
  const change =
    (field: ContactField, set: (text: string) => void) =>
    (text: string): void => {
      set(text);
      setProblems((p) => (p[field] ? { ...p, [field]: undefined } : p));
    };

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setProblems({});
    setSaved(false);
    const typedEmail = email.trim();
    if (typedEmail && !looksLikeEmail(typedEmail)) {
      setBusy(false);
      haptic.warning();
      setProblems({ email: "Enter their full email address, like name@gmail.com." });
      return;
    }
    try {
      await api("/profile", {
        method: "PATCH",
        body: {
          contacts: {
            phone,
            emergency_name: name.trim(),
            emergency_relation: relation.trim(),
            emergency_phone: emergency,
          },
          // Optional: empty clears it.
          emergency_email: typedEmail || null,
        },
      });
      haptic.success();
      setSaved(true);
      await onSaved();
    } catch (e) {
      haptic.warning();
      // A 422 names the field that's wrong (a phone, a blank name or relation): show it there.
      const { fields, form } = fieldErrors(e, CONTACT_FIELDS);
      setProblems(fields);
      setError(e instanceof ApiError ? form : "Couldn't save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <T tone="headline" accessibilityRole="header">
        Contacts
      </T>
      <T tone="muted">
        If you&apos;re late and don&apos;t answer the app, the hostel office may call you or your
        emergency contact. They&apos;re also filled in when you ask for an outing on a day that
        needs approval.
      </T>
      <Field
        label="Your phone number"
        value={phone}
        onChangeText={change("phone", setPhone)}
        error={problems.phone}
        keyboardType="phone-pad"
        autoComplete="tel"
        placeholder="98765 43210"
        maxLength={24}
      />
      <Field
        label="Emergency contact's name"
        value={name}
        onChangeText={change("name", setName)}
        error={problems.name}
        maxLength={80}
      />
      <Field
        label="Relation"
        value={relation}
        onChangeText={change("relation", setRelation)}
        error={problems.relation}
        placeholder="Mother"
        maxLength={40}
      />
      <Field
        label="Their phone number"
        value={emergency}
        onChangeText={change("emergency", setEmergency)}
        error={problems.emergency}
        keyboardType="phone-pad"
        maxLength={24}
      />
      <Field
        label="Their email (optional)"
        value={email}
        onChangeText={change("email", setEmail)}
        error={problems.email}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="name@gmail.com"
        maxLength={254}
        hint="Lets you choose, when you go out, to email them a link to follow you until you're back. Nothing is sent unless you choose it."
      />
      <FormError message={error} />
      {saved ? <Notice>Saved.</Notice> : null}
      <Button label="Save contacts" busy={busy} busyLabel="Saving…" onPress={() => void save()} />
    </Card>
  );
}
