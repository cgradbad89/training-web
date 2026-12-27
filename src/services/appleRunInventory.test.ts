// @vitest-environment node
import * as firestore from "@google-cloud/firestore";
import { afterEach, expect, it, vi } from "vitest";
import { outdoorWire } from "@/lib/garmin/__tests__/addedKindFixtures";
import { ownerOperation } from "@/lib/garmin/__tests__/ownerEmulator";
import { digest } from "@/lib/garmin/routineContracts.server";
import type { RemovedRun } from "@/utils/appleRunReplacement";
import { decision, parseSummaryOperation } from "./nativeWorkoutReceipt.server";
import { memoryStore } from "./__tests__/memoryStore";

const uid = "owner", root = "users/owner/", current = () => true;
const workoutId = "DEADBEEF-ABCD-4000-8000-123456789012";
const startMs = outdoorWire.startMs, endMs = startMs + 600_000;
const parent = { workoutId, source: "healthkit", sourceName: "Connect", activityType: "running",
  displayType: "Run", isRunLike: true, durationSeconds: 600, startDate: firestore.Timestamp.fromMillis(startMs),
  endDate: firestore.Timestamp.fromMillis(endMs), syncedAt: firestore.Timestamp.fromMillis(endMs) };
const parentPath = root + "healthWorkouts/" + workoutId;
const overridePath = root + "workoutOverrides/" + workoutId;
const head = root + "ownerWorkoutControl/d27", page = root + "ownerWorkoutInventoryD27/00";
afterEach(() => vi.restoreAllMocks());

async function setup(withEdits = false) {
  const { docs, inventory } = memoryStore(firestore, uid, [{ id: workoutId, data: parent }]);
  const run: RemovedRun = { workoutId, startMs, endMs, parent, override: null, receipts: [], inventoryRow: {},
    linkedTo: null, subdocs: [], manualShoe: { present: false, shoeId: null }, automaticShoe: null,
    planEntries: [], dismissedPairs: [] };
  if (withEdits) {
    run.override = { userId: uid, workoutId, isExcluded: true, durationSecondsOverride: 900 };
    docs.set(overridePath, run.override);
    const original = parseSummaryOperation(ownerOperation(uid, workoutId, startMs));
    const data = decision(original, { accepted: { generation: 1 } }, 1);
    const id = digest(["native/v1", uid, original.operationID]);
    run.receipts.push({ id, data });
    docs.set(root + "ownerWorkoutReceipts/" + id, data);
    const row = JSON.parse(String(docs.get(page)!.body))[0];
    const body = JSON.stringify([{ ...row, key: id, protectedEndMs: startMs + 900_000 }]);
    docs.set(page, { body });
    const control = JSON.stringify({ ...JSON.parse(String(docs.get(head)!.body)),
      chunks: [digest(body)], decisions: [digest([id, data.checksum])] });
    docs.set(head, { body: control, checksum: digest(control) });
  }
  run.inventoryRow = (await inventory.view()).rows[0];
  return { docs, inventory, run };
}

it.each([true, false])("removes and twice restores the original row, edits and receipts (%s)", async hasEdits => {
  const { inventory, run, docs } = await setup(hasEdits);
  const before = await inventory.view();
  await inventory.removeNative(run, current);
  expect(await inventory.view()).toMatchObject({ rows: [], decisions: [] });
  expect(docs.has(parentPath) || docs.has(overridePath)).toBe(false);
  await inventory.restoreNative(run, current);
  const restored = await inventory.view();
  expect(restored.rows).toEqual(before.rows);
  expect(restored.decisions).toEqual(before.decisions);
  expect(docs.get(parentPath)).toStrictEqual(parent);
  expect(docs.get(overridePath) ?? null).toEqual(run.override);
  await inventory.restoreNative(run, current);
  expect(await inventory.view()).toEqual(restored);
});
it.each(["parent", "override", "receipt", "route", "race", "enrollment"])("rejects a late change to %s", async changed => {
  const { inventory, run, docs } = await setup(true);
  if (changed === "parent") docs.set(parentPath, { ...parent, calories: 12 });
  if (changed === "override") docs.set(overridePath, { ...run.override, isExcluded: false });
  if (changed === "receipt") run.receipts = [];
  if (changed === "route") docs.set(parentPath + "/route/0", { lat: 1 });
  if (changed === "race") docs.set(root + "halfMarathonRaces/r", { actualRunId: workoutId });
  if (changed === "enrollment") docs.set("garminEnrollmentWriteGuards/" + uid, { workoutRef: workoutId });
  await expect(inventory.removeNative(run, current)).rejects.toThrow();
  expect((await inventory.view()).rows).toHaveLength(1);
  expect(docs.has(parentPath)).toBe(true);
});
it("refuses undo when a Garmin publication overlaps only the original duration extension", async () => {
  const { inventory, run } = await setup(true);
  await inventory.removeNative(run, current);
  const wire = { ...outdoorWire, startMs: endMs + 1 };
  await inventory.publishGarmin({ claim: "f".repeat(64), id: "7", startMs: wire.startMs, summary: wire,
    object: { key: "fixture", generation: "1", sha256: wire.activeGeneration, bytes: 10 } }, current);
  await expect(inventory.restoreNative(run, current)).rejects.toThrow();
  expect((await inventory.view()).rows[0].kind).toBe("publication");
});
it("keeps a granted lease and the current-authority guard", async () => {
  const { inventory, run } = await setup();
  await expect(inventory.removeNative(run, () => false)).rejects.toThrow();
  await inventory.lease((await inventory.view()).version, Date.now() + 15000, current);
  await expect(inventory.removeNative(run, current)).rejects.toThrow();
  expect((await inventory.view()).rows).toHaveLength(1);
});
