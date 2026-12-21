"use client";

import React from "react";
import { Skeleton } from "@/components/ui/Skeleton";

/** Mirror the loaded summary, next day, recovery and training week. */
function DashboardSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-busy="true" aria-label="Loading dashboard" className="flex flex-col gap-4">
      <div className="flex flex-wrap justify-between gap-2">
        <Skeleton className="h-10 w-56 rounded-xl" />
        <Skeleton className="h-10 w-60 rounded-xl" />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-40 rounded-2xl" />)}
      </div>
      <div className="grid gap-4 lg:grid-cols-[2fr_3fr]">
        <Skeleton className="h-44 rounded-2xl" />
        <Skeleton className="h-44 rounded-2xl" />
      </div>
      <div className="grid gap-2 rounded-2xl border border-border bg-card p-4 lg:grid-cols-7">
        {Array.from({ length: 7 }, (_, i) => <Skeleton key={i} className="h-12 rounded-xl lg:h-36" />)}
      </div>
    </div>
  );
}

export { DashboardSkeleton };
export default DashboardSkeleton;
