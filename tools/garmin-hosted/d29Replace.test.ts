// @vitest-environment node
import * as firestore from "@google-cloud/firestore";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { outdoorWire } from "../../src/lib/garmin/__tests__/addedKindFixtures";
import { memoryStore } from "../../src/services/__tests__/memoryStore";
import * as backups from "./d29Backup.mts";
import { readBackup, saveBackup } from "./d29Backup.mts";
import { replaceAppleRuns } from "./d29ReplaceWorkflow.mts";

const id = "ABCDFFFF-ABCD-4000-8000-123456789012", uid = "owner", root = "users/" + uid + "/";
const startMs = Date.parse("2026-12-01T14:00:00Z"), stamp = new firestore.Timestamp(1796140800, 123456789);
const parent = { source: "healthkit", sourceName: "Connect", workoutId: id, activityType: "running", displayType: "Run",
  durationSeconds: 1200, isRunLike: true, startDate: firestore.Timestamp.fromMillis(startMs),
  endDate: firestore.Timestamp.fromMillis(startMs + 1200000), syncedAt: stamp };
const target = outdoorWire.workoutId;
const path = root + "healthWorkouts/" + id;
const manual = root + "shoeAssignments/manual", auto = root + "shoeAssignments/automatic";
const pair = root + "dismissedDuplicates/" + id + "_other";
const plan = root + "plans/p", edit = root + "workoutOverrides/";
const entry = { id: "e", matchedWorkoutId: id, completed: true, completedAt: stamp, description: "Steady" };
const evidence = { ownerUid: uid, ownerAccount: "owner@example.invalid", fromDate: "2026-11-30",
  throughDate: "2026-12-01", onlyDate: "2026-12-01" };
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const second = "DBCDFFFF-ABCD-4000-8000-123456789012";
function setup(extra = false) {
  const directory = mkdtempSync(join(tmpdir(), "d29-synthetic-"));
  dirs.push(directory);
  const { docs, inventory } = memoryStore(firestore, uid, [{ id, data: parent },
    ...(extra ? [{ id: second, data: { ...parent, workoutId: second } }] : [])]);
  docs.set(path + "/hrStream/0000", { samples: [{ timestamp: stamp, hr: 120 }] });
  docs.set(path + "/extra/absent/nested/child", { original: null });
  docs.set(pair, { workoutId1: id, workoutId2: "other", dismissedAt: stamp });
  docs.set(root + "performanceFeatures/" + id, { workoutId: id });
  docs.set(root + "performanceState/current", { featureRevisions: [{ workoutId: id }] });
  docs.set(root + "insights/aggregatedStats", { latestWorkoutId: id });
  docs.set(root + "workoutWriteReceipts/r", { result: { workoutId: id } });
  docs.set(root + "workoutDerivedReceipts/d", { workoutId: id });
  docs.set(root + "workoutDerivedReceipts/other", { workoutId: "elsewhere" });
  docs.set(edit + id, { workoutId: id, userId: uid, isExcluded: true, excludedAt: "2026-12-01",
    excludedReason: "test", runTypeOverride: "Long Run", distanceMilesOverride: 3 });
  docs.set(manual, { [id]: null, unrelated: "other" });
  docs.set(auto, { assignments: { [id]: { shoeId: "runner", ruleId: "rule" } }, removedAt: { another: "old" } });
  docs.set(plan, { weeks: [{ entries: [entry] }], untouched: true });
  const control = vi.fn(async () => ({ firstSettled: true, active: null }));
  const ctx = { inventory, evidence, control, directory, log: vi.fn() };
  const publish = async (start = startMs) => {
    const summary = { ...outdoorWire, startMs: start, importedMs: start + 3600_000 };
    expect(await inventory.publishGarmin({ claim: "a".repeat(64), id: "123", startMs: start, summary,
      object: { key: "fixture", generation: "1", sha256: summary.activeGeneration, bytes: 100 } }, () => true, true))
      .toBe("published");
  };
  return { ctx, docs, publish };
}

