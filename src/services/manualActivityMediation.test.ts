// @vitest-environment node
import { expect, it, vi } from "vitest";
import { classifyManualDismissals, createManualActivityMediation } from "./manualActivityMediation.server";
import type { Plan } from "@/types/plan";
const id = "manual_f4137838-6438-49da-84ba-90c7de96838a";
const expectedRevision = "2026-12-12T16:00:00.123456789Z";
const cmd = { action: "delete", workoutId: id, expectedRevision } as const;
const req = () => new Request("https://fixture.invalid");
const plan = { id: "p", planType: "workout", weeks: [{ entries: [
  { matchedWorkoutId: id, completed: true, completedAt: "time", notes: "keep" },
  { matchedWorkoutId: "other", completed: true, notes: "keep too" },
] }] } as unknown as Plan;
function fixture(guard: "unrelated" | "protected" | "unknown" = "unrelated", protectedPlanIds: string[] = [], supported = true) {
  const stage = vi.fn();
  const read = vi.fn(async () => ({ guard, supported, revision: expectedRevision, plans: [plan], protectedPlanIds,
    workout: { entrySource: "manual", startDate: new Date("2026-12-12T16:00:00Z") } }));
  const run = createManualActivityMediation({ timeZone: "America/New_York", verifyOwner: async () => ({ ok: true, uid: "owner" }),
    transact: async (uid, work) => { expect(uid).toBe("owner"); return work({ read, stage }); } });
  return { run, read, stage };
}
it("stages manual deletion and releases only the matching session together", async () => {
  const f = fixture();
  expect(await f.run(req(), cmd)).toBe("deleted");
  expect(f.read).toHaveBeenCalledWith(id);
  expect(f.stage).toHaveBeenCalledExactlyOnceWith(id, { workout: null, plans: [expect.objectContaining({ weeks: [{ entries: [
    { completed: false, notes: "keep" }, { matchedWorkoutId: "other", completed: true, notes: "keep too" },
  ] }] })] });
});
it("never stages enrolled, unknown, incomplete or protected association mutation", async () => {
  for (const f of [fixture("protected"), fixture("unknown"), fixture("unrelated", ["p"]), fixture("unrelated", [], false)]) {
    expect(await f.run(req(), cmd)).toBe("blocked");
    expect(f.stage).not.toHaveBeenCalled();
  }
});
it("uses pinned wall time and preserves calculation/field removal on edit", async () => {
  const f = fixture();
  expect(await f.run(req(), { action: "edit", workoutId: id, expectedRevision, input: {
    kind: "outdoor_run", localDate: "2026-12-13", localTime: "11:30", durationSeconds: 1800,
    distanceMiles: 3, avgHeartRate: null, calories: null, notes: null, title: null,
  } })).toBe("updated");
  expect(f.stage).toHaveBeenCalledExactlyOnceWith(id, {
    workout: { merge: expect.objectContaining({ startDate: new Date("2026-12-13T16:30:00Z"),
      endDate: new Date("2026-12-13T17:00:00Z"), avgPaceSecPerMile: 600 }),
      removeFields: expect.arrayContaining(["notes", "trainingLoadV2"]) },
    plans: [expect.objectContaining({ id: "p" })],
  });
});
it("stale expected exact revision never stages a write", async () => {
  const f = fixture();
  expect(await f.run(req(), { ...cmd, expectedRevision: "2026-12-12T16:00:00.123456788Z" })).toBe("blocked");
  expect(f.stage).not.toHaveBeenCalled();
});

it("keeps an ordinary race-linked title edit and preserves an excluded override", async () => {
  const stage = vi.fn();
  const run = createManualActivityMediation({ timeZone: "America/New_York", verifyOwner: async () => ({ ok: true, uid: "owner" }),
    now: () => Date.parse("2026-12-13T00:00:00Z"), transact: async (_, work) => work({
      stage, read: async () => ({ guard: "unrelated", revision: expectedRevision, supported: true, plans: [plan], protectedPlanIds: [],
        workout: { entrySource: "manual", startDate: new Date("2026-12-12T16:00:00Z"),
          durationSeconds: 1800, distanceMiles: 3, activityType: "running" },
        linked: { race: true, performance: false, override: { isExcluded: true, durationSecondsOverride: 1900 },
          manualShoe: true, automaticKeys: ["assignments"], dismissed: ["legacy-" + id] } }),
    }) });
  expect(await run(req(), { action: "edit", workoutId: id, expectedRevision, input: {
    kind: "outdoor_run", localDate: "2026-12-12", localTime: "11:00", durationSeconds: 1800,
    distanceMiles: 3, avgHeartRate: null, calories: null, notes: null, title: "Updated",
  } })).toBe("updated");
  expect(stage).toHaveBeenCalledExactlyOnceWith(id, expect.objectContaining({
    plans: [], cleanup: { override: { clearAt: "2026-12-13T00:00:00.000Z" } },
  }));
});

it("stages ordinary dependent-row deletion in one unit and stops on mixed protected rows", async () => {
  const stage = vi.fn();
  let protectedPlanIds: string[] = [];
  let dismissalProtected = false;
  const run = createManualActivityMediation({ timeZone: "America/New_York", verifyOwner: async () => ({ ok: true, uid: "owner" }),
    transact: async (_, work) => work({ stage, read: async () => ({
      guard: "unrelated", revision: expectedRevision, supported: true, plans: [plan], protectedPlanIds,
      workout: { entrySource: "manual", startDate: new Date("2026-12-12T16:00:00Z") },
      linked: { race: false, performance: false, dismissalProtected, override: { isExcluded: true }, manualShoe: true,
        automaticKeys: ["assignments", "removedAt"], dismissed: ["legacy-" + id] },
    }) }) });
  expect(await run(req(), cmd)).toBe("deleted");
  expect(stage).toHaveBeenCalledExactlyOnceWith(id, expect.objectContaining({ workout: null,
    plans: [expect.objectContaining({ id: "p" })],
    cleanup: { override: "delete", manualShoe: true, automaticKeys: ["assignments", "removedAt"], dismissed: ["legacy-" + id] },
  }));
  stage.mockClear();
  protectedPlanIds = ["p"];
  expect(await run(req(), cmd)).toBe("blocked");
  expect(stage).not.toHaveBeenCalled();
  protectedPlanIds = [];
  dismissalProtected = true;
  expect(await run(req(), cmd)).toBe("blocked");
  expect(stage).not.toHaveBeenCalled();
});

it("never authorizes substring-only or malformed dismissal IDs; mixed protected pairs hold", () => {
  const row = (id: string, a: string, b: string) => ({ id, data: () => ({ workoutId1: a, workoutId2: b }) });
  const pair = (a: string, b: string) => row([a,b].sort().join("_"), a, b);
  const legitimate = pair(id, "ordinary");
  expect(classifyManualDismissals([pair("other", "prefix-" + id), legitimate], id, "enrolled"))
    .toEqual({ ids: [legitimate.id], held: false });
  expect(classifyManualDismissals([legitimate, row("prefix-" + id, "other", "wrong")], id, "enrolled"))
    .toEqual({ ids: [legitimate.id], held: true });
  expect(classifyManualDismissals([legitimate, pair(id, "enrolled")], id, "enrolled"))
    .toEqual({ ids: [legitimate.id], held: true });
});
