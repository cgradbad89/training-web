"use client";

import { useEffect, useId, useRef, useState } from "react";

/** Measure the rendered lines so a short note only gets a control if it wraps. */
export function ExpandablePrescription({ text, label }: { text: string; label: string }) {
  const id = useId();
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const element = paragraph.current;
    if (!element) return;
    const check = () => {
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
      setOverflows(element.scrollHeight > 3 * lineHeight + 1);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);

  return (
    <div className="min-w-0 text-sm text-textPrimary">
      <p ref={paragraph} id={id}
        className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${expanded ? "" : "max-h-[3lh] overflow-hidden"}`}>
        {text}
      </p>
      {overflows && (
        <button type="button" aria-controls={id} aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="min-h-10 rounded text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">
          {expanded ? "Collapse" : "Show full"} prescription<span className="sr-only"> for {label}</span>
        </button>
      )}
    </div>
  );
}
