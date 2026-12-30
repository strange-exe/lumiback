import { Phone } from "@phosphor-icons/react/dist/ssr";
import type { ReactNode } from "react";

import { telHref } from "@/features/admin/alerts";
import { formatPhone } from "@/features/admin/format";

/** A person to call, with a tap-to-call link (dials straight from a phone). */
export function Contact({
  label,
  name,
  phone,
}: {
  label: string;
  name?: string | null;
  phone: string | null | undefined;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-small text-muted">{label}</dt>
      <dd className="flex flex-col gap-1">
        {name ? <span className="truncate text-ink">{name}</span> : null}
        {phone ? (
          <a
            href={telHref(phone)}
            className="inline-flex min-h-12 items-center gap-2 self-start font-bold text-accent tabular-nums underline-offset-4 hover:underline"
          >
            <Phone aria-hidden="true" className="size-4" />
            {formatPhone(phone)}
          </a>
        ) : (
          <span className="text-muted">Not given</span>
        )}
      </dd>
    </div>
  );
}
