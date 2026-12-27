import type { GarminActivityDetail } from "./providerResponses";
import type { SourceLocalStart } from "@/utils/garminWorkout";

export type IdentityResult =
  | { state: "match"; local: SourceLocalStart }
  | { state: "mismatch"; field: "start" | "offset" };

export function consistentZone(local: SourceLocalStart, startMs: number) {
  const { sourceDate, sourceTime, sourceTimeZone } = local;
  if (typeof sourceTimeZone !== "string" || !sourceTimeZone || /^[+-]/.test(sourceTimeZone)) return;
  try {
    const clock = new Intl.DateTimeFormat("sv-SE", {
      timeZone: sourceTimeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    if (clock.format(startMs) === sourceDate + " " + sourceTime) return sourceTimeZone;
  } catch {
    // The source wall clock is still useful without a recognized zone.
  }
}

export function checkActivityIdentity(
  detail: Pick<GarminActivityDetail, "startTimeGMT" | "startTimeLocal" | "timeZone">,
  startMs: number,
): IdentityResult {
  const { startTimeGMT, startTimeLocal, timeZone } = detail;
  // The provider parser validates calendar and clock fields. Date.parse truncates
  // sub-millisecond fractions, which cannot match an integer discovery time.
  const precise = (text: string) => !/[1-9]/.test(text.slice(23));
  if (!precise(startTimeGMT) || Date.parse(startTimeGMT + "Z") !== startMs)
    return { state: "mismatch", field: "start" };
  // Treat both clocks as UTC only to check the offset. Never convert the saved text.
  const offset = (Date.parse(startTimeLocal + "Z") - startMs) / 60_000;
  if (!precise(startTimeLocal) || offset < -720 || offset > 840 || offset % 15 !== 0)
    return { state: "mismatch", field: "offset" };
  const local: SourceLocalStart = { sourceDate: startTimeLocal.slice(0, 10), sourceTime: startTimeLocal.slice(11, 19) };
  const zone = consistentZone({ ...local, sourceTimeZone: timeZone }, startMs);
  if (zone) local.sourceTimeZone = zone;
  return { state: "match", local };
}
