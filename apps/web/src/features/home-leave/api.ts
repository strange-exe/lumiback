import "server-only";

import { callBackend } from "@/lib/backend";
import type { LeaveList } from "@/lib/types";

/** Reads for Server Components. Each call carries the student's own access token. */
export const leaveApi = {
  /** The open leave and the last few closed ones; a failure throws, for the page to say so. */
  async mine(token: string): Promise<LeaveList> {
    return callBackend<LeaveList>("/leave", { token });
  },
};
