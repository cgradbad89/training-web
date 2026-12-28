// @vitest-environment node
import * as firestore from "@google-cloud/firestore";
import { afterEach, expect, it, vi } from "vitest";
import type { ManualActivityInput } from "@/utils/manualActivity";
import { runBackfillFloor } from "@/lib/garmin/runLimits";
import { cutoff } from "@/lib/garmin/scheduledSync.server";
import { addedKinds, addedWires, outdoorWire, storedParent, virtualWire } from "@/lib/garmin/__tests__/addedKindFixtures";
import { garminParentWorkout, type AddedWire, type GarminWire } from "@/utils/garminWorkout";
import { createManualActivityFirestoreMediation } from "./manualActivityMediation.server";
import { standingOverride } from "./ownerWorkoutOverride.server";
import { memoryStore } from "./__tests__/memoryStore";
import { standingWorkoutWrite } from "./workoutWriteBarrier.server";
import { derivedStorage } from "./workoutDerivedFirestore.server";

const uid = "owner", user = "users/" + uid;
const manual = "manual_f4137838-6438-49da-84ba-90c7de96838a";
const stored = {
  workoutId: manual, source: "manual", entrySource: "manual", sourceName: "Manual Entry", activityType: "pilates",
  displayType: "Pilates", isRunLike: false, durationSeconds: 3600, avgHeartRate: 115, calories: 250,
  startDate: new Date("2026-11-01T14:00:00Z"), endDate: new Date("2026-11-01T15:00:00Z"),
};
const store = () => memoryStore(firestore, uid, [{ id: manual, data: stored }]);
const record = (wire: GarminWire, n: number) => ({
  claim: String(n).repeat(64), id: String(90 + n), startMs: wire.startMs, summary: wire,
  object: { key: "k" + n, generation: "1", sha256: wire.activeGeneration, bytes: 10 },
});
const parentPath = (wire: { workoutId: string }) => user + "/healthWorkouts/" + wire.workoutId;
async function published() {
  const held = store();
  let n = 0;
  for (const wire of [outdoorWire, ...addedKinds.map(kind => addedWires[kind])])
    expect(await held.inventory.publishGarmin(record(wire, ++n), () => true)).toBe("published");
  return held;
}
afterEach(() => vi.restoreAllMocks());

it.each([...addedKinds, "cycling", "hiit"] as const)("publishes %s in the documented shape and loads it back", async kind => {
  const { docs, inventory } = store();
  const wire = addedWires[kind];
  expect(await inventory.publishGarmin(record(wire, 1), () => true)).toBe("published");
  const parent = docs.get(parentPath(wire))!;
  const expected = storedParent(wire);
  expect(Object.keys(parent).sort()).toEqual(Object.keys(expected).sort());
  expect(parent).toMatchObject({ activityType: expected.activityType, displayType: expected.displayType,
    isRunLike: expected.isRunLike, durationSeconds: 1800, avgHeartRate: wire.avgHeartRate, hasRoute: false });
  const { rows } = await inventory.view();
  expect(rows.find(row => row.workoutID === wire.workoutId)).toMatchObject({ kind: "publication", activity: expected.activityType });
  // The same request again reads the receipt and writes nothing new.
  expect(await inventory.publishGarmin(record(wire, 1), () => true)).toBe("published");
  expect((await inventory.view()).rows).toHaveLength(2);
});

it("keeps the outdoor parent exactly as before", async () => {
  const { docs, inventory } = store();
  await inventory.publishGarmin(record(outdoorWire, 1), () => true);
  const parent = docs.get(parentPath(outdoorWire))!;
  expect(Object.keys(parent).sort()).toEqual(Object.keys(storedParent(outdoorWire)).sort());
  expect(parent).toMatchObject({ activityType: "running", displayType: "Run", isRunLike: true });
  expect(parent).not.toHaveProperty("avgHeartRate");
});

it("never stores a zero for a missing heart rate or distance", async () => {
  const { docs, inventory } = store();
  const wire: AddedWire = { ...addedWires.strength };
  delete wire.avgHeartRate;
  await inventory.publishGarmin(record(wire, 1), () => true);
  for (const key of ["avgHeartRate", "distanceMiles", "distanceMeters"])
    expect(docs.get(parentPath(wire))).not.toHaveProperty(key);
  await expect(inventory.view()).resolves.toMatchObject({ reviews: 0 });
});

it("refuses a treadmill run without a distance", async () => {
  const { docs, inventory } = store();
  const wire: AddedWire = { ...addedWires.treadmill_run };
  delete wire.distanceMeters;
  await expect(inventory.publishGarmin(record(wire, 1), () => true)).rejects.toThrow();
  expect(docs.has(parentPath(wire))).toBe(false);
});

