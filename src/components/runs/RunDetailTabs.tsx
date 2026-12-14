"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "performance", label: "Performance" },
  { id: "splits", label: "Splits & Laps" },
  { id: "comparisons", label: "Comparisons" },
] as const;

type RunTab = typeof TABS[number]["id"];

export function RunDetailTabs({ panels }: { panels: Record<RunTab, ReactNode> }) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const prefix = useId();

  function handleKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + TABS.length - 1) % TABS.length; break;
      case "ArrowRight": next = (index + 1) % TABS.length; break;
      case "Home": next = 0; break;
      case "End": next = TABS.length - 1; break;
      default: return;
    }
    event.preventDefault();
    setSelectedIndex(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="min-w-0 space-y-4">
      <div role="tablist" aria-label="Run detail sections"
        className="grid min-w-0 grid-cols-4 gap-1 rounded-xl border border-border bg-card p-1">
        {TABS.map((tab, index) => (
          <button key={tab.id} type="button" role="tab"
            ref={(element) => { tabRefs.current[index] = element; }}
            id={prefix + "-tab-" + tab.id}
            aria-controls={prefix + "-panel-" + tab.id}
            aria-selected={selectedIndex === index}
            tabIndex={selectedIndex === index ? 0 : -1}
            className="min-h-11 min-w-0 rounded-lg px-1 text-xs leading-tight text-textSecondary sm:px-3 sm:text-sm
              aria-selected:bg-primary/10 aria-selected:font-semibold aria-selected:text-primary
              focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            onClick={() => setSelectedIndex(index)}
            onKeyDown={(event) => handleKey(event, index)}>
            {tab.label}
          </button>
        ))}
      </div>
      {TABS.map((tab, index) => (
        <section key={tab.id} role="tabpanel" id={prefix + "-panel-" + tab.id}
          aria-labelledby={prefix + "-tab-" + tab.id} hidden={selectedIndex !== index}
          tabIndex={selectedIndex === index ? 0 : -1} className="min-w-0 space-y-4">
          {selectedIndex === index && panels[tab.id]}
        </section>
      ))}
    </div>
  );
}
