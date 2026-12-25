import "server-only";

import { callBackend } from "@/lib/backend";
import type { Contacts } from "@/lib/types";

/** Reads for Server Components. Each call carries the student's own access token. */
export const contactsApi = {
  /** Who I can pick when I share, and who can pick me. Both lists newest first. */
  list(token: string): Promise<Contacts> {
    return callBackend<Contacts>("/contacts", { token });
  },
};