it("reports an overlap instead of adding a second record for the same time", async () => {
  const { docs, inventory } = store();
  const startMs = +stored.startDate + 60 * 86_400_000;
  const first: AddedWire = { ...addedWires.pilates, startMs, importedMs: startMs + 7_200_000 };
  const second: AddedWire = { ...addedWires.strength, startMs: startMs + 60_000, importedMs: startMs + 7_200_000 };
  expect(await inventory.publishGarmin(record(first, 1), () => true)).toBe("published");
  expect(await inventory.publishGarmin(record(second, 2), () => true)).toBe("overlap");
  expect(docs.has(parentPath(second))).toBe(false);
});

it("still saves a guarded manual edit and a Garmin exclusion with every kind in the inventory", async () => {
  const { docs, inventory } = await published();
  const input: ManualActivityInput = {
    kind: "pilates", localDate: "2026-11-01", localTime: "09:00", durationSeconds: 3000,
    distanceMiles: null, avgHeartRate: 115, calories: 250, title: "Edited", notes: null,
  };
  const command = { action: "edit" as const, workoutId: manual, input,
    expectedRevision: new Date(1798000000 * 1000).toISOString().slice(0, 19) + ".123456789Z" };
  const request = new Request("https://app.invalid");
  expect(await standingWorkoutWrite(uid, command, request.signal,
    async key => docs.get(user + "/workoutWriteReceipts/" + key) as { key: string; result: string } | undefined,
    async key => {
      const save = await createManualActivityFirestoreMediation(inventory.db, "America/New_York", key,
        async () => ({ ok: true, uid }), undefined, inventory);
      await save(request, command);
    })).toBe("updated");
  expect(docs.get(user + "/healthWorkouts/" + manual)).toMatchObject({ customTitle: "Edited", durationSeconds: 3000 });

  const { workoutId } = addedWires.strength;
  const exclude = { action: "override", workoutId, requestId: crypto.randomUUID(), expected: null,
    data: { isExcluded: true, excludedAt: "2027-01-05T10:00:00Z", excludedReason: null },
  } as unknown as Parameters<typeof standingOverride>[2];
  const { revision } = await standingOverride(inventory, uid, exclude, () => true);
  await standingOverride(inventory, uid, { ...exclude, expected: revision! }, () => true);
  expect(docs.get(user + "/workoutOverrides/" + workoutId)).toMatchObject({ isExcluded: true });
});

it.each([
  ["activity label", { displayType: "Strength" }], ["run flag", { isRunLike: true }],
  ["heart rate", { avgHeartRate: 200 }], ["distance", { distanceMeters: 5, distanceMiles: 5 / 1609.344 }],
])("fails closed when a stored %s no longer matches its summary", async (_name, change) => {
  const { docs, inventory } = await published();
  const path = parentPath(addedWires.strength);
  docs.set(path, { ...docs.get(path), ...change });
  await expect(inventory.view()).rejects.toThrow();
});

it("reads every kind back as an app workout", async () => {
  const { docs } = await published();
  for (const kind of addedKinds) {
    const wire = addedWires[kind];
    expect(garminParentWorkout(wire.workoutId, docs.get(parentPath(wire))!)).toMatchObject({
      workoutId: wire.workoutId, avgHeartRate: wire.avgHeartRate, durationSeconds: 1800 });
  }
});

it("checks half-open Apple, manual and published Garmin intervals without changing the inventory", async () => {
  const apple = "DEADBEEF-ABCD-4000-8000-123456789012";
  const start = new Date("2026-11-02T14:00:00Z"), end = new Date("2026-11-02T15:00:00Z");
  const { docs, inventory, db } = memoryStore(firestore, uid, [
    { id: manual, data: stored },
    { id: apple, data: { workoutId: apple, source: "healthkit", sourceName: "Watch", activityType: "running",
      displayType: "Run", isRunLike: true, durationSeconds: 3600, startDate: start, endDate: end, syncedAt: end } },
  ]);
  await inventory.publishGarmin(record(virtualWire, 5), () => true);
  const before = JSON.stringify([...docs]);
  for (const [from, until] of [[+stored.startDate, +stored.endDate], [+start, +end],
    [virtualWire.startMs, virtualWire.startMs + virtualWire.elapsedSeconds * 1000]]) {
    expect(await inventory.recordedAt(from - 1)).toBe(false);
    expect(await inventory.recordedAt(from)).toBe(true);
    expect(await inventory.recordedAt(until - 1)).toBe(true);
    expect(await inventory.recordedAt(until)).toBe(false);
  }
  expect(db.runTransaction).toHaveBeenLastCalledWith(expect.any(Function), { readOnly: true });
  expect(JSON.stringify([...docs])).toBe(before);
});

