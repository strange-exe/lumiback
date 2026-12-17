/**
 * The office's live signals, from the overview every office page's layout reads: counts on the
 * queue tabs, a count in the browser tab's title, and a spoken note when a student presses
 * Help. Pure, so `node --test` can load it.
 */

interface OverviewCounts {
  pending_requests?: number;
  open_escalations?: number;
  corrections?: number;
  open_help?: number;
  pending_leave?: number;
}

export interface Attention {
  help: number;
  escalations: number;
  requests: number;
  corrections: number;
  /** Home leave waiting for a decision (0 while leave is switched off). */
  leave: number;
}

/** null when there is no overview (the API asleep or failing): the office shows no counts. */
export function attentionFrom(overview: OverviewCounts | null): Attention | null {
  if (!overview) return null;
  return {
    help: overview.open_help ?? 0,
    escalations: overview.open_escalations ?? 0,
    requests: overview.pending_requests ?? 0,
    corrections: overview.corrections ?? 0,
    leave: overview.pending_leave ?? 0,
  };
}

/** What waits on a section's page (Help presses are handled on Escalations). */
export function navCount(href: string, counts: Attention | null): number {
  if (!counts) return 0;
  switch (href) {
    case "/admin/requests":
      return counts.requests;
    case "/admin/corrections":
      return counts.corrections;
    case "/admin/leave":
      return counts.leave;
    case "/admin/escalations":
      return counts.help + counts.escalations;
    default:
      return 0;
  }
}

/**
 * What can't wait, for the tab title: Help presses, late follow-ups, today's requests and home
 * leave waiting for a decision.
 */
export function urgentCount(counts: Attention | null): number {
  return counts ? counts.help + counts.escalations + counts.requests + counts.leave : 0;
}

const COUNT_PREFIX = /^\(\d+\) /;

/** "(3) Register", or the plain title when nothing waits. Never stacks. */
export function titleWithCount(title: string, count: number): string {
  const plain = title.replace(COUNT_PREFIX, "");
  return count > 0 ? `(${count}) ${plain}` : plain;
}

/** Said once when more students have pressed Help than at the last look; not on the first. */
export function helpNews(before: number | null, now: number): string {
  if (before === null || now <= before) return "";
  return `${now} ${now === 1 ? "student" : "students"} asked for help`;
}
