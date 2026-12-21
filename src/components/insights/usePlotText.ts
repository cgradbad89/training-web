import { useSyncExternalStore } from "react";

// Recharts positions SVG ticks in CSS pixels. Track the root text size so
// the label gutters, tick density and plotting area grow together.
function subscribe(notify: () => void) {
  const root = document.documentElement;
  const observer = new MutationObserver(notify);
  observer.observe(root, { attributes: true, attributeFilter: ["style", "class"] });
  window.addEventListener("resize", notify);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", notify);
  };
}

function fontSize() {
  return Math.max(12, Math.round((parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) * 0.75));
}

export function usePlotText() {
  return useSyncExternalStore(subscribe, fontSize, () => 12);
}