it("uses the November floor only for v3 and reloads its verified parent and corrected miles", async () => {
  expect(runBackfillFloor).toBe(Date.parse("2026-11-30T05:00:00Z"));
  const { inventory, docs } = store();
  for (const wire of [outdoorWire, addedWires.treadmill_run]) {
    await expect(inventory.publishGarmin(record({ ...wire, startMs: cutoff - 1 }, 1), () => true)).rejects.toThrow();
  }
  const trail = { ...virtualWire, kind: "trail_run", route: "verified", startMs: runBackfillFloor,
    sourceDate: "2026-11-30", sourceTime: "00:00:00", sourceTimeZone: "America/New_York" } as const;
  await expect(inventory.publishGarmin(record({ ...trail, startMs: runBackfillFloor - 1 }, 2), () => true)).rejects.toThrow();
  expect(await inventory.publishGarmin(record(trail, 2), () => true)).toBe("published");
  expect(docs.get(parentPath(trail))).toMatchObject({ hasRoute: true, distanceMiles: 3, d27Summary: trail });
  expect(await inventory.recordedAt(trail.startMs)).toBe(true);
});

it("loads derived history that contains every kind", async () => {
  const { db, inventory } = await published();
  await inventory.publishGarmin(record(virtualWire, 5), () => true);
  const basis = await derivedStorage(db, () => true, undefined, inventory).read(uid, manual, "badges");
  expect(basis?.history?.rows.map(row => row.activityType).sort())
    .toEqual(["pilates", "pilates", "running", "traditional_strength_training", "treadmill_running", "treadmill_running"]);
});

it("opens the earlier floor for v1 only with all runs enabled, keeping v2 treadmill unchanged", async () => {
  const { inventory } = store();
  await expect(inventory.publishGarmin(record({ ...addedWires.treadmill_run, startMs: runBackfillFloor }, 2),
    () => true, true)).rejects.toThrow();
  expect(await inventory.publishGarmin(record({ ...outdoorWire, startMs: runBackfillFloor }, 1),
    () => true, true)).toBe("published");
});

it.each(["strength", "pilates", "hiit", "cycling"] as const)("accepts early v2 %s only for an enabled, date-bound publication", async kind => {
  const { docs, inventory } = store();
  const wire = { ...addedWires[kind], startMs: runBackfillFloor };
  const early = { ...record(wire, 1), backfillDate: "2026-11-30" };
  for (const invalid of [record(wire, 1), { ...early, backfillDate: "2026-12-01" },
    { ...early, startMs: runBackfillFloor - 1, backfillDate: "2026-11-29", summary: { ...wire, startMs: runBackfillFloor - 1 } }])
    await expect(inventory.publishGarmin(invalid, () => true, true)).rejects.toThrow();
  await expect(inventory.publishGarmin(early, () => true, false)).rejects.toThrow();
  expect(await inventory.publishGarmin(early, () => true, true)).toBe("published");
  await expect(inventory.view()).resolves.toMatchObject({ reviews: 0 });
  const stored = docs.get(parentPath(wire))!;
  expect(stored).not.toHaveProperty("distanceMiles");
  expect(garminParentWorkout(wire.workoutId, stored)).toMatchObject({ isRunLike: false, distanceMeters: null,
    distanceMilesRecorded: false, durationSeconds: 1800 });
});

it.each(["pilates", "hiit", "cycling"] as const)("leaves overlapping Apple %s untouched even after the recorded check", async kind => {
  const id = "DEADBEEF-ABCD-4000-8000-123456789012";
  const startDate = new Date(runBackfillFloor), endDate = new Date(runBackfillFloor + 1800_000);
  const apple = { workoutId: id, source: "healthkit", sourceName: "Connect", activityType: storedParent(addedWires[kind]).activityType,
    displayType: storedParent(addedWires[kind]).displayType,
    isRunLike: false, durationSeconds: 1800, startDate, endDate, syncedAt: endDate };
  const { docs, inventory } = memoryStore(firestore, uid, [{ id, data: apple }]);
  expect(await inventory.recordedAt(runBackfillFloor)).toBe(true);
  const wire = { ...addedWires[kind], startMs: runBackfillFloor };
  expect(await inventory.publishGarmin({ ...record(wire, 2), backfillDate: "2026-11-30" }, () => true, true)).toBe("overlap");
  expect(docs.get(user + "/healthWorkouts/" + id)).toStrictEqual(apple);
  expect(docs.has(parentPath(wire))).toBe(false);
});

it.each(["hiit", "cycling"] as const)("preserves an overlapping manual %s workout", async kind => {
  const wire = addedWires[kind];
  const { activityType, displayType } = storedParent(wire);
  const data = { ...stored, activityType, displayType, startDate: new Date(wire.startMs), endDate: new Date(wire.startMs + 3600_000) };
  const { docs, inventory } = memoryStore(firestore, uid, [{ id: manual, data }]);
  expect(await inventory.publishGarmin(record(wire, 1), () => true)).toBe("overlap");
  expect(docs.get(user + "/healthWorkouts/" + manual)).toStrictEqual(data);
  expect(docs.has(parentPath(wire))).toBe(false);
});
