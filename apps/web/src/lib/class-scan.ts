/**
 * Reads Tailwind class names out of component source, for the grid and type checks
 * (grid.test.ts, type-scale.test.ts; .claude/specs/redesign.md 2.1, 2.2 and section 6, new tests
 * 2 and 3). Pure: the tests read the files. It looks at every string and template literal, so a
 * class built in a constant or a conditional is checked too; words of copy never look like a
 * utility, so they pass through.
 */

/**
 * The files the redesign has moved to the 8-point grid and the type scale so far. The checks run
 * over these during Phases 1 and 2, then over every file once Phase 2 ends.
 */
export const TOUCHED: readonly string[] = [
  "features/account/SolidSurfaces.tsx",
  // Phase 1 exemplar screens.
  "app/page.tsx",
  "app/sign-in/page.tsx",
  "features/auth/components/SignInForm.tsx",
  "app/(app)/home/page.tsx",
  "app/(admin)/admin/(register)/page.tsx",
  // Phase 2, group 1: the AuthShell family.
  "components/ui/AuthShell.tsx",
  "components/ui/SiteFooter.tsx",
  "components/ui/ErrorPanel.tsx",
  "app/register/page.tsx",
  "app/join/page.tsx",
  "app/forgot-password/page.tsx",
  "app/set-password/page.tsx",
  "app/verify/page.tsx",
  "app/not-found.tsx",
  "app/error.tsx",
  "features/auth/components/RegisterForm.tsx",
  "features/auth/components/VerifyForm.tsx",
  "features/auth/components/VerifyHeading.tsx",
  "features/auth/components/ForgotPasswordForm.tsx",
  "features/auth/components/SetPasswordForm.tsx",
  "features/watch/components/JoinForm.tsx",
  // Phase 2, group 1: the public content pages.
  "components/ui/PublicShell.tsx",
  "app/privacy/page.tsx",
  "app/whats-new/page.tsx",
  "app/download/page.tsx",
  "app/g/[code]/page.tsx",
  // Phase 2, group 2: the student pages, their frame and the parts they are built from.
  "components/ui/Card.tsx",
  "app/(app)/layout.tsx",
  "app/(app)/error.tsx",
  "app/(app)/loading.tsx",
  "app/(app)/history/page.tsx",
  "app/(app)/history/loading.tsx",
  "app/(app)/share/page.tsx",
  "app/(app)/share/contacts/page.tsx",
  "app/(app)/board/page.tsx",
  "app/(app)/account/page.tsx",
  "app/(app)/account/password/page.tsx",
  "features/outings/components/HistoryLedger.tsx",
  "features/outings/components/AskCorrection.tsx",
  "features/outings/components/OutView.tsx",
  "features/board/components/BoardPosts.tsx",
  "features/board/components/HomeBoard.tsx",
  "features/share/components/SharePanel.tsx",
  "features/share/components/InviteCode.tsx",
  "features/share/components/ViewerList.tsx",
  "features/share/components/WhoLooked.tsx",
  "features/contacts/components/ContactsPanel.tsx",
  "features/account/OutingDetails.tsx",
  "features/account/SignedInDevices.tsx",
  "features/account/DeviceList.tsx",
  "features/account/DownloadMyData.tsx",
  "features/account/DeleteAccountForm.tsx",
  "features/account/ChangePasswordForm.tsx",
  "features/developer/components/ViewAsBanner.tsx",
];

/** Every class-like token in the file's string and template literals, variants included. */
export function classTokens(source: string): string[] {
  const literals = source.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? [];
  return literals.flatMap((literal) =>
    literal
      .slice(1, -1)
      .replace(/\$\{|\}/g, " ")
      .split(/[\s"']+/)
      .filter(Boolean),
  );
}

/** A token without its variants (`md:`, `hover:`, `has-[:checked]:`) and `!`/`-` prefixes. */
export function utility(token: string): string {
  let depth = 0;
  let last = -1;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === ":" && depth === 0) last = i;
  }
  return token
    .slice(last + 1)
    .replace(/^!/, "")
    .replace(/^-/, "");
}
