// @vitest-environment node

import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { RunningPlan, WorkoutPlan } from "@/types/plan";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { matchPlanToActual } from "@/utils/planMatching";
import { computeTrainingLoadV2 } from "@/utils/trainingLoad";
import { matchWorkoutPlanSessions } from "@/utils/workoutPlanMatching";
import { normalizeFitProjection, normalizeFitWorkoutCandidate, serializeNormalizedFitDetail } from "../fitNormalization";
import { fitActivityHold } from "../fitSdkDecoder.mjs";
import { evaluateFitWorkoutCandidateLoad, projectFitWorkoutCandidate } from "../workoutMeasurement";

type Input = Parameters<typeof normalizeFitWorkoutCandidate>[0];
const fitEpoch = Date.UTC(1989, 11, 31);
const localStart = new Date(2040, 0, 2, 23, 55);
const start = (localStart.getTime() - fitEpoch) / 1_000;
const recordDynamics = { cadenceRpm: 86, fractionalCadenceRpm: 0.5,
  stepLengthMm: 1_150, stanceTimeMs: 233, verticalOscillationMm: 81, verticalRatioPct: 7.2 };
const summaryDynamics = { avgCadenceRpm: 90, avgFractionalCadenceRpm: 0.25,
  avgStepLengthMm: 1_200, avgStanceTimeMs: 230, avgVerticalOscillationMm: 85, avgVerticalRatioPct: 7.4 };
const session = { index: 0, sport: 1, subSport: 0, startTime: start, timestamp: start + 1_500,
  timerSeconds: 1_200, elapsedSeconds: 1_500.25, distanceM: 3_218.688, ...summaryDynamics };
const lap = { index: 0, startTime: start, timestamp: start + 320, timerSeconds: 320, elapsedSeconds: 320,
  distanceM: 805, avgHeartRate: 155, ...summaryDynamics };
const base: Input = {
  environment: "outdoor", manual: false, structured: false, reportedSessions: 1, sessions: [session],
  events: [], laps: [], records: [
    { ordinal: 1, timestamp: start, distanceM: 0, positionLat: 1_000, positionLong: -1_000, ...recordDynamics },
    { ordinal: 2, timestamp: start + 1, heartRate: 160 },
    { ordinal: 3, timestamp: start + 29, positionLat: 2_000, positionLong: -2_000, heartRate: 155 },
    { ordinal: 4, timestamp: start + 1_500, timestampMs: 250, distanceM: 3_180 },
  ],
};

function candidate(input: Input) {
  const result = normalizeFitWorkoutCandidate(input);
  if (result.status !== "candidate") throw new Error(result.code);
  return result;
}

const commonPlan = {
  id: "fixture-plan", name: "Plan", startDate: "2040-01-02", status: "active", isActive: true, createdAt: "", updatedAt: "",
} as const;
const monday = { weekIndex: 0, weekday: 1, dayOfWeek: 0 } as const;
const streamTimes = Array.from({ length: 121 }, (_, index) => index * 10);
const timerStart = { ordinal: 1, timestamp: start, event: 0, eventType: 0 };
const timerEnd = { ordinal: 900, timestamp: start + 1_200, event: 0, eventType: 4 };
const unpausedEvents = [timerStart, timerEnd];
const pausedEvents = [timerStart,
  { ordinal: 2, timestamp: start + 600, event: 0, eventType: 1 },
  { ordinal: 3, timestamp: start + 610, event: 0, eventType: 0 },
  timerEnd];

function streamInput({ times = streamTimes, events = unpausedEvents, timerSeconds = 1_200,
  omitHr = false, avgHeartRate }: {
  times?: readonly number[]; events?: Input["events"]; timerSeconds?: number; omitHr?: boolean; avgHeartRate?: number;
} = {}): Input {
  return { ...base, sessions: [{ ...session, timestamp: timerEnd.timestamp, timerSeconds, elapsedSeconds: 1_200, avgHeartRate }],
    records: times.map((offset, index) => ({ ordinal: index + 10, timestamp: start + offset,
      heartRate: omitHr && index === 1 ? undefined : 160 })),
    events };
}

