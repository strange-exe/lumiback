import { NextResponse, type NextRequest } from "next/server";

import { peopleExportQuery, peopleListPath } from "@/features/admin/people-roles";
import { visitorIp } from "@/lib/backend";
import { visitorHeaders } from "@/lib/client-ip";
import { BACKEND_URL, INTERNAL_API_SECRET } from "@/lib/config";
import { signInPath } from "@/lib/safe-next";
import { accessToken } from "@/lib/session";

/**
 * The People list as CSV, with the list's own filters (every page). A GET that changes nothing,
 * so a plain link can point here; the backend checks the staff role and scopes the people to
 * this office, as for the list. When there is no file to give, they go back to People with a
 * note (never a bare text page or a framework error).
 */
export async function GET(request: NextRequest): Promise<Response> {
  const params = request.nextUrl.searchParams;
  // Signed out on the way: sign-in returns to this People list, filters and all.
  const signIn = () =>
    NextResponse.redirect(new URL(signInPath(peopleListPath(params)), request.url), 303);
  const token = await accessToken();
  if (!token) return signIn();
  const query = peopleExportQuery(params);
  const back = () =>
    NextResponse.redirect(
      new URL(peopleListPath(params, { download_error: "1" }), request.url),
      303,
    );

  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}/admin/students.csv?${query.toString()}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        ...visitorHeaders(await visitorIp(), INTERNAL_API_SECRET),
      },
      cache: "no-store",
    });
  } catch {
    return back(); // no answer at all (asleep, restarting, offline)
  }
  if (upstream.status === 401) return signIn();
  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => undefined);
    return back();
  }
  return new Response(upstream.body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition":
        upstream.headers.get("content-disposition") ?? 'attachment; filename="people.csv"',
      "Cache-Control": "no-store",
    },
  });
}
