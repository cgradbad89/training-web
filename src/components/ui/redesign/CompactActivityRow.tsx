import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/** Leave navigation, focus restoration and activity identity with the parent link or button. */
export function CompactActivityRow({ icon, title, date, source, primary, secondary }: {
  icon: ReactNode;
  title: string;
  date: Date;
  source: ReactNode;
  primary: ReactNode;
  secondary: ReactNode;
}) {
  return (
    <span className="flex w-full flex-wrap items-center gap-2 rounded-xl px-1 py-3 text-left text-sm hover:bg-surface">
      <span className="grid size-8 place-items-center rounded-lg bg-surface" aria-hidden>{icon}</span>
      <span className="min-w-0 flex-[1_1_8rem]">
        <span className="block font-semibold text-textPrimary">{title}</span>
        <span className="text-xs text-textSecondary">
          <time dateTime={date.toISOString()}>{date.toLocaleString("en-US", {
            month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
          })}</time> · {source}
        </span>
      </span>
      <span className="ml-auto text-right tabular-nums">
        <span className="block font-semibold text-textPrimary">{primary}</span>
        <span className="flex flex-wrap justify-end gap-x-2 text-xs text-textSecondary">{secondary}</span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-textSecondary" />
    </span>
  );
}
