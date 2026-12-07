import { NextResponse, type NextRequest } from "next/server";

import { peopleExportQuery } from "@/features/admin/people-roles";
import { visitorIp } from "@/lib/backend";
import { visitorHeaders } from "@/lib/client-ip";
import { BACKEND_URL, INTERNAL_API_SECRET } from "@/lib/config";
import { accessToken } from "@/lib/session";

/**
 * The People list as CSV, with the list's own filters (every page). A GET that changes nothing,
 * so a plain link can point here; the backend checks the staff role and scopes the people to
 * this office, as for the list. When there is no file to give, they go back to People with a
 * note (never a bare text page or a framework error).
 */
export async function GET(request: NextRequest): Promise<Response> {
  const token = await accessToken();
  if (!token) return NextResponse.redirect(new URL("/sign-in", request.url), 303);
  const query = peopleExportQuery(request.nextUrl.searchParams);
  const back = () => {
    const list = new URLSearchParams(request.nextUrl.searchParams);
    list.set("download_error", "1");
    for (const key of [...list.keys()]) {
      if (!["q", "account", "hostel", "role", "download_error"].includes(key)) list.delete(key);
    }
    return NextResponse.redirect(new URL(`/admin/people?${list.toString()}`, request.url), 303);
  };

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
  if (upstream.status === 401) {
    return NextResponse.redirect(new URL("/sign-in", request.url), 303);
  }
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
