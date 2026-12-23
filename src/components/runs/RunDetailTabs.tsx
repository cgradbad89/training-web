"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import s from "@/components/detail/detail.module.css";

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
    <div className={s.tabsWrap}>
      <div role="tablist" aria-label="Run detail sections" className={s.tabList}>
        {TABS.map((tab, index) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            ref={(element) => { tabRefs.current[index] = element; }}
            id={prefix + "-tab-" + tab.id}
            aria-controls={prefix + "-panel-" + tab.id}
            aria-selected={selectedIndex === index}
            tabIndex={selectedIndex === index ? 0 : -1}
            className={s.tabBtn}
            onClick={() => setSelectedIndex(index)}
            onKeyDown={(event) => handleKey(event, index)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {TABS.map((tab, index) => (
        <section
          key={tab.id}
          role="tabpanel"
          id={prefix + "-panel-" + tab.id}
          aria-labelledby={prefix + "-tab-" + tab.id}
          hidden={selectedIndex !== index}
          tabIndex={selectedIndex === index ? 0 : -1}
          className={s.tabPanel}
        >
          {selectedIndex === index && panels[tab.id]}
        </section>
      ))}
    </div>
  );
}
