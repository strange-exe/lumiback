import type { ReactNode } from "react";

import { Card } from "@/components/ui/Card";
import { Bone, Loading } from "@/components/ui/Skeleton";

/**
 * Shaped like a page (heading, then content), so the real page replaces it without a jump. The
 * heading sits on the ambient light like a real one; the content is an L1 card, as the pages'
 * own content is (redesign.md section 3).
 */
export default function AppLoading(): ReactNode {
  return (
    <Loading>
      <div className="flex flex-col gap-2">
        <Bone className="h-6 w-24 rounded-control" />
        <Bone className="h-10 w-2/3 max-w-xs rounded-control bg-line" />
      </div>
      <Card className="flex flex-col gap-4">
        <Bone className="h-6 w-1/2 rounded-control" />
        <Bone className="h-4 w-full max-w-xs rounded-control" />
        <Bone className="h-12 rounded-control" />
        <Bone className="h-12 rounded-control" />
      </Card>
    </Loading>
  );
}