it("dry lists selected runs, missing miles, dropped overrides and skip totals with zero writes", async () => {
  const { ctx, docs } = setup();
  const before = [...docs];
  await replaceAppleRuns(ctx, "dry");
  expect([...docs]).toStrictEqual(before);
  expect(readdirSync(ctx.directory)).toEqual([]);
  expect(ctx.log).toHaveBeenCalledWith(expect.stringMatching(/2026-12-01.*miles missing.*explicit none.*distance/));
  expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining('"race_linked":0'));
});
it("checks the route collection independently of hasRoute and skips confirmed races", async () => {
  const { ctx, docs } = setup();
  docs.set(path + "/route/0000", { index: 0 });
  await replaceAppleRuns(ctx, "remove");
  expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining('"has_route":1'));
  docs.set(root + "halfMarathonRaces/a", { confirmationHistory: { revisions: { old: { details: { linkedWorkoutId: id } } } } });
  await replaceAppleRuns(ctx, "remove");
  expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining("race_linked 2026-12-01 " + id));
  expect(readdirSync(ctx.directory)).toEqual([]);
});
it("refuses an active sync and malformed or out-of-range evidence", async () => {
  const { ctx, docs } = setup();
  await expect(replaceAppleRuns({ ...ctx, control: async () => ({
    firstSettled: true, active: { id: "sync", until: Date.now() + 60000 },
  }) }, "remove")).rejects.toThrow();
  await expect(replaceAppleRuns({ ...ctx, evidence: { ...evidence, onlyDate: "2026-11-29" } }, "remove")).rejects.toThrow();
  expect(docs.has(path)).toBe(true);
  expect(readdirSync(ctx.directory)).toEqual([]);
});
it("reads back a complete exclusive 0600 backup before the first delete, then restores after interruption", async () => {
  const { ctx, docs } = setup();
  const initial = new Map(docs);
  const remove = ctx.inventory.removeNative;
  let file = "";
  ctx.inventory.removeNative = async (run, current) => {
    file = join(ctx.directory, readdirSync(ctx.directory)[0]);
    const saved = readBackup(file, evidence);
    expect(saved.runs[0]).toStrictEqual(run);
    expect(saved.runs[0].subdocs).toHaveLength(2);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(() => saveBackup(ctx.directory, saved, evidence)).toThrow();
    await remove(run, current);
    throw Error("lost acknowledgement");
  };
  await expect(replaceAppleRuns(ctx, "remove")).rejects.toThrow();
  expect(docs.has(path)).toBe(false);
  expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining("undo"));
  await replaceAppleRuns(ctx, "undo", file);
  await replaceAppleRuns(ctx, "undo", file);
  for (const [key, value] of initial) if (!key.includes("ownerWorkoutControl")) expect(docs.get(key)).toStrictEqual(value);
});
it("round trips all descendants, extra references, pairs and the original override after full removal", async () => {
  const { ctx, docs } = setup();
  const before = new Map(docs);
  const file = await replaceAppleRuns(ctx, "remove");
  for (const key of [path, path + "/hrStream/0000", path + "/extra/absent/nested/child", pair, edit + id,
    root + "performanceFeatures/" + id, root + "performanceState/current", root + "insights/aggregatedStats",
    root + "workoutDerivedReceipts/d", root + "workoutWriteReceipts/r"]) expect(docs.has(key)).toBe(false);
  for (const key of [manual, auto, plan, root + "workoutDerivedReceipts/other"]) expect(docs.get(key)).toEqual(before.get(key));
  await replaceAppleRuns(ctx, "undo", file);
  for (const [key, value] of before) if (!key.includes("ownerWorkoutControl")) expect(docs.get(key)).toStrictEqual(value);
});
it("does not write from a corrupt backup or a backup for another owner", async () => {
  const { ctx, docs } = setup();
  const file = (await replaceAppleRuns(ctx, "remove"))!;
  expect(() => readBackup(file, { ...evidence, ownerUid: "someone" })).toThrow();
  writeFileSync(file, readFileSync(file, "utf8").replace("Connect", "Watch"));
  await expect(replaceAppleRuns(ctx, "undo", file)).rejects.toThrow();
  expect(docs.has(path)).toBe(false);
});

