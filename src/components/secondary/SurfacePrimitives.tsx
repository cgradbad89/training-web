import type { ReactNode } from "react";

/**
 * Presentation-only building blocks shared by the Races, Routes, Shoes, Coach
 * and Settings surfaces (TW-03B-09). They hold no data, state or callbacks of
 * their own, so each page keeps its existing behavior and test contracts.
 */

export const segmentGroupClass = "flex flex-wrap gap-1 rounded-xl border border-border bg-card p-1";
export const segmentButtonClass = "min-h-11 flex-auto rounded-lg px-4 text-sm font-semibold text-textSecondary transition-colors hover:text-textPrimary aria-pressed:bg-primary/10 aria-pressed:text-primary focus-visible:outline-2 focus-visible:outline-primary";
export const primaryButtonClass = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-semibold text-[color:var(--tw-card)] transition-colors hover:bg-primary/90 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
export const secondaryButtonClass = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3 text-sm font-semibold text-textPrimary transition-colors hover:bg-surface disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-primary";
export const iconButtonClass = "inline-flex size-11 items-center justify-center rounded-xl text-textSecondary transition-colors hover:bg-surface hover:text-textPrimary focus-visible:outline-2 focus-visible:outline-primary";
/** Native select with a 44 px target (TW-03B-10). WebKit ignores min-height on
 *  the native menulist, so the control draws its own chevron, as the insights
 *  pages already do, and falls back to the system control in forced colors. */
export const selectClass = "min-h-11 max-w-full appearance-none rounded-lg border border-border bg-card bg-no-repeat pl-3 pr-9 text-textPrimary bg-[image:linear-gradient(45deg,transparent_50%,currentColor_50%),linear-gradient(135deg,currentColor_50%,transparent_50%)] bg-[position:calc(100%-1.05em)_center,calc(100%-0.65em)_center] bg-[size:0.42em_0.42em] forced-colors:appearance-auto forced-colors:bg-none";
export const cardClass = "min-w-0 rounded-2xl border border-border bg-card p-4 sm:p-5";
export const sectionLabelClass = "text-xs font-semibold uppercase tracking-wider text-textSecondary";

export function SurfaceHeader({ title, subtitle, action }: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1 basis-44">
        <h1 className="text-2xl font-bold tracking-tight text-textPrimary sm:text-3xl">{title}</h1>
        {subtitle ? <p className="mt-1 text-sm text-textSecondary">{subtitle}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div> : null}
    </header>
  );
}

/**
 * Card heading row: an optional decorative icon, the heading block and optional
 * actions (TW-03B-10). When the card is narrower than 18rem the heading block
 * moves below the icon and actions instead of shrinking beside them. Because the
 * threshold is in rem, enlarged text reflows the same way. DOM order (icon,
 * heading, actions) and therefore reading and focus order are unchanged.
 */
export function CardHeading({ icon, actions, children }: {
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  if (!icon && !actions) return <div className="min-w-0">{children}</div>;
  return (
    <div className="@container min-w-0">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2">
        {/* The icon is decorative; under 13 rem (320 px at 200 % text) it gives way to the actions. */}
        {icon ? <div className="hidden [grid-area:1/1] @min-[13rem]:block">{icon}</div> : null}
        <div className="min-w-0 [grid-area:2/1/3/4] @min-[18rem]:[grid-area:1/2]">{children}</div>
        {actions ? <div className="-mr-2 -mt-1 flex items-center justify-self-end [grid-area:1/3]">{actions}</div> : null}
      </div>
    </div>
  );
}

const tileColumns = {
  2: "grid-cols-1 @min-[15rem]:grid-cols-2",
  3: "grid-cols-1 @min-[15rem]:grid-cols-2 @min-[20rem]:grid-cols-3",
  4: "grid-cols-1 @min-[15rem]:grid-cols-2 @min-[30rem]:grid-cols-4",
} as const;

/**
 * Tile row sized by its own width in rem (TW-03B-10), so 200 % text gets fewer,
 * wider tiles instead of clipped values or words split into letters.
 */
export function TileGrid({ columns, children }: { columns: keyof typeof tileColumns; children: ReactNode }) {
  return (
    <div className="@container min-w-0">
      <div className={`grid gap-2 ${tileColumns[columns]}`}>{children}</div>
    </div>
  );
}

export type TileTone = "default" | "success" | "warning" | "danger" | "muted";

const toneClass: Record<TileTone, string> = {
  default: "text-textPrimary",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  muted: "text-textSecondary",
};

/** One labelled figure. `sub` carries provenance or qualification text. */
export function Tile({ label, value, sub, tone = "default" }: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  tone?: TileTone;
}) {
  return (
    <div className="min-w-0 rounded-xl bg-surface px-3 py-2.5">
      <div className="text-xs text-textSecondary [overflow-wrap:break-word]">{label}</div>
      <div className={`mt-0.5 text-base font-semibold tabular-nums leading-snug [overflow-wrap:break-word] ${toneClass[tone]}`}>{value}</div>
      {sub ? <div className="mt-0.5 text-xs leading-snug text-textSecondary [overflow-wrap:break-word]">{sub}</div> : null}
    </div>
  );
}

export function Chip({ children, tone = "primary" }: { children: ReactNode; tone?: "primary" | "success" | "neutral" | "warning" | "danger" }) {
  const tones = {
    primary: "bg-primary/10 text-primary",
    success: "bg-success/10 text-success",
    neutral: "bg-surface text-textSecondary",
    warning: "bg-warning/10 text-warning",
    danger: "bg-danger/10 text-danger",
  } as const;
  // max-w-full (TW-03B-10): a long chip such as "Custom (9.32 mi)" wraps inside its row at 200 % text instead of overflowing.
  return <span className={`inline-flex max-w-full shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold [overflow-wrap:break-word] ${tones[tone]}`}>{children}</span>;
}
