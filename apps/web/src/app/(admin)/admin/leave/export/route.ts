import { NextResponse, type NextRequest } from "next/server";

import {
  exportBackPath,
  exportProblemFor,
  exportRangeProblem,
  exportUpstreamPath,
  type ExportProblem,
} from "@/features/admin/export";
import { visitorIp } from "@/lib/backend";
import { visitorHeaders } from "@/lib/client-ip";
import { BACKEND_URL, INTERNAL_API_SECRET } from "@/lib/config";
import { signInPath } from "@/lib/safe-next";
import { accessToken } from "@/lib/session";

/**
 * The leave register as CSV for a date range (on each leave's start day), like the Register's
 * download (app/(admin)/admin/export/route.ts). The backend checks the staff role, the hostel
 * and the range. When there is no file to give, the office goes back to Leave, Past with the
 * reason shown next to the form.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const token = await accessToken();
  if (!token) {
    return NextResponse.redirect(new URL(signInPath("/admin/leave"), request.url), 303);
  }
  const from = request.nextUrl.searchParams.get("from") ?? "";
  const to = request.nextUrl.searchParams.get("to") ?? "";
  const hostel = request.nextUrl.searchParams.get("hostel");
  const back = (problem: ExportProblem) =>
    NextResponse.redirect(
      new URL(exportBackPath(problem, from, to, hostel, "leave"), request.url),
      303,
    );

  const problem = exportRangeProblem(from, to);
  if (problem) return back(problem);

  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}${exportUpstreamPath(from, to, hostel, "leave")}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        ...visitorHeaders(await visitorIp(), INTERNAL_API_SECRET),
      },
      cache: "no-store",
    });
  } catch {
    return back(exportProblemFor(null)); // no answer at all (asleep, restarting, offline)
  }
  if (upstream.status === 401) {
    return NextResponse.redirect(new URL(signInPath("/admin/leave"), request.url), 303);
  }
  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => undefined);
    return back(exportProblemFor(upstream.status));
  }
  return new Response(upstream.body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition":
        upstream.headers.get("content-disposition") ??
        `attachment; filename="home-leave-${from}-to-${to}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