it.each([null, "manual", "automatic"])("moves %s shoe, plan and override intents exactly once", async shoe => {
  const { ctx, docs, publish } = setup();
  docs.set(manual, { unrelated: "other", ...shoe === "automatic" ? {} : { [id]: shoe } });
  const file = (await replaceAppleRuns(ctx, "remove"))!;
  await publish();
  await replaceAppleRuns(ctx, "link", file);
  expect(docs.get(manual)).toEqual({ unrelated: "other", [target]: shoe === "automatic" ? "runner" : shoe });
  expect(docs.get(auto)).toEqual({ assignments: {}, removedAt: { another: "old" } });
  expect(docs.get(plan)).toEqual({ weeks: [{ entries: [{ ...entry, matchedWorkoutId: target }] }], untouched: true });
  expect(docs.get(edit + target)).toMatchObject({ runTypeOverride: "Long Run", isExcluded: true,
    excludedReason: "test", distanceMilesOverride: null, durationSecondsOverride: null });
  expect(readBackup(file, evidence).runs[0].linkedTo).toBe(target);
  const done = [...docs];
  await replaceAppleRuns(ctx, "link", file);
  await replaceAppleRuns(ctx, "undo", file);
  expect([...docs]).toStrictEqual(done);
});
it("reports missing and conflicted copies without overwriting another plan match", async () => {
  const { ctx, docs, publish } = setup();
  const file = (await replaceAppleRuns(ctx, "remove"))!;
  await replaceAppleRuns(ctx, "link", file);
  expect(ctx.log).toHaveBeenCalledWith("missing " + id);
  await publish();
  docs.set(root + "plans/other", { weeks: [{ entries: [{ id: "collision", matchedWorkoutId: target }] }] });
  const before = [...docs];
  await replaceAppleRuns(ctx, "link", file);
  expect([...docs]).toStrictEqual(before);
  expect(readBackup(file, evidence).runs[0].linkedTo).toBeNull();
  expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining("Plan conflict"));
});
it("stops before any delete if even one descendant cannot round trip", async () => {
  const { ctx, docs } = setup();
  docs.set(path + "/extra/unsupported", { bytes: Buffer.from("synthetic") });
  const before = [...docs];
  await expect(replaceAppleRuns(ctx, "remove")).rejects.toThrow();
  expect([...docs]).toStrictEqual(before);
});

it("moves a removedAt marker and retries a partially linked run without repeating completed writes", async () => {
  const { ctx, docs, publish } = setup();
  docs.set(auto, { removedAt: { [id]: "2026-12-01" } });
  const file = (await replaceAppleRuns(ctx, "remove"))!;
  await publish();
  const view = ctx.inventory.view;
  let reads = 0;
  ctx.inventory.view = async () => {
    if (++reads === 2) throw Error("interrupted before checkpoint");
    return view();
  };
  await expect(replaceAppleRuns(ctx, "link", file)).rejects.toThrow();
  expect(readBackup(file, evidence).runs[0].linkedTo).toBeNull();
  expect(docs.get(auto)).toMatchObject({ removedAt: { [target]: "2026-12-01" } });
  const before = [...docs];
  await replaceAppleRuns(ctx, "link", file);
  expect([...docs]).toStrictEqual(before);
  expect(readBackup(file, evidence).runs[0].linkedTo).toBe(target);
});

