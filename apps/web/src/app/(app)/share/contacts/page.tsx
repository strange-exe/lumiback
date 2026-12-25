import type { Metadata } from "next";
import type { ReactNode } from "react";

import { contactsApi } from "@/features/contacts/api";
import { ContactsPanel } from "@/features/contacts/components/ContactsPanel";
import { ApiError } from "@/lib/backend";
import { requireUser } from "@/lib/session";
import type { Contacts } from "@/lib/types";

export const metadata: Metadata = { title: "Share contacts" };

export default async function ShareContactsPage(): Promise<ReactNode> {
  const { token } = await requireUser();
  let contacts: Contacts | null = null;
  try {
    contacts = await contactsApi.list(token);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
  }
  return <ContactsPanel initial={contacts} />;
}
