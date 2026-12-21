"use client";

import { Skeleton } from "@/components/ui/Skeleton";

export function PlanInsightsSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading plan insights" className="min-w-0 space-y-4">
      <div className="flex flex-wrap justify-between gap-3">
        <Skeleton className="w-44 max-w-full h-9 rounded" />
        <Skeleton className="w-64 max-w-full h-10 rounded-lg" />
      </div>
      {["Race", "Plan", "Review"].map((label) => (
        <div key={label} className="space-y-4 bg-card rounded-2xl border border-border p-4">
          <Skeleton className="w-48 max-w-full h-6 rounded" />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map(i => <Skeleton key={i} className="h-14 rounded-lg" />)}
          </div>
          {label === "Plan" && <Skeleton className="h-56 rounded-xl" />}
        </div>
      ))}
    </div>
  );
}
export default PlanInsightsSkeleton;
