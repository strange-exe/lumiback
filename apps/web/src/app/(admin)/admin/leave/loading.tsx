import type { ReactNode } from "react";

import { CardBones, Loading, TitleBones } from "@/components/ui/Skeleton";

/** Home leave: title and explanation, then leave cards (two columns on wide screens). */
export default function LeaveLoading(): ReactNode {
  return (
    <Loading>
      <TitleBones lines={3} />
      <CardBones cards={4} grid />
    </Loading>
  );
}
