import type { ReactNode } from "react";

import { Card } from "@/components/ui/Card";
import { Bone, Loading } from "@/components/ui/Skeleton";

/**
 * History: title, the three counts, then the ledger on its L1 card (a day on the left, its trips
 * on the right), as the page lays them out.
 */
export default function HistoryLoading(): ReactNode {
  return (
    <Loading>
      <Bone className="h-10 w-1/2 rounded-control bg-line" />
      <div className="grid grid-cols-3 divide-x divide-line">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2 px-4 first:pl-0">
            <Bone className="h-10 w-16 rounded-control" />
            <Bone className="h-4 w-20 rounded-control" />
          </div>
        ))}
      </div>
      <Card pad="none" className="px-4 sm:px-6">
        {Array.from({ length: 3 }, (_, day) => (
          <div
            key={day}
            className="grid grid-cols-[5.5rem_1fr] gap-x-4 border-b border-line py-4 last:border-b-0"
          >
            <Bone className="h-4 w-16 rounded-control" />
            <div className="flex flex-col gap-4">
              {Array.from({ length: day === 0 ? 2 : 1 }, (_, trip) => (
                <div key={trip} className="flex flex-col gap-2">
                  <Bone className="h-4 w-1/2 rounded-control" />
                  <Bone className="h-4 w-2/3 rounded-control" />
                  <Bone className="h-4 w-1/3 rounded-control" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </Card>
    </Loading>
  );
}
