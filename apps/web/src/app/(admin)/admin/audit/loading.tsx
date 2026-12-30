import type { ReactNode } from "react";

import { Bone, Loading, RowBones, TitleBones } from "@/components/ui/Skeleton";

/** Audit log: title, the filter row, then the list of changes. */
export default function AuditLoading(): ReactNode {
  return (
    <Loading>
      <TitleBones />
      <div className="flex flex-wrap items-end gap-4">
        <Bone className="h-12 w-3xs max-w-full rounded-control" />
        <Bone className="h-12 w-32 rounded-control" />
        <Bone className="h-12 w-32 rounded-control" />
        <Bone className="h-12 w-32 rounded-control" />
      </div>
      <RowBones rows={8} />
    </Loading>
  );
}
