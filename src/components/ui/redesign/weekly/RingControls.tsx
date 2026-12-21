"use client";

export type Period = "today" | "week";
export type Display = "total" | "avg";

function Toggle<T extends string>({ label, options, active, change }: {
  label: string; options: [T, string][]; active: T; change: (value: T) => void;
}) {
  return <div role="group" aria-label={label} className="min-w-0">
    <span className="mb-1 block text-xs font-medium text-textSecondary">{label}</span>
    <div className="inline-flex max-w-full flex-wrap gap-1 rounded-xl bg-surface p-1">
      {options.map(([value, text]) => (
        <button key={value} type="button" aria-pressed={active === value} onClick={() => change(value)}
          className={`min-h-9 min-w-0 flex-auto rounded-lg px-2 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 ${active === value
            ? "bg-card text-textPrimary shadow-sm ring-1 ring-border" : "text-textSecondary hover:text-textPrimary"}`}>
          {text}
        </button>
      ))}
    </div>
  </div>;
}

export function RingControls({ period, setPeriod, display, setDisplay, future }: {
  period: Period; setPeriod: (period: Period) => void;
  display: Display; setDisplay: (display: Display) => void; future?: boolean;
}) {
  return <div className="flex flex-wrap gap-x-5 gap-y-2">
    <Toggle<Period> label="Reporting period" active={period} change={setPeriod} options={[["today", "Today"], ["week", "This Week"]]} />
    {period === "week" && !future && <Toggle<Display> label="Presentation" active={display} change={setDisplay}
      options={[["total", "Total"], ["avg", "Daily average"]]} />}
  </div>;
}
