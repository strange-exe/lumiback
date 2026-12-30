import type { ReactNode } from "react";

import { Card } from "@/components/ui/Card";

/**
 * The L1 pane an auth page's form (or its result) sits on: the shared Card. Its own file so the
 * client forms that use it don't import AuthShell, whose footer reads the whole changelog.
 */
export function AuthCard({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}): ReactNode {
  return <Card className={className}>{children}</Card>;
}
