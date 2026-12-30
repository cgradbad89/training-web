"use client";

import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  MIN_BASELINE_RUNS,
  type EfficiencyScoreResult,
} from "@/utils/efficiencyScore";

interface EfficiencyScoreBadgeProps {
  result: EfficiencyScoreResult;
  /** The run's baseline runCount from the caller — used ONLY for the
   *  "building baseline" tooltip messaging (how far off a usable baseline is). */
  baselineRunCount: number;
}

/**
 * Score → color band. 65+ reads as efficient (green), <35 as inefficient
 * (red), everything between neutral (amber).
 *
 * Exported so it can be unit-tested directly. Not part of the component's
 * rendering contract.
 */
export function getScoreBand(score: number): "high" | "mid" | "low" {
  if (score >= 65) return "high";
  if (score < 35) return "low";
  return "mid";
}

// Band → token classes (text + faint tint + border). All three tokens are
// already generated elsewhere in the app, so Tailwind v4 keeps them.
const BAND_CLASSES: Record<"high" | "mid" | "low", string> = {
  high: "text-success bg-success/10 border-success/20",
  mid: "text-warning bg-warning/10 border-warning/20",
  low: "text-danger bg-danger/10 border-danger/20",
};

/** Round a fraction (0.12) to a signed percent string ("+12%", "-8%", "0%"). */
function signedPct(fraction: number): string {
  const pct = Math.round(fraction * 100);
  return `${pct > 0 ? "+" : ""}${pct}%`;
}

// Fixed coordinates are relative to the layout viewport. Pinch zoom and the
// on-screen keyboard can leave only a smaller, offset area visible.
function positionHelp(button: HTMLElement, tip: HTMLElement) {
  const viewport = window.visualViewport;
  const gap = 8;
  const x = viewport?.offsetLeft ?? 0;
  const y = viewport?.offsetTop ?? 0;
  const rail = document.querySelector('aside nav[aria-label="Primary"]')?.closest('aside');
  const bar = document.querySelector('nav[aria-label="Primary"]:not(aside nav)')?.getBoundingClientRect();
  const left = Math.max(x, rail?.getBoundingClientRect().right ?? 0) + gap;
  const right = x + (viewport?.width ?? window.innerWidth) - gap;
  const top = y + gap;
  const bottom = Math.min(y + (viewport?.height ?? window.innerHeight), bar?.height ? bar.top : Infinity) - gap;
  const anchor = button.getBoundingClientRect();
  if (anchor.width && (anchor.bottom <= y || anchor.top >= bottom + gap ||
    anchor.right <= x || anchor.left >= right + gap)) return false;

  const above = anchor.top - gap - top;
  const below = bottom - anchor.bottom - gap;
  const width = right - left;
  const height = Math.max(above, below);
  if (width <= 0 || height <= 0) return false;

  // Keep the original 15rem card where possible. Use more horizontal space
  // in landscape before falling back to an internally scrollable panel.
  const scroll = tip.scrollTop;
  tip.style.maxWidth = width + "px";
  tip.style.width = "";
  tip.style.maxHeight = "";
  if (tip.offsetHeight > height) tip.style.width = width + "px";
  // In short landscape views a full score may fit beside the badge only.
  if (tip.offsetHeight > height) {
    const before = anchor.left - gap - left;
    const after = right - anchor.right - gap;
    const side = Math.max(before, after);
    if (side >= width / 2) {
      tip.style.width = side + "px";
      if (tip.offsetHeight <= bottom - top) {
        tip.style.left = (before > after ? left : anchor.right + gap) + "px";
        tip.style.top = (top + (bottom - top - tip.offsetHeight) / 2) + "px";
        return true;
      }
      tip.style.width = width + "px";
    }
  }
  tip.style.maxHeight = height + "px";
  tip.scrollTop = scroll;
  const center = anchor.left + (anchor.width - tip.offsetWidth) / 2;
  tip.style.left = Math.max(left, Math.min(center, right - tip.offsetWidth)) + "px";
  const placeAbove = above >= below || tip.offsetHeight <= above;
  tip.style.top = (placeAbove ? anchor.top - gap - tip.offsetHeight : anchor.bottom + gap) + "px";
  return true;
}

