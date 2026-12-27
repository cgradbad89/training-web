// @vitest-environment node
import { Timestamp } from "@google-cloud/firestore";
import { expect, it } from "vitest";
import {
  decodeBackupValue, encodeBackupValue, matchGarminCopy, raceWorkoutIds, skipCause,
  type CandidateRun, type ReplaceEvidence,
} from "./appleRunReplacement";

const evidence: ReplaceEvidence = { ownerUid: "owner", ownerAccount: "owner@example.invalid",
  fromDate: "2026-11-30", throughDate: "2026-12-02", onlyDate: null };
const startMs = Date.parse("2026-11-30T05:00:00Z");
const run: CandidateRun = { workoutId: "a", startMs, endMs: startMs + 600_000,
  sourceName: "Connect", sourceProvider: null, isRunLike: true, hasRoute: false, routePoints: 0 };
const none = new Set<string>();

it.each([
  [{ sourceName: "Apple Watch" }, "other_source"],
  [{ sourceName: "connect" }, "other_source"],
  [{ sourceProvider: "garmin" }, "other_source"],
  [{ entrySource: "manual" }, "other_source"],
  [{ isRunLike: false }, "not_run"],
  [{ hasRoute: true }, "has_route"],
  [{ routePoints: 1 }, "has_route"],
  [{ startMs: startMs - 1 }, "outside_range"],
  [{ startMs: startMs + 3 * 86400000 }, "outside_range"],
] as const)("skips %j as %s", (change, reason) => {
  expect(skipCause({ ...run, ...change }, evidence, none)).toBe(reason);
});

it("includes both Eastern endpoints and a Connect treadmill with the run flag", () => {
  const treadmill = { ...run, activityType: "treadmill_running" };
  expect(skipCause(treadmill, evidence, none)).toBeNull();
  expect(skipCause({ ...run, startMs: startMs + 3 * 86400000 - 1 }, evidence, none)).toBeNull();
});
it("narrows the Eastern range to onlyDate", () => {
  expect(skipCause(run, { ...evidence, onlyDate: "2026-12-01" }, none)).toBe("outside_range");
  expect(skipCause(run, { ...evidence, onlyDate: "2026-11-30" }, none)).toBeNull();
});
it("protects direct race links, superseded confirmations and observations", () => {
  const ids = raceWorkoutIds([{ actualRunId: "a", confirmationHistory: { revisions: {
    old: { details: { linkedWorkoutId: "b" } }, current: { observations: { workout: { workoutId: "c" } } },
  } } }]);
  for (const workoutId of ["a", "b", "c"])
    expect(skipCause({ ...run, workoutId }, evidence, ids)).toBe("race_linked");
});

const copy = { ...run, workoutId: "new", startMs: startMs + 300_000 };
it("matches one overlap exactly five minutes away", () => {
  expect(matchGarminCopy(run, [copy])).toEqual({ state: "matched", workoutId: "new" });
});
it("requires an overlap, excluding touching endpoints", () => {
  expect(matchGarminCopy(run, [])).toEqual({ state: "missing" });
  expect(matchGarminCopy({ startMs, endMs: copy.startMs }, [copy])).toEqual({ state: "missing" });
});
it("rejects two overlapping copies", () => {
  expect(matchGarminCopy(run, [run, copy])).toEqual({ state: "ambiguous" });
});
it("rejects a six-minute start difference despite overlap", () => {
  expect(matchGarminCopy(run, [{ ...copy, startMs: startMs + 360_000 }])).toEqual({ state: "missing" });
});
it("round trips SDK timestamps, nulls and tag-shaped maps through JSON", () => {
  const data = { nested: [{ at: new Timestamp(-2, 123456789), normal: { seconds: 1, nanoseconds: 2 } },
    null, { $appleBackup: [1, 2] }], flag: false };
  const raw = JSON.parse(JSON.stringify(encodeBackupValue(data)));
  expect(decodeBackupValue(raw, (s, ns) => new Timestamp(s, ns))).toStrictEqual(data);
});
it("rejects unsupported values before writing and corrupt instants before restoring", () => {
  for (const v of [new Date(), new Map(), NaN, Infinity, undefined, -0, BigInt(1), new Uint8Array(2), Array(2)])
    expect(() => encodeBackupValue({ nested: [v] })).toThrow();
  expect(() => decodeBackupValue({ $appleBackup: [42, 1e9] })).toThrow();
});
