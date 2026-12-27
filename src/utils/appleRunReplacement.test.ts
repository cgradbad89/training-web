// @vitest-environment node
import { Timestamp } from "@google-cloud/firestore";
import { expect, it } from "vitest";
import {
  decodeBackupValue, encodeBackupValue, matchGarminCopy, raceWorkoutIds, skipCause,
  groupCopies, isHiddenCopy, planLinks, type RemovedRun, type CandidateRun, type ReplaceEvidence,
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

function removed(workoutId: string, hidden = false): RemovedRun {
  return { workoutId, startMs, endMs: run.endMs, inventoryRow: {}, parent: { distanceMeters: 1609.344, displayType: "Run" },
    override: hidden ? { isExcluded: true } : null, receipts: [], subdocs: [], dismissedPairs: [],
    manualShoe: { present: false, shoeId: null }, automaticShoe: null, planEntries: [], linkedTo: null };
}
const visible = removed("v");
const hidden = Array.from({ length: 7 }, (_, i) => removed("h" + i, true));

it("summarizes one real run with seven hidden copies and chooses the visible one regardless of order", () => {
  const all = [...hidden, visible];
  expect(groupCopies(all)).toEqual([all]);
  expect(planLinks(all, [copy], none)).toEqual({ groups: [
    { target: "new", primary: visible, duplicates: hidden, hiddenOnly: false },
  ], issues: [] });
});
it("keeps distinct recordings on the same day separate and matches a single copy", () => {
  const next = { ...removed("b"), startMs: run.endMs, endMs: run.endMs + 500_000 };
  expect(groupCopies([next, visible])).toEqual([[visible], [next]]);
  expect(planLinks([visible], [copy], none).groups[0]).toMatchObject({ primary: visible, duplicates: [] });
});
it("carries exclude only when every copy is hidden and agrees", () => {
  expect(planLinks(hidden, [copy], none).groups[0]).toMatchObject({ primary: hidden[0], hiddenOnly: true });
  expect(isHiddenCopy({ override: { publicationStatus: "withdrawn", isExcluded: true } })).toBe(false);
});
it("ignores a hidden shoe and type but honors its stored plan", () => {
  const duplicate = { ...hidden[0], override: { isExcluded: true, runTypeOverride: "OTF" },
    manualShoe: { present: true, shoeId: "a" }, planEntries: [{ planId: "p", entryId: "e" }] };
  expect(planLinks([visible, duplicate], [copy], none).groups[0]).toMatchObject({ primary: visible, duplicates: [duplicate] });
  expect(planLinks([{ ...visible, planEntries: [{ planId: "p", entryId: "other" }] }, duplicate],
    [copy], none).issues[0].reason).toBe("conflicting_copies");
});
it("compares effective shoes and types for two visible copies", () => {
  const auto = { ...visible, automaticShoe: { shoeId: "a", ruleId: "rule" } };
  const manual = { ...removed("m"), manualShoe: { present: true, shoeId: "a" }, override: { runTypeOverride: "Run" } };
  expect(planLinks([auto, manual], [copy], none).groups[0].primary).toBe(manual);
});
it("preserves explicit no shoe over an automatic assignment", () => {
  const manual = { ...removed("m"), manualShoe: { present: true, shoeId: null },
    automaticShoe: { shoeId: "a", ruleId: "rule" } };
  expect(planLinks([visible, manual], [copy], none).groups[0].primary).toBe(manual);
});
it.each([false, true])("refuses conflicting shoe or type among peers with hidden=%s", hide => {
  const first = removed("a", hide), second = removed("b", hide);
  for (const change of [{ automaticShoe: { shoeId: "a", ruleId: "r" } },
    { override: { isExcluded: hide, runTypeOverride: "Long Run" } }]) {
    expect(planLinks([first, { ...second, ...change }], [copy], none)).toEqual({
      groups: [], issues: [{ workoutIds: ["a", "b"], reason: "conflicting_copies" }] });
  }
});
it("reports missing, multiple and previously linked targets", () => {
  expect(planLinks([visible], [], none).issues[0].reason).toBe("missing");
  expect(planLinks([visible], [copy, run], none).issues[0].reason).toBe("ambiguous");
  expect(planLinks([visible, hidden[0]], [copy], new Set(["new"])).issues)
    .toEqual([{ workoutIds: ["v", "h0"], reason: "ambiguous" }]);
});
