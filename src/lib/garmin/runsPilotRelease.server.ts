import type { createRunsPilot } from "../../../tools/garmin-private-worker/runsPilot.mts";

export type PilotDisplay = Readonly<{
  cutoff: number;
  observeUntil: number;
  // A future host binding must transport only this capability, never worker
  // credentials or the admission / withdrawal functions.
  read: ReturnType<typeof createRunsPilot>["read"];
}>;

// Sole build-time binding. Neither the request nor environment can supply it.
const reviewedDisplay: PilotDisplay | undefined = undefined;

export function currentDisplay(display: PilotDisplay | undefined = reviewedDisplay): PilotDisplay | undefined {
  if (!display || typeof display.read !== "function" || !Number.isSafeInteger(display.cutoff) ||
      !Number.isSafeInteger(display.observeUntil) || display.cutoff <= 0 ||
      display.observeUntil <= display.cutoff || display.observeUntil - display.cutoff > 900000 ||
      Date.now() >= display.observeUntil) return;
  return display;
}