it("does not link conflicting visible copies to a single publication", async () => {
  const { ctx, docs, publish } = setup(true);
  docs.set(edit + id, { ...docs.get(edit + id), isExcluded: false });
  const file = (await replaceAppleRuns(ctx, "remove"))!;
  await publish();
  await replaceAppleRuns(ctx, "link", file);
  expect(ctx.log).toHaveBeenCalledWith("conflicting_copies " + id + ", " + second);
  expect(docs.has(edit + target)).toBe(false);
});

it("links the visible shoe, drops hidden edits and moves a hidden match in one group checkpoint", async () => {
  const { ctx, docs, publish } = setup(true);
  docs.set(manual, { [id]: null, [second]: "visible" });
  await replaceAppleRuns(ctx, "dry");
  const total = "Total 1 runs | 2 copies | 1 visible | 1 hidden | miles missing";
  expect(ctx.log).toHaveBeenLastCalledWith(total);
  const file = (await replaceAppleRuns(ctx, "remove"))!;
  expect(ctx.log).toHaveBeenCalledWith("2026-12-01 | miles missing | 1 visible | 1 hidden");
  expect(ctx.log).toHaveBeenLastCalledWith(total);
  await publish();
  const checkpoint = vi.spyOn(backups, "checkpoint");
  await replaceAppleRuns(ctx, "link", file);
  expect(checkpoint).toHaveBeenCalledTimes(1);
  expect(readBackup(file, evidence).runs.map(r => r.linkedTo)).toEqual([target, target]);
  expect(docs.get(manual)).toEqual({ [target]: "visible" });
  expect(docs.get(auto)).toEqual({ assignments: {}, removedAt: { another: "old" } });
  expect(docs.has(edit + target)).toBe(false);
  expect(docs.get(plan)).toEqual({ weeks: [{ entries: [{ ...entry, matchedWorkoutId: target }] }], untouched: true });
});
it("replays a failed group checkpoint without repeating any committed writes", async () => {
  const { ctx, docs, publish } = setup(true);
  docs.set(edit + second, { ...docs.get(edit + id), workoutId: second });
  const file = (await replaceAppleRuns(ctx, "remove"))!;
  await publish();
  vi.spyOn(backups, "checkpoint").mockImplementationOnce(() => { throw Error("disk full"); });
  await expect(replaceAppleRuns(ctx, "link", file)).rejects.toThrow("disk full");
  expect(readBackup(file, evidence).runs.map(r => r.linkedTo)).toEqual([null, null]);
  expect(docs.get(edit + target)).toMatchObject({ isExcluded: true, runTypeOverride: "Long Run" });
  const before = [...docs];
  await replaceAppleRuns(ctx, "link", file);
  expect([...docs]).toStrictEqual(before);
  expect(readBackup(file, evidence).runs.map(r => r.linkedTo)).toEqual([target, target]);
});
it("undo restores a partially removed group and the remaining hidden copy still blocks import", async () => {
  const { ctx, docs } = setup(true);
  docs.set(edit + second, { ...docs.get(edit + id), workoutId: second });
  const before = new Map(docs);
  const rows = (await ctx.inventory.view()).rows;
  const remove = ctx.inventory.removeNative;
  ctx.inventory.removeNative = async (run, current) => {
    if (run.workoutId === second) throw Error("interrupted");
    await remove(run, current);
  };
  await expect(replaceAppleRuns(ctx, "remove")).rejects.toThrow("Removal incomplete");
  expect(docs.has(path)).toBe(false);
  expect(await ctx.inventory.recordedAt(startMs)).toBe(true);
  const file = join(ctx.directory, readdirSync(ctx.directory)[0]);
  await replaceAppleRuns(ctx, "undo", file);
  await replaceAppleRuns(ctx, "undo", file);
  expect(new Set((await ctx.inventory.view()).rows)).toStrictEqual(new Set(rows));
  for (const [key, value] of before) if (!key.includes("ownerWorkout")) expect(docs.get(key)).toStrictEqual(value);
});
