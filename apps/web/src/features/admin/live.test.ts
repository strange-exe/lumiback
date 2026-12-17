import assert from "node:assert/strict";
import { test } from "node:test";

import { attentionFrom, helpNews, navCount, titleWithCount, urgentCount } from "./live.ts";

const OVERVIEW = {
  out_now: 4,
  overdue: 1,
  scans_today: 9,
  rejected_today: 0,
  active_gates: 2,
  pending_requests: 3,
  open_escalations: 1,
  corrections: 2,
  open_help: 1,
};

test("each queue's tab carries its own count; Escalations also has Help", () => {
  const counts = attentionFrom(OVERVIEW);
  assert.equal(navCount("/admin/requests", counts), 3);
  assert.equal(navCount("/admin/corrections", counts), 2);
  assert.equal(navCount("/admin/escalations", counts), 2);
  assert.equal(navCount("/admin", counts), 0);
  assert.equal(navCount("/admin/scans", counts), 0);
});

test("no overview (the API asleep or failing): no counts, never a crash", () => {
  const counts = attentionFrom(null);
  assert.equal(counts, null);
  assert.equal(navCount("/admin/escalations", counts), 0);
  assert.equal(urgentCount(counts), 0);
  // Older backends leave the optional counts out.
  assert.equal(
    navCount("/admin/requests", attentionFrom({ ...OVERVIEW, pending_requests: undefined })),
    0,
  );
});

test("the tab title counts what can't wait: help, follow-ups and requests", () => {
  assert.equal(urgentCount(attentionFrom(OVERVIEW)), 5);
  assert.equal(titleWithCount("Register", 5), "(5) Register");
  // Reapplied after every title change, so it never stacks...
  assert.equal(titleWithCount("(5) Register", 2), "(2) Register");
  // ...and nothing waiting leaves the plain title.
  assert.equal(titleWithCount("(2) Register", 0), "Register");
  assert.equal(titleWithCount("Register", 0), "Register");
});

test("home leave waiting for a decision counts on the Leave tab and in the title", () => {
  const counts = attentionFrom({ ...OVERVIEW, pending_leave: 2 });
  assert.equal(navCount("/admin/leave", counts), 2);
  assert.equal(urgentCount(counts), 7);
  // An older backend (or leave switched off) sends none: nothing counted.
  assert.equal(navCount("/admin/leave", attentionFrom(OVERVIEW)), 0);
  assert.equal(urgentCount(attentionFrom(OVERVIEW)), 5);
});

test("a new Help press is announced once; the first look and a drop are not", () => {
  assert.equal(helpNews(null, 2), "");
  assert.equal(helpNews(0, 1), "1 student asked for help");
  assert.equal(helpNews(1, 3), "3 students asked for help");
  assert.equal(helpNews(3, 3), "");
  assert.equal(helpNews(3, 1), "");
});