export function EfficiencyScoreBadge({
  result,
  baselineRunCount,
}: EfficiencyScoreBadgeProps): React.JSX.Element {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const leave = useRef<number | undefined>(undefined);
  const [mode, setMode] = useState<"preview" | "pinned" | null>(null);
  const open = mode !== null;

  const isBuilding = result.status === "building_baseline" || result.score == null;
  const band = isBuilding ? null : getScoreBand(result.score as number);

  const colorClasses = band
    ? BAND_CLASSES[band]
    : "text-textSecondary bg-surface border-border";

  function preview() {
    window.clearTimeout(leave.current);
    setMode(current => current ?? "preview");
  }

  function leavePreview(event: React.PointerEvent) {
    if (event.pointerType === "touch") return;
    // Allow the pointer to cross the gap between the button and its portal.
    leave.current = window.setTimeout(() => {
      if (!trigger.current?.matches(":focus-visible")) {
        setMode(current => current === "preview" ? null : current);
      }
    }, 150);
  }

  useLayoutEffect(() => {
    const button = trigger.current;
    const tip = panel.current;
    if (!open || !button || !tip) return;
    const close = () => setMode(null);
    const update = (event?: Event) => {
      // A scroll within the explanation does not move its anchor.
      if (event?.target !== tip && !positionHelp(button, tip)) close();
    };
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!button.contains(target) && !tip.contains(target)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    update();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      if (!button.getClientRects().length) close();
      else update();
    }) : null;
    observer?.observe(button);
    observer?.observe(tip);
    const events = new AbortController();
    const { signal } = events;
    // The Runs list can have several badges. Retire the previous preview
    // before showing another, even during the pointer transit delay.
    document.dispatchEvent(new Event("efficiency-help-open"));
    document.addEventListener("efficiency-help-open", close, { signal });
    window.visualViewport?.addEventListener("resize", update, { signal });
    window.visualViewport?.addEventListener("scroll", update, { signal });
    window.addEventListener("resize", update, { signal });
    window.addEventListener("scroll", update, { capture: true, signal });
    window.addEventListener("popstate", close, { signal });
    document.addEventListener("pointerdown", outside, { capture: true, signal });
    document.addEventListener("focusin", outside, { signal });
    document.addEventListener("keydown", escape, { signal });
    return () => {
      window.clearTimeout(leave.current);
      observer?.disconnect();
      events.abort();
    };
  }, [open]);

  return (
    <div className="relative inline-block">
      <button
        type="button"
        ref={trigger}
        id={id}
        aria-label="Efficiency score"
        aria-labelledby={`${id} ${id}-value`}
        aria-expanded={open}
        aria-describedby={open ? id + "-help" : undefined}
        onPointerEnter={event => { if (event.pointerType !== "touch") preview(); }}
        onPointerLeave={leavePreview}
        onFocus={preview}
        onBlur={() => setMode(null)}
        onClick={event => {
          event.stopPropagation();
          setMode(current => current === "pinned" ? null : "pinned");
        }}
        onKeyDown={event => {
          const tip = panel.current;
          if (!tip || tip.scrollHeight <= tip.clientHeight) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            tip.scrollTop += event.key === "ArrowDown" ? 40 : -40;
          }
        }}
        className={`inline-flex items-center rounded-lg border px-2 py-1 text-sm font-bold tabular-nums cursor-help select-none leading-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${colorClasses}`}
      >
        <span id={id + "-value"} className={isBuilding ? "text-[11px] font-medium" : undefined}>
          {isBuilding ? "Building baseline" : Math.round(result.score as number)}
        </span>
      </button>

      {open && createPortal(
        <div
          ref={panel}
          id={id + "-help"}
          role="tooltip"
          onPointerEnter={preview}
          onPointerLeave={leavePreview}
          onMouseDown={event => event.preventDefault()}
          onClick={event => event.stopPropagation()}
          className="fixed z-[9999] w-60 overflow-y-auto bg-card border border-border rounded-lg p-[10px] shadow-lg text-left leading-tight [overflow-wrap:anywhere]"
        >
          <p aria-hidden="true" className="font-medium text-textPrimary mb-0.5 text-xs">
            Efficiency
          </p>
          {isBuilding ? (
            <p className="text-[0.6875rem] text-textSecondary">
              Not enough runs yet in the last 60 days ({baselineRunCount} of{" "}
              {MIN_BASELINE_RUNS}).
            </p>
          ) : (
            <div className="space-y-1 text-[0.6875rem] text-textSecondary">
              <div aria-hidden="true" className="flex justify-between gap-2">
                <span>Score</span>
                <span className="shrink-0 tabular-nums text-textPrimary">
                  {Math.round(result.score as number)}
                </span>
              </div>
              {result.percentDeltaVsBaseline != null && (
                <div className="flex justify-between gap-2">
                  <span>
                    vs your 60-day baseline
                    {result.usedRegression ? " (effort-adjusted)" : ""}
                  </span>
                  <span className="shrink-0 tabular-nums text-textPrimary">
                    {signedPct(result.percentDeltaVsBaseline)}
                  </span>
                </div>
              )}
              {result.hrrPct != null && (
                <div className="flex justify-between gap-2">
                  <span>Effort</span>
                  <span className="shrink-0 tabular-nums text-textPrimary">
                    {result.hrrPct}% HRR
                  </span>
                </div>
              )}
              {result.cadenceDeltaVsBaseline != null && (
                <div className="flex justify-between gap-2">
                  <span>Cadence vs baseline</span>
                  <span className="shrink-0 tabular-nums text-textPrimary">
                    {signedPct(result.cadenceDeltaVsBaseline)}
                  </span>
                </div>
              )}
            </div>
          )}
          <p className="text-[0.625rem] text-textSecondary italic mt-1">
            Speed per heartbeat vs your own recent runs at a similar effort level.
          </p>
        </div>,
        document.body
      )}
    </div>
  );
}
