import Link from "next/link";
import { formatWeekRange } from "@/utils/dates";
import { activityWeekHref } from "@/utils/reporting/activityWeek";

export function ActivityWeekScope({ week, list }: { week: Date; list: "runs" | "workouts" }) {
  return (
    <div className="space-y-2">
      <p className="font-semibold text-textPrimary">{formatWeekRange(week)}</p>
      <div className="flex flex-wrap gap-x-3 gap-y-2 text-sm text-primary">
        <Link href={activityWeekHref("/dashboard", week)} className="hover:underline">Weekly Dashboard</Link>
        <Link href={`/${list}`} className="hover:underline">Browse all {list}</Link>
      </div>
    </div>
  );
}
