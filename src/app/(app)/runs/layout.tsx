import type { ReactNode } from "react";
import { PilotRunBoundary } from "@/components/runs/PilotRun";
import { currentDisplay } from "@/lib/garmin/runsPilotRelease.server";

export default function RunsLayout({ children }: { children: ReactNode }) {
  const display = currentDisplay();
  return display ? <PilotRunBoundary until={display.observeUntil}>{children}</PilotRunBoundary> : children;
}
