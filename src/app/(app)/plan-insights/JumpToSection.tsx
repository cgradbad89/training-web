import { useEffect, useRef } from "react";
import styles from "./plan.module.css";

const destinations = [
  ["overview", "Race overview"],
  ["plan-progress", "Plan progress"],
  ["weekly-mileage", "Weekly mileage"],
  ["sessions-to-review", "Sessions to Review"],
  ["actual-planned", "Actual vs Planned"],
  ["run-types", "Performance by Run Type"],
  ["trends", "Endurance"],
  ["intensity", "Training intensity and load"],
  ["prediction-evidence", "Race prediction evidence"],
];

export function focusSection(id: string) {
  const section = document.getElementById(id);
  if (!section) return;
  const target = section.querySelector<HTMLElement>("h2, h3") ?? section;
  const evidence = section.querySelector<HTMLDetailsElement>('details[data-disclosure="models"]');
  if (evidence) evidence.open = true;
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start", behavior: "instant" });
}

export function JumpToSection({ sections }: { sections: string[] }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const menu = ref.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, []);
  return (
    <details
      className={styles.jump}
      ref={ref}
      onKeyDown={(event) => {
        if (event.key === "Escape" && ref.current?.open) {
          ref.current.open = false;
          ref.current.querySelector("summary")?.focus();
        }
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
    >
      <summary>Jump to section</summary>
      <nav aria-label="Report sections">
        {destinations
          .filter(([id]) => sections.includes(id))
          .map(([id, label]) => (
            <button
              type="button"
              key={id}
              onClick={() => {
                if (ref.current) ref.current.open = false;
                focusSection(id);
              }}
            >
              {label}
            </button>
          ))}
      </nav>
    </details>
  );
}
