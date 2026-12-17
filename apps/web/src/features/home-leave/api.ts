import "server-only";

import { ApiError, callBackend } from "@/lib/backend";
import type { LeaveList } from "@/lib/types";

/** Reads for Server Components. Each call carries the student's own access token. */
export const leaveApi = {
  /**
   * The open leave and the last few closed ones. Null while leave is switched off (the routes
   * are a 404 then); any other failure throws, for the page to say so.
   */
  async mine(token: string): Promise<LeaveList | null> {
    try {
      return await callBackend<LeaveList>("/leave", { token });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  },
};
