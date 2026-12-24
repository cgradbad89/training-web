"use client";

import React from "react";

export type InsightsTab = "fitness" | "performance" | "workouts";

const INSIGHTS_TABS: ReadonlyArray<{ value: InsightsTab; label: string }> = [
  { value: "performance", label: "Race Readiness" },
  { value: "fitness", label: "Fitness & Load" },
  { value: "workouts", label: "Workout Trends" },
];

interface InsightsTabsBarProps {
  value: InsightsTab;
  onChange: (tab: InsightsTab) => void;
}

/** Segmented pill-group for the Personal Insights tabs. Mirrors the
 *  HealthTabsBar treatment (same surface pill container + tokens). */
export function InsightsTabsBar({ value, onChange }: InsightsTabsBarProps) {
  return (
    <div role="group" aria-label="Personal Insights views" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,5.25rem),1fr))] gap-1 rounded-xl border border-border bg-card p-1">
      {INSIGHTS_TABS.map((t) => {
        const active = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            onClick={() => onChange(t.value)}
            aria-pressed={active}
            className={`min-h-11 rounded-lg px-1 text-xs sm:text-sm font-semibold transition-colors ${
              active
                ? "bg-primary/10 text-primary"
                : "text-textSecondary hover:text-textPrimary"
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
