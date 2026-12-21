import { Skeleton } from "@/components/ui/Skeleton";

export function PersonalInsightsSkeleton() {
  return <div role="status" aria-busy="true" aria-label="Loading personal insights" className="grid min-w-0 gap-3">
    <Skeleton className="h-9 w-2/3 rounded" />
    <Skeleton className="h-20 rounded-2xl" />
    <div className="grid grid-cols-3 gap-1">{[0,1,2].map(i=><Skeleton key={i} className="h-11 rounded-xl" />)}</div>
    <Skeleton className="h-10 w-1/2 rounded" />
    <div className="grid gap-3 rounded-2xl border border-border bg-card p-4">
      <Skeleton className="h-6 w-2/3 rounded" />
      {[0,1,2,3].map(i=><Skeleton key={i} className="h-10 rounded" />)}
    </div>
    <Skeleton className="h-44 rounded-2xl" />
  </div>;
}
