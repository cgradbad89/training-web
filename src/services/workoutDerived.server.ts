import { digest, exact, requireR1 } from "@/lib/garmin/routineContracts.server";
import {
  computeBestEfforts,
  withBestEffortsFreshness,
  routeDistanceMeters,
  shouldReplaceBestEfforts,
  parseStoredBestEfforts,
} from "@/utils/bestEfforts";
import {
  computeStreamedTrainingLoad,
  computeTrainingLoadV2,
  resolveMaxHr,
  resolveRestingHr,
  MIN_HRSTREAM_SAMPLES,
} from "@/utils/trainingLoad";
import type { UserSettings } from "@/types/userSettings";
import type { RoutePoint } from "./routes";
import type { HRStreamSample } from "./hrStream";
import { calculateCache } from "./workoutDerivedCalculations.server";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";

type Patch = Record<string, unknown>;
export type DerivedIntent =
  | "bestEfforts"
  | "weather"
  | "weatherIfAbsent"
  | "trainingLoad"
  | "cluster"
  | "overlay"
  | "detail"
  | "badges"
  | "splits";
export type Basis = {
  revision: string;
  settingsRevision: string;
  overrideRevision?: string;
  routeRevision: string;
  sources?: string[][];
  row: Patch;
  splitDocs?: { id: string; [key: string]: unknown }[];
  basisOverride?: boolean;
  history?: { rows: HealthWorkout[]; overrides: Record<string, WorkoutOverride>; version: number };
  settings: UserSettings | null;
  points: RoutePoint[];
  samples: HRStreamSample[];
};
export type DerivedStorage = {
  read(uid: string, id: string, action: DerivedIntent): Promise<Basis | undefined>;
  receipt(uid: string, key: string): Promise<{ hash: string; patch: Patch } | undefined>;
  updateOnce(
    uid: string,
    id: string,
    basis: Basis,
    key: string,
    hash: string,
    patch: Patch,
    signal: AbortSignal,
  ): Promise<void>;
};
const actions: DerivedIntent[] = [
  "bestEfforts",
  "weather",
  "weatherIfAbsent",
  "trainingLoad",
  "cluster",
  "overlay",
  "detail",
  "badges",
  "splits",
];
function derive(b: Basis, intent: DerivedIntent, input: Patch, id: string): Patch {
  const { row, points, samples, settings } = b;
  requireR1(!row.sourceProvider && !row.publicationStatus && !row.activeGeneration && !row.publicationRevision);
  if (intent === "weather" || intent === "weatherIfAbsent") {
    exact(input, "weather");
    const w = input.weather;
    exact(w, "tempF feelsLikeF humidity windMph dewPointF conditionText conditionCode fetchedAt");
    const weather = w as Record<string, unknown>;
    for (const k of ["tempF", "feelsLikeF", "humidity", "windMph", "dewPointF", "conditionCode"]) {
      const n = weather[k];
      requireR1(typeof n === "number" && Number.isFinite(n) && n >= -180 && n <= 300);
    }
    requireR1(
      Number(weather.humidity) >= 0 &&
        Number(weather.humidity) <= 100 &&
        Number(weather.windMph) >= 0 &&
        Number.isInteger(weather.conditionCode) &&
        Number(weather.conditionCode) >= 0 &&
        Number(weather.conditionCode) <= 99 &&
        typeof weather.conditionText === "string" &&
        weather.conditionText.length <= 100 &&
        typeof weather.fetchedAt === "string" &&
        Number.isFinite(Date.parse(weather.fetchedAt)),
    );
    if (intent === "weatherIfAbsent" && row.weather != null) return {};
    return { weather };
  }
  if (row.hasRoute) requireR1(row.routePointCount === undefined || row.routePointCount === points.length);
  if (intent === "trainingLoad") {
    const duration = row.durationSeconds,
      hr = typeof row.avgHeartRate === "number" ? row.avgHeartRate : null;
    requireR1(typeof duration === "number" && duration > 0);
    const max = resolveMaxHr(settings),
      rest = resolveRestingHr(settings),
      type = typeof row.activityType === "string" ? row.activityType : undefined;
    const stream = row.hasRoute
      ? points
      : row.hasHRStream && samples.length >= MIN_HRSTREAM_SAMPLES
        ? samples
        : null;
    const result = stream
      ? computeStreamedTrainingLoad(
          stream.map((x) => ({ timestamp: x.timestamp, hr: x.hr })),
          duration,
          hr,
          max,
          rest,
          type,
          id,
        )
      : { load: computeTrainingLoadV2(duration, hr, max, rest, type), method: "avg-hr-fallback" };
    return {
      trainingLoadV2: result.load,
      trainingLoadMethod: result.method,
      trainingLoadBasisComplete: row.routeComplete !== false,
    };
  }
  if (intent !== "badges" && intent !== "cluster") requireR1(row.hasRoute === true && points.length > 0);
  if (intent === "bestEfforts") {
    const value = withBestEffortsFreshness(
      computeBestEfforts(points),
      row.routeComplete !== false,
      points.length,
      { routeDistanceMeters: routeDistanceMeters(points) },
    );
    const existing = parseStoredBestEfforts(row.bestEfforts);
    return { bestEfforts: shouldReplaceBestEfforts(existing, value) ? value : existing };
  }
  const computed = calculateCache(b, id, intent);
  if (["gapSecPerMile", "gapNetRiseM", "gapAggregateGradeFlat"].some((k) => k in input))
    requireR1(["gapSecPerMile", "gapNetRiseM", "gapAggregateGradeFlat"].every((k) => k in input));
  const allowed =
    intent === "badges"
      ? ["prBadges"]
      : intent === "splits"
        ? ["splits"]
        : intent === "cluster"
          ? ["routeClusterId"]
          : intent === "overlay"
            ? ["overlayChartCache"]
            : [
                "overlayChartCache",
                "gapSecPerMile",
                "gapNetRiseM",
                "gapAggregateGradeFlat",
                "zoneBreakdown",
                "simplifiedPath",
                "routeCacheBasisPointCount",
              ];
  function comparable(k: string) {
    const v = input[k];
    if (k !== "overlayChartCache" && k !== "zoneBreakdown") return v;
    requireR1(v && typeof v === "object" && "computedAt" in v && Number.isSafeInteger(v.computedAt));
    return { ...v, computedAt: (computed[k] as { computedAt: number })?.computedAt };
  }
  requireR1(
    Object.keys(input).length > 0 &&
      Object.keys(input).every(
        (k) =>
          allowed.includes(k) &&
          Object.hasOwn(computed, k) &&
          JSON.stringify(comparable(k)) === JSON.stringify(computed[k as keyof typeof computed]),
      ),
  );
  if ("routeCacheBasisPointCount" in input)
    requireR1(
      input.routeCacheBasisPointCount === points.length &&
        ["zoneBreakdown", "simplifiedPath", "gapSecPerMile"].every((k) => !(k in computed) || k in input),
    );
  return Object.fromEntries(Object.keys(input).map((k) => [k, computed[k]]));
}
export function derivedService(storage: DerivedStorage) {
  return async (
    uid: string,
    command: { workoutId: string; action: DerivedIntent; requestId: string; expected: string | null; data: Patch },
    signal: AbortSignal,
  ) => {
    exact(command, "workoutId action requestId expected data");
    const { workoutId: id, action, requestId, expected, data } = command;
    requireR1(
      /^[\w-]{1,128}$/.test(id) &&
        /^[a-f0-9-]{36}$/.test(requestId) &&
        actions.includes(action) &&
        data &&
        Object.getPrototypeOf(data) === Object.prototype,
    );
    requireR1(/^[\w-]{1,128}$/.test(uid));
    if (["bestEfforts", "trainingLoad"].includes(action)) requireR1(!Object.keys(data).length);
    const hash = digest(command),
      key = digest([uid, requestId]);
    const existing = await storage.receipt(uid, key);
    if (existing) {
      requireR1(hash === existing.hash);
      return { patch: existing.patch };
    }
    const b = await storage.read(uid, id, action);
    requireR1(b && b.revision && b.settingsRevision && b.routeRevision);
    const revision = digest([uid, id, b.revision, b.settingsRevision, b.routeRevision, b.history?.version]);
    if (expected === null) return { revision };
    requireR1(expected === revision);
    const patch = derive(b, action, data, id);
    signal.throwIfAborted();
    await storage.updateOnce(uid, id, b, key, hash, patch, signal);
    const actual = await storage.receipt(uid, key);
    requireR1(actual && actual.hash === hash && digest(actual.patch) === digest(patch));
    return { patch };
  };
}
