import { qualifyRunKind, type RunKindWire } from "@/utils/garminWorkout";
import { computeMileSplitWindows } from "@/utils/mileSplits";
import { projectComplete } from "@/utils/normalizedWorkoutDetail";
import { normalizeRunKind } from "../fitNormalization";
import { splitHeartRateProof } from "../garminSplitHr.server";

export const splitStart = Date.parse("2026-12-12T15:00:00Z");
function clock(startTime: number, ms: number) {
  const seconds = Math.floor(ms / 1000);
  return { timestamp: startTime + seconds, timestampMs: ms - seconds * 1000 };
}

/** Invented straight route. Its watch laps and session HR deliberately disagree with each app mile. */
export function splitRecording(options: {
  startMs?: number; miles?: number; seconds?: number; stepMs?: number; times?: number[];
  read?: (t: number) => number | undefined; stops?: number[]; paused?: number;
  lastMs?: number; stopMs?: number; rawScale?: number; workoutId?: string;
} = {}) {
  const { startMs = splitStart, miles = 10.01, seconds = 6006, stepMs = 6000, rawScale = 1 } = options;
  const startTime = (startMs - Date.UTC(1989, 11, 31)) / 1000;
  const duration = seconds * 1000;
  const times = options.times ?? Array.from({ length: Math.ceil(duration / stepMs) + 1 }, (_, i) => Math.min(i * stepMs, duration));
  const summary: RunKindWire = {
    schema: 3, workoutId: options.workoutId ?? "230b44e4-1fbc-4785-9603-85ae0df3b500",
    activeGeneration: "a".repeat(64), publicationRevision: 1, startMs,
    importedMs: startMs + duration + 60000, distanceMeters: miles * 1609.344,
    timerSeconds: seconds - (options.paused ?? 0), elapsedSeconds: seconds, avgHeartRate: 101,
    kind: "outdoor_run", route: "verified", distanceSource: "file", structured: false,
    sourceDate: new Date(startMs).toISOString().slice(0, 10), sourceTime: "10:00:00",
  };
  const result = normalizeRunKind({
    manual: false, reportedSessions: 1,
    sessions: [{ sport: 1, startTime, timerSeconds: summary.timerSeconds, elapsedSeconds: seconds,
      avgHeartRate: 101, distanceM: summary.distanceMeters }],
    laps: seconds === 6006 ? Array.from({ length: 11 }, (_, index) => ({
      index, startTime: startTime + index * 546, elapsedSeconds: 546, timerSeconds: 546,
      distanceM: summary.distanceMeters / 11, avgHeartRate: 175 + index,
    })) : [],
    events: (options.stops ?? [0, duration + (options.stopMs ?? 0)]).map((t, i) =>
      ({ ordinal: 30000 + i, ...clock(startTime, t), event: 0, eventType: i % 2 })),
    records: times.map((t, ordinal) => ({
      ordinal, ...clock(startTime, t === duration ? t + (options.lastMs ?? 0) : t),
      positionLat: Math.round(t / duration * rawScale * miles * 2 ** 31 / (3958.8 * Math.PI)),
      positionLong: 0, heartRate: options.read ? options.read(t) : 120 + 3 * Math.floor(t / 600000),
    })),
  }, summary.kind);
  if (result.status !== "mapped") throw Error("Synthetic recording held: " + result.code);
  const { detail } = result;
  const projection = projectComplete(detail, []);
  projection.splitHeartRate = splitHeartRateProof(summary, summary, detail, projection, false);
  const run = qualifyRunKind(summary);
  if (projection.geometry.status !== "available") throw Error("Expected synthetic route");
  const points = projection.geometry.values;
  return { summary, detail, projection, run, points, windows: computeMileSplitWindows(points, run.distanceMiles) };
}