describe("disabled Garmin workout measurement", () => {
  it("preserves the published normalizer's canonical detail for an ordinary outdoor fixture", () => {
    const input = { ...base, sessions: [{ ...session, firstLapIndex: 0, numLaps: 1 }], laps: [lap] };
    const legacy = normalizeFitProjection(input);
    if (legacy.status !== "normalized") throw new Error(legacy.code);
    const converted = candidate(input);
    expect(serializeNormalizedFitDetail(converted.detail)).toBe(serializeNormalizedFitDetail(legacy.detail));
    expect(converted.detail.records[0]).toMatchObject({ cadenceSpm: 173, stepLengthM: 1.15,
      groundContactMs: 233, verticalOscillationCm: 8.1, verticalRatioPct: 7.2 });
    for (const row of [converted.detail.sessions[0], converted.detail.laps[0]]) {
      expect(row).toMatchObject({ cadenceSPM: 180.5, stepLengthM: 1.2,
        groundContactMs: 230, verticalOscillationCm: 8.5, verticalRatioPct: 7.4 });
    }
    expect(converted).not.toHaveProperty("evidence");
    const result = projectFitWorkoutCandidate(converted, "outdoor");
    expect(result.summary).toMatchObject({ startDate: localStart, summaryTimestampMs: localStart.getTime() + 1_500_000,
      endDate: new Date(localStart.getTime() + 1_500_250), durationSeconds: 1_200, elapsedSeconds: 1_500.25, distanceMeters: 3_218.688 });
    expect(result.runMileage).toBe(2);
    expect(result.observations).toMatchObject({
      geometry: { status: "available", values: [{ index: 1 }, { index: 3 }] },
      hrStream: { status: "available", values: [{ hr: 160 }, { hr: 155 }] },
      gpsCoverage: { validCount: 2, eligibleRecordCount: 4 }, hrCoverage: { validCount: 2, eligibleRecordCount: 4 },
      webMileSplits: { status: "unavailable" },
    });
    expect(evaluateFitWorkoutCandidateLoad(converted, 185, 60)).toBeUndefined();
  });

  it("keeps lap, step and interval namespaces independent while the existing matcher grades a tempo plan", () => {
    const structured = candidate({ ...base, workoutSteps: [{ stepIndex: 0, prescribedDuration: { unit: "m", value: 800 } }],
      sessions: [{ ...session, firstLapIndex: 0, numLaps: 1 }],
      laps: [lap] });
    expect(structured.activityClass).toBe("structured-running");
    expect(fitActivityHold(base, session, 1, true)).toMatchObject({ status: "held", reason: "structured-running" });
    const result = projectFitWorkoutCandidate(structured, "structured");
    expect(result.observations).toMatchObject({
      deviceLaps: [{ lapIndex: 0, distanceM: 805, timerSeconds: 320 }],
      deviceWorkoutSteps: [{ stepIndex: 0, prescribedDuration: { unit: "m", value: 800 } }],
      webMileSplits: { status: "unavailable" }, planIntervals: { status: "unavailable" },
    });
    const plan: RunningPlan = { ...commonPlan, planType: "running", weeks: [{ weekNumber: 1, entries: [
      { ...monday, id: "tempo", runType: "outdoor", workoutType: "tempo", distanceMiles: 2 },
      { ...monday, id: "next-day-tempo", weekday: 2, dayOfWeek: 1, runType: "outdoor", workoutType: "tempo", distanceMiles: 2 },
    ] }] };
    const projected = result.runningPlanInput!;
    const matches = matchPlanToActual(plan, [projected]);
    expect(matches.get("tempo")).toMatchObject({ activity: { workoutId: "structured", startDate: localStart }, quality: "full" });
    expect(matches.get("next-day-tempo")).toBeNull();
    const correction: WorkoutOverride = { workoutId: "structured", userId: "fixture", isExcluded: false,
      excludedAt: null, excludedReason: null, updatedAt: "", distanceMilesOverride: 1.5,
      durationSecondsOverride: null, runTypeOverride: null };
    expect(matchPlanToActual(plan, [projected], { structured: correction }).get("tempo"))
      .toMatchObject({ activity: { distanceMiles: 1.5 }, quality: "partial" });
    expect(projected.distanceMiles).toBe(2);
  });

  it("keeps treadmill distance without GPS, missing HR or a made-up moving clock", () => {
    const treadmill = candidate({ ...base, environment: "indoor", records: [], sessions: [{ ...session, subSport: 1 }] });
    expect(fitActivityHold({ ...base, environment: "indoor" }, { ...session, subSport: 1 }, 1, false))
      .toMatchObject({ status: "held", reason: "treadmill" });
    const result = projectFitWorkoutCandidate(treadmill, "treadmill");
    expect(result.summary).toMatchObject({ sourceProvider: "garmin", activityClass: "treadmill", environment: "indoor",
      displayType: "Treadmill Run", durationSeconds: 1_200, elapsedSeconds: 1_500.25 });
    expect(result.runningPlanInput).toMatchObject({ distanceMiles: 2, avgPaceSecPerMile: 600 });
    expect(result.observations).toMatchObject({ geometry: { status: "unavailable" }, hrStream: { status: "unavailable" } });
    expect(result.summary).not.toHaveProperty("movingSeconds");
    expect(result.summary).not.toHaveProperty("calories");
    expect(evaluateFitWorkoutCandidateLoad(treadmill, 185, 60)).toBeUndefined();
  });

  it("routes strength and Pilates to their workout plans and retains their existing V2 activity factors", () => {
    const classes = [{ sport: 10, subSport: 20 }, { sport: 4, subSport: 44 }];
    const candidates = classes.map(({ sport, subSport }) => candidate({ ...base, environment: "indoor",
      sessions: [{ ...session, sport, subSport, avgHeartRate: 160, firstLapIndex: 0, numLaps: 1 }], laps: [lap] }));
    const projections = candidates.map((item, index) => projectFitWorkoutCandidate(item, `class-${index}`));
    for (const [index, projection] of projections.entries()) {
      expect(fitActivityHold(base, classes[index], 1, false)).toMatchObject({ status: "held", reason: candidates[index].activityClass });
      expect(projection.summary).toMatchObject({ isRunLike: false, distanceMeters: session.distanceM });
      expect(projection.runningPlanInput).toBeUndefined();
      expect(projection.runMileage).toBeUndefined();
      expect(projection.observations.geometry).toEqual({ status: "unavailable" });
      const { sessions, records, laps } = candidates[index].detail;
      expect(laps[0]).toMatchObject({ lapIndex: 0, sessionIndex: 0, avgHeartRate: 155, distanceM: 805 });
      expect(records[1]).toHaveProperty("hrBpm", 160);
      expect(records[0]).not.toHaveProperty("cadenceSpm");
      expect(sessions[0]).not.toHaveProperty("cadenceSPM");
      expect(laps[0]).not.toHaveProperty("cadenceSPM");
      for (const row of [records[0], sessions[0], laps[0]]) {
        for (const field of ["stepLengthM", "groundContactMs", "verticalOscillationCm", "verticalRatioPct"]) {
          expect(row).not.toHaveProperty(field);
        }
      }
    }
    const plan: WorkoutPlan = { ...commonPlan, planType: "workout", weeks: [{ weekNumber: 1, entries: [
      { ...monday, id: "strength", type: "workout", category: "strength" },
      { ...monday, id: "pilates", type: "workout", category: "pilates" },
    ] }] };
    expect(matchWorkoutPlanSessions([plan], projections.map(item => item.workoutPlanInput!), new Date(2040, 0, 3))
      .map(item => [item.entryId, item.workout.workoutId])).toEqual([["strength", "class-0"], ["pilates", "class-1"]]);
    expect(candidates.map(item => evaluateFitWorkoutCandidateLoad(item, 185, 60))).toEqual([
      { load: 14, method: "avg-hr-fallback", definition: "training-web.load-v2" },
      { load: 11, method: "avg-hr-fallback", definition: "training-web.load-v2" },
    ]);
  });

  it("keeps a fully observed V2 stream at the gap clamp independent of GPS", () => {
    const dense = candidate(streamInput());
    expect(dense.detail.coverage.gps.availability).toBe("missing");
    expect(evaluateFitWorkoutCandidateLoad(dense, 185, 60)).toMatchObject({ method: "streamed", load: 54 });
  });

  it.each([
    ["verified pause", { events: pausedEvents, timerSeconds: 1_190 }, "resolved"],
    ["unresolved pause state", { events: [] }, "unresolved"],
    ["gap above the V2 clamp", { times: streamTimes.with(1, 11) }, "resolved"],
    ["duplicate sample instant", { times: [0, ...streamTimes] }, "resolved"],
    ["first sample after start", { times: streamTimes.with(0, 1) }, "resolved"],
    ["sample just before start", { times: [-1, ...streamTimes] }, "resolved"],
    ["last sample before end", { times: streamTimes.with(120, 1_199) }, "resolved"],
    ["sample just after end", { times: [...streamTimes, 1_201] }, "resolved"],
    ["one missing HR sample", { omitHr: true }, "resolved"],
  ] as const)("uses only recorded summary HR for %s", (_, bounds, pauseState) => {
    const measured = candidate(streamInput({ ...bounds, avgHeartRate: 160 }));
    expect(measured.detail.coverage.pauseState).toBe(pauseState);
    expect(evaluateFitWorkoutCandidateLoad(measured, 185, 60)).toEqual({
      load: computeTrainingLoadV2(measured.detail.sessions[0].timerSeconds, 160, 185, 60, "running"),
      method: "avg-hr-fallback", definition: "training-web.load-v2",
    });
    expect(evaluateFitWorkoutCandidateLoad(candidate(streamInput(bounds)), 185, 60)).toBeUndefined();
  });

  it("holds nonmonotonic timestamps before producing any load candidate", () => {
    const times = [0, 10, 9, ...streamTimes.slice(1)];
    for (const avgHeartRate of [undefined, 160]) {
      expect(normalizeFitWorkoutCandidate(streamInput({ times, avgHeartRate }))).toEqual({ status: "held", code: "measurements" });
    }
  });

  it("withholds plan mileage when only a distance stream survives", () => {
    const result = projectFitWorkoutCandidate(candidate({ ...base, sessions: [{ ...session, distanceM: undefined }] }), "distance-gap");
    expect(result.summary.distanceMeters).toBeUndefined();
    expect(result.runMileage).toBeUndefined();
    expect(result.runningPlanInput).toBeUndefined();
  });

  it.each([[2, "cycling"], [62, "hiit"]] as const)("keeps sport %i out of running inputs", (sport, kind) => {
    const input = { ...base, sessions: [{ ...session, sport }] };
    const projected = projectFitWorkoutCandidate(candidate(input), "non-run");
    expect(projected.summary).toMatchObject({ activityClass: kind, isRunLike: false });
    expect(projected.summary.distanceMeters).toBe(sport === 2 ? session.distanceM : undefined);
    expect(projected.runMileage).toBeUndefined();
    expect(projected.runningPlanInput).toBeUndefined();
    expect(projected.workoutPlanInput).toBeDefined();
    expect(normalizeFitProjection(input)).toMatchObject({ status: "held", code: "activity" });
  });

  it("holds unverified class, multisession, manual, contradictory and over-budget inputs", () => {
    for (const input of [
      { ...base, environment: "unknown" }, { ...base, reportedSessions: 2 }, { ...base, manual: true },
      { ...base, sessions: [{ ...session, sport: 5 }] }, { ...base, sessions: [{ ...session, subSport: 1 }] },
    ] as const) expect(normalizeFitWorkoutCandidate(input)).toEqual({ status: "held", code: "activity" });
    expect(normalizeFitWorkoutCandidate({ ...base, workoutSteps: [{ stepIndex: 0 }, { stepIndex: 0 }] }))
      .toEqual({ status: "held", code: "measurements" });
    expect(normalizeFitWorkoutCandidate({ ...base, workoutSteps: Array.from({ length: 1_025 }, (_, stepIndex) => ({ stepIndex })) }))
      .toEqual({ status: "held", code: "limit" });
  });

  it("restricts candidate entry points to the offline fixture boundary", () => {
    const candidateNames = new Set(["normalizeFitWorkoutCandidate", "projectFitWorkoutCandidate", "evaluateFitWorkoutCandidateLoad"]);
    const measurementModule = /(?:^|\/)workoutMeasurement(?:\.[cm]?[jt]sx?)?$/;
    const normalizerModule = /(?:^|\/)fitNormalization(?:\.[cm]?[jt]sx?)?$/;
    const definitions = new Set([resolve("src/lib/garmin/fitNormalization.ts"), resolve("src/lib/garmin/workoutMeasurement.ts")]);
    function sources(directory: string): string[] {
      return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const file = join(directory, entry.name);
        if (entry.isDirectory()) return ["__tests__", "node_modules", "dist"].includes(entry.name) ? [] : sources(file);
        return /\.[cm]?[jt]sx?$/.test(file) && !/\.(?:test|spec)\./.test(file) ? [file] : [];
      });
    }
    const callers = new Set<string>();
    const runtimeFiles = ["src", "scripts", "tools"].flatMap(directory => sources(resolve(directory)));
    for (const file of [...runtimeFiles, resolve("next.config.ts")]) {
      if (definitions.has(file)) continue;
      const text = readFileSync(file, "utf8");
      if (!/FitWorkoutCandidate|fitNormalization|workoutMeasurement/.test(text)) continue;
      const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node) {
        if (((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && candidateNames.has(node.text)) ||
          (ts.isStringLiteralLike(node) && measurementModule.test(node.text)) ||
          (ts.isExportDeclaration(node) && (!node.exportClause || ts.isNamespaceExport(node.exportClause)) &&
            node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier) && normalizerModule.test(node.moduleSpecifier.text))) {
          callers.add(file);
        }
        ts.forEachChild(node, visit);
      }
      visit(parsed);
    }
    expect([...callers]).toEqual([]);
  });
});
