import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { adminApi } from "@/features/admin/api";
import { announceHref } from "@/features/board/board";
import {
  HolidayRow,
  HostelForm,
  NewHolidayForm,
  NewRuleSetForm,
  RuleSetForm,
} from "@/features/admin/components/RuleForms";
import { istToday } from "@/features/admin/format";
import { requireRulesEditor } from "@/lib/session";

export const metadata: Metadata = { title: "Outing rules" };

export default async function RulesPage(): Promise<ReactNode> {
  const { token, user } = await requireRulesEditor();
  const today = istToday();
  const year = Number(today.slice(0, 4));
  const [sets, hostels, thisYear, nextYear] = await Promise.all([
    adminApi.ruleSets(token),
    adminApi.hostels(token),
    adminApi.holidays(token, year),
    adminApi.holidays(token, year + 1),
  ]);
  const upcoming = [...thisYear, ...nextYear].filter((h) => h.day >= today);

  return (
    <div className="flex flex-col gap-12">
      <section aria-labelledby="rules-heading" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h1 id="rules-heading" className="font-display text-title text-ink">
            Outing rules
          </h1>
          <p className="max-w-[65ch] text-muted">
            Each hostel follows a set of rules: when students may go out, when they must be back,
            and on which days they need an approved form. The app and the gates apply them; return
            times can&apos;t be extended once a student is out.
          </p>
        </div>
        {sets.length === 0 ? (
          <p role="status" className="rounded-control bg-danger-soft p-4 text-ink">
            <strong>No outing rules yet.</strong> Students can&apos;t check out until you add a set
            below.
          </p>
        ) : null}
        {sets.map((set) => {
          const following = hostels.filter((h) => h.rule_set_id === set.id).length;
          const announce = announceHref(set.id, following, set.is_default, user.role);
          return (
            <div key={set.id} className="flex flex-col gap-2">
              <RuleSetForm ruleSet={set} />
              {announce ? (
                <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-small text-muted">
                  <Link
                    href={announce}
                    className="inline-flex min-h-12 items-center rounded-control px-4 font-bold text-accent ring-1 ring-line hover:bg-accent-soft"
                  >
                    Announce this change<span className="sr-only">: {set.name}</span>
                  </Link>
                  <span>
                    {following === 0
                      ? "Post these timings to the hostel board for all hostels."
                      : following === 1
                        ? "Post these timings to the hostel board for the hostel that follows them."
                        : `Post these timings to the hostel board for the ${following} hostels that follow them.`}
                  </span>
                </p>
              ) : null}
            </div>
          );
        })}
        <NewRuleSetForm sets={sets} />
      </section>

      <section aria-labelledby="hostels-heading" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="hostels-heading" className="font-display text-subtitle text-ink">
            Hostels
          </h2>
          <p className="max-w-[65ch] text-small text-muted">
            Students choose their hostel from a list grouped like this. The warden&apos;s number is
            shown to the office when a late student doesn&apos;t answer, to students while
            they&apos;re out, and in the email their emergency contact gets when they press Help.
          </p>
        </div>
        {sets.length === 0 ? (
          <p className="text-small text-muted">
            Add a set of rules first: every hostel follows one.
          </p>
        ) : null}
        {sets.map((set) => {
          const inSet = hostels.filter((h) => h.rule_set_id === set.id);
          return (
            <div
              key={set.id}
              role="group"
              aria-labelledby={`hostels-${set.id}`}
              className="flex flex-col gap-1"
            >
              <h3 id={`hostels-${set.id}`} className="mt-4 font-bold text-ink">
                {set.name}{" "}
                <span className="font-normal text-muted">
                  · {inSet.length} {inSet.length === 1 ? "hostel" : "hostels"}
                </span>
              </h3>
              <div className="flex flex-col divide-y divide-line border-y border-line">
                {inSet.map((h) => (
                  <HostelForm key={h.id} hostel={h} sets={sets} />
                ))}
              </div>
              <h4 className="mt-4 text-small font-bold text-muted">
                Add a hostel that follows {set.name}
              </h4>
              <HostelForm sets={sets} group={set.id} />
            </div>
          );
        })}
      </section>

      <section aria-labelledby="holidays-heading" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="holidays-heading" className="font-display text-subtitle text-ink">
            Holidays
          </h2>
          <p className="max-w-[65ch] text-small text-muted">
            On these dates the holiday rules apply instead of the weekday, Saturday or Sunday ones.
          </p>
        </div>
        {upcoming.length ? (
          <ul className="flex flex-col divide-y divide-line border-y border-line">
            {upcoming.map((h) => (
              <HolidayRow key={h.day} holiday={h} />
            ))}
          </ul>
        ) : (
          <p className="text-small text-muted">No upcoming holidays.</p>
        )}
        <NewHolidayForm today={today} />
      </section>
    </div>
  );
}
