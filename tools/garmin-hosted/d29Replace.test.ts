// @vitest-environment node
import * as firestore from "@google-cloud/firestore";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { digest } from "../../src/lib/garmin/routineContracts.server";
import { outdoorWire } from "../../src/lib/garmin/__tests__/addedKindFixtures";
import { memoryStore } from "../../src/services/__tests__/memoryStore";
import * as backups from "./d29Backup.mts";
import { readBackup, saveBackup } from "./d29Backup.mts";
import { readRecovery } from "./d29Recovery.mts";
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
const key = { shoeId: "runner", ruleId: "rule" };
const rule = { id: key.ruleId, shoeId: key.shoeId, isEnabled: true, scope: "outdoor" };
const shoePath = root + "shoes/runner";
const shoeDoc = { isRetired: false, autoAssignRules: [rule] };
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const second = "DBCDFFFF-ABCD-4000-8000-123456789012";
function setup(extra: boolean | string[] = false) {
  const siblings = Array.isArray(extra) ? extra : extra ? [second] : [];
  const directory = mkdtempSync(join(tmpdir(), "d29-synthetic-"));
  dirs.push(directory);
  const { docs, inventory } = memoryStore(firestore, uid, [{ id, data: parent },
    ...siblings.map(workoutId => ({ id: workoutId, data: { ...parent, workoutId } }))]);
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
  docs.set(shoePath, shoeDoc);
  const control = vi.fn(async () => ({ firstSettled: true, active: null, waiting: 0, retryable: 0, nextDate: null }));
  const ctx = { inventory, evidence, control, directory, log: vi.fn() };
  const publish = async (start = startMs) => {
    const summary = { ...outdoorWire, startMs: start, importedMs: start + 3600_000 };
    expect(await inventory.publishGarmin({ claim: "a".repeat(64), id: "123", startMs: start, summary,
      object: { key: "fixture", generation: "1", sha256: summary.activeGeneration, bytes: 100 } }, () => true, true))
      .toBe("published");
  };
  return { ctx, docs, publish };
}

type Context = ReturnType<typeof setup>["ctx"];
async function review(ctx: Context) {
  const file = (await replaceAppleRuns(ctx, "prepare"))!;
  const code = await replaceAppleRuns(ctx, "verify", file);
  return { file, confirmation: "--confirm-remove=" + code };
}
async function removeApproved(ctx: Context) {
  const { file, confirmation } = await review(ctx);
  return replaceAppleRuns(ctx, "remove", file, confirmation);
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
  await replaceAppleRuns(ctx, "dry");
  expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining('"has_route":1'));
  docs.set(root + "halfMarathonRaces/a", { confirmationHistory: { revisions: { old: { details: { linkedWorkoutId: id } } } } });
  await replaceAppleRuns(ctx, "dry");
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
    file = join(ctx.directory, readdirSync(ctx.directory).find(f => f.startsWith("apple-replace-"))!);
    const saved = readBackup(file, evidence);
    expect(saved.runs[0]).toStrictEqual(run);
    expect(saved.runs[0].subdocs).toHaveLength(2);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(() => saveBackup(ctx.directory, saved, evidence)).toThrow();
    await remove(run, current);
    throw Error("lost acknowledgement");
  };
  await expect(removeApproved(ctx)).rejects.toThrow();
  expect(docs.has(path)).toBe(false);
  expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining("undo"));
  await replaceAppleRuns(ctx, "undo", file);
  await replaceAppleRuns(ctx, "undo", file);
  for (const [key, value] of initial) if (!key.includes("ownerWorkoutControl")) expect(docs.get(key)).toStrictEqual(value);
});
it("round trips all descendants, extra references, pairs and the original override after full removal", async () => {
  const { ctx, docs } = setup();
  const before = new Map(docs);
  const file = await removeApproved(ctx);
  for (const key of [path, path + "/hrStream/0000", path + "/extra/absent/nested/child", pair, edit + id,
    root + "performanceFeatures/" + id, root + "performanceState/current", root + "insights/aggregatedStats",
    root + "workoutDerivedReceipts/d", root + "workoutWriteReceipts/r"]) expect(docs.has(key)).toBe(false);
  for (const key of [manual, auto, plan, root + "workoutDerivedReceipts/other"]) expect(docs.get(key)).toEqual(before.get(key));
  await replaceAppleRuns(ctx, "undo", file);
  for (const [key, value] of before) if (!key.includes("ownerWorkoutControl")) expect(docs.get(key)).toStrictEqual(value);
});
it("does not write from a corrupt backup or a backup for another owner", async () => {
  const { ctx, docs } = setup();
  const file = (await removeApproved(ctx))!;
  expect(() => readBackup(file, { ...evidence, ownerUid: "someone" })).toThrow();
  writeFileSync(file, readFileSync(file, "utf8").replace("Connect", "Watch"));
  await expect(replaceAppleRuns(ctx, "undo", file)).rejects.toThrow();
  expect(docs.has(path)).toBe(false);
});

it.each([null, "manual", "automatic"])("moves %s shoe, plan and override intents exactly once", async shoe => {
  const { ctx, docs, publish } = setup();
  docs.set(manual, { unrelated: "other", ...shoe === "automatic" ? {} : { [id]: shoe } });
  if (shoe === "automatic") docs.set(edit + id, { ...docs.get(edit + id), isExcluded: false });
  const file = (await removeApproved(ctx))!;
  await publish();
  await replaceAppleRuns(ctx, "link", file);
  expect(docs.get(manual)).toEqual({ unrelated: "other", ...shoe === "automatic" ? {} : { [target]: shoe } });
  expect(docs.get(auto)).toEqual({ assignments: shoe === "automatic" ? { [target]: key } : {}, removedAt: { another: "old" } });
  expect(docs.get(plan)).toEqual({ weeks: [{ entries: [{ ...entry, matchedWorkoutId: target }] }], untouched: true });
  expect(docs.get(edit + target)).toMatchObject({ runTypeOverride: "Long Run", isExcluded: shoe !== "automatic",
    distanceMilesOverride: null, durationSecondsOverride: null });
  expect(readBackup(file, evidence).runs[0].linkedTo).toBe(target);
  const done = [...docs];
  await replaceAppleRuns(ctx, "link", file);
  await replaceAppleRuns(ctx, "undo", file);
  expect([...docs]).toStrictEqual(done);
});
it("reports missing and conflicted copies without overwriting another plan match", async () => {
  const { ctx, docs, publish } = setup();
  const file = (await removeApproved(ctx))!;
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
  await expect(removeApproved(ctx)).rejects.toThrow();
  expect([...docs]).toStrictEqual(before);
});

it("moves a removedAt marker and retries a partially linked run without repeating completed writes", async () => {
  const { ctx, docs, publish } = setup();
  docs.set(auto, { removedAt: { [id]: "2026-12-01" } });
  const file = (await removeApproved(ctx))!;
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
  const { ctx, docs } = setup(true);
  docs.set(edit + id, { ...docs.get(edit + id), isExcluded: false });
  await expect(removeApproved(ctx)).rejects.toThrow();
  expect(docs.has(path)).toBe(true);
  expect(ctx.log).toHaveBeenCalledWith("conflicting_copies " + id + ", " + second);
  expect(docs.has(edit + target)).toBe(false);
});

it("links the visible shoe, drops hidden edits and moves a hidden match in one group checkpoint", async () => {
  const { ctx, docs, publish } = setup(true);
  docs.set(manual, { [id]: null, [second]: "visible" });
  await replaceAppleRuns(ctx, "dry");
  const total = "Total 1 runs | 2 copies | 1 visible | 1 hidden | miles missing";
  expect(ctx.log).toHaveBeenLastCalledWith(total);
  const file = (await removeApproved(ctx))!;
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
  docs.set(manual, { [id]: null, [second]: null });
  docs.set(edit + second, { ...docs.get(edit + id), workoutId: second });
  const file = (await removeApproved(ctx))!;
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
  docs.set(manual, { [id]: null, [second]: null });
  docs.set(edit + second, { ...docs.get(edit + id), workoutId: second });
  const before = new Map(docs);
  const rows = (await ctx.inventory.view()).rows;
  const remove = ctx.inventory.removeNative;
  ctx.inventory.removeNative = async (run, current) => {
    if (run.workoutId === second) throw Error("interrupted");
    await remove(run, current);
  };
  await expect(removeApproved(ctx)).rejects.toThrow("Removal incomplete");
  expect(docs.has(path)).toBe(false);
  expect(await ctx.inventory.recordedAt(startMs)).toBe(true);
  const file = join(ctx.directory, readdirSync(ctx.directory).find(f => f.startsWith("apple-replace-"))!);
  await replaceAppleRuns(ctx, "undo", file);
  await replaceAppleRuns(ctx, "undo", file);
  expect(new Set((await ctx.inventory.view()).rows)).toStrictEqual(new Set(rows));
  for (const [key, value] of before) if (!key.includes("ownerWorkout")) expect(docs.get(key)).toStrictEqual(value);
});

it("separates private preparation, exclusive verification and exact-scope removal", async () => {
  const { ctx, docs } = setup();
  const before = [...docs];
  const file = (await replaceAppleRuns(ctx, "prepare"))!;
  const bytes = readFileSync(file);
  expect(statSync(ctx.directory).mode & 0o777).toBe(0o700);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readdirSync(ctx.directory)).toHaveLength(1);
  expect([...docs]).toStrictEqual(before);
  const code = await replaceAppleRuns(ctx, "verify", file);
  expect(statSync(file + ".verified").mode & 0o777).toBe(0o600);
  await expect(replaceAppleRuns(ctx, "verify", file)).rejects.toThrow();
  expect([...docs]).toStrictEqual(before);
  const op = (await replaceAppleRuns(ctx, "remove", file, "--confirm-remove=" + code))!;
  expect(op).not.toBe(file);
  const { record } = readRecovery(file, evidence);
  expect(record.selection.runs).toStrictEqual(readBackup(op, evidence).runs);
  expect(record.selection.runs[0].planEntries[0]).toMatchObject({ original: entry });
  expect(docs.has(path)).toBe(false);
  expect(readFileSync(file)).toEqual(bytes);
});

it.each(["missing", "truncated", "damaged", "unsupported", "permissions", "owner", "date", "scope"])(
  "rejects %s recovery evidence before issuing a receipt", async problem => {
    const { ctx, docs } = setup();
    const remove = vi.spyOn(ctx.inventory, "removeNative");
    const file = (await replaceAppleRuns(ctx, "prepare"))!;
    const bytes = readFileSync(file, "utf8");
    const { body } = JSON.parse(bytes);
    const scope = { ...evidence };
    if (problem === "missing") rmSync(file);
    if (problem === "truncated") writeFileSync(file, bytes.slice(0, -10));
    if (problem === "damaged") writeFileSync(file, bytes.replace("Connect", "Changed"));
    if (problem === "unsupported") {
      body.schema = "apple-run-recovery/v2";
      writeFileSync(file, JSON.stringify({ body, checksum: digest(body) }) + "\n");
    }
    if (problem === "permissions") chmodSync(file, 0o644);
    if (problem === "owner") scope.ownerAccount = "different@example.invalid";
    if (problem === "date") scope.onlyDate = "2026-11-30";
    if (problem === "scope") scope.onlyDate = null;
    await expect(replaceAppleRuns({ ...ctx, evidence: scope }, "verify", file)).rejects.toThrow();
    expect(readdirSync(ctx.directory).every(name => !name.endsWith(".verified"))).toBe(true);
    expect(remove).not.toHaveBeenCalled();
    expect(docs.has(path)).toBe(true);
  });

it.each(["bare", "unverified", "expired", "wrong confirmation", "no confirmation", "other artifact"])(
  "requires independent owner confirmation (%s)", async problem => {
    const { ctx } = setup();
    const remove = vi.spyOn(ctx.inventory, "removeNative");
    const { file, confirmation } = await review(ctx);
    const other = (await replaceAppleRuns(ctx, "prepare"))!;
    if (problem === "other artifact") await replaceAppleRuns(ctx, "verify", other);
    if (problem === "expired") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 900_001);
    const input = problem === "bare" ? undefined : ["unverified", "other artifact"].includes(problem) ? other : file;
    await expect(replaceAppleRuns(ctx, "remove", input, problem === "no confirmation" ? undefined :
      problem === "wrong confirmation" ? "yes" : confirmation)).rejects.toThrow();
    expect(remove).not.toHaveBeenCalled();
  });

it.each(["added copy", "removed copy", "child", "missing child", "shoe", "plan", "inventory", "receipt",
  "owner guard", "race", "lease", "queued after scan", "retry", "revision"])(
  "rechecks %s after approval without dispatching a delete", async problem => {
    const initial = setup(problem !== "added copy");
    const { file, confirmation } = await review(initial.ctx);
    const { ctx, docs } = problem === "added copy" || problem === "removed copy"
      ? setup(problem === "added copy") : initial;
    const remove = vi.spyOn(ctx.inventory, "removeNative");
    if (problem === "child") docs.set(path + "/hrStream/0000", { changed: true });
    if (problem === "missing child") docs.delete(path + "/extra/absent/nested/child");
    if (problem === "shoe") docs.set(manual, { [id]: "different" });
    if (problem === "plan") docs.set(plan, { weeks: [{ entries: [{ ...entry, completed: false }] }] });
    if (problem === "receipt") docs.delete(root + "workoutDerivedReceipts/d");
    if (problem === "owner guard") docs.set("garminEnrollmentWriteGuards/" + uid, { workoutRef: id });
    if (problem === "race") docs.set(root + "halfMarathonRaces/r", { actualRunId: id });
    if (problem === "queued after scan" || problem === "retry")
      ctx.control.mockResolvedValue({ ...await ctx.control(), [problem === "retry" ? "retryable" : "waiting"]: 1 });
    if (problem === "inventory" || problem === "lease") {
      const state = await ctx.inventory.view();
      vi.spyOn(ctx.inventory, "view").mockResolvedValue({ ...state, ...problem === "lease"
        ? { lease: Date.now() + 60000 } : { version: state.version + 1 } });
    }
    if (problem === "revision") {
      const tx = vi.mocked(ctx.inventory.db.runTransaction).getMockImplementation()!;
      vi.spyOn(ctx.inventory.db, "runTransaction").mockImplementation((fn, options) => tx(async transaction => {
        const result = await fn(transaction);
        if (Array.isArray(result)) for (const row of result) {
          if (row.id === id && row.updateTime) row.updateTime.nanoseconds++;
        }
        return result;
      }, options));
    }
    const before = [...docs];
    await expect(replaceAppleRuns(ctx, "remove", file, confirmation)).rejects.toThrow();
    if (problem === "revision") expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining(path));
    expect(remove).not.toHaveBeenCalled();
    expect([...docs]).toStrictEqual(before);
  });

it("reports missing records during verification", async () => {
  const { ctx, docs } = setup();
  const file = (await replaceAppleRuns(ctx, "prepare"))!;
  docs.delete(pair);
  await expect(replaceAppleRuns(ctx, "verify", file)).rejects.toThrow();
  expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining(pair));
});

it("detects late dependency drift even after the operational file was flushed", async () => {
  const { ctx, docs } = setup();
  const remove = vi.spyOn(ctx.inventory, "removeNative");
  ctx.log.mockImplementation(line => {
    if (line.startsWith("Verified backup")) docs.delete(plan);
  });
  await expect(removeApproved(ctx)).rejects.toThrow();
  expect(remove).not.toHaveBeenCalled();
});

it.each(["changed", "retired", "disabled", "scope", "priority", "manual", "marker", "rule", "target race"])(
  "holds %s conflict without a partial plan or shoe transfer", async problem => {
    const { ctx, docs, publish } = setup();
    docs.delete(manual);
    docs.delete(edit + id);
    if (problem === "scope") docs.set(shoePath, { ...shoeDoc, autoAssignRules: [{ ...rule, minDistance: 6 }] });
    const file = (await removeApproved(ctx))!;
    await publish();
    if (problem === "retired") docs.set(shoePath, { ...shoeDoc, isRetired: true });
    if (problem === "changed") docs.set(shoePath, { ...shoeDoc, autoAssignRules: [{ ...rule, minDistance: 1 }] });
    if (problem === "disabled") docs.set(shoePath, { ...shoeDoc, autoAssignRules: [{ ...rule, isEnabled: false }] });
    if (problem === "priority") docs.set(shoePath, { ...shoeDoc, autoAssignRules: [rule, { ...rule, id: "preferred", minDistance: 1 }] });
    if (problem === "manual") docs.set(manual, { [target]: "runner" });
    if (problem === "marker") docs.set(auto, { ...docs.get(auto), removedAt: { [target]: "2026-12-01" } });
    if (problem === "rule") docs.set(auto, { assignments: { [id]: key, [target]: { ...key, ruleId: "other" } } });
    if (problem === "target race") docs.set(root + "halfMarathonRaces/r", { linkedWorkoutId: target });
    const before = [...docs];
    await expect(replaceAppleRuns(ctx, "link", file)).rejects.toThrow();
    expect([...docs]).toStrictEqual(before);
    expect(readBackup(file, evidence).runs[0].linkedTo).toBeNull();
  });

it("accepts an identical automatic destination and ignores a withdrawn exclusion", async () => {
  const { ctx, docs, publish } = setup();
  docs.delete(manual);
  docs.set(edit + id, { ...docs.get(edit + id), publicationStatus: "withdrawn" });
  const file = (await removeApproved(ctx))!;
  await publish();
  docs.set(auto, { assignments: { [id]: key, [target]: key, unrelated: key } });
  await replaceAppleRuns(ctx, "link", file);
  expect(docs.get(auto)?.assignments).toEqual({ [target]: key, unrelated: key });
  expect(docs.has(manual)).toBe(false);
  expect(docs.has(edit + target)).toBe(false);
});

it("keeps an unassigned run unassigned after an aborted metadata transaction and retry", async () => {
  const { ctx, docs, publish } = setup();
  docs.delete(manual);
  docs.delete(auto);
  const file = (await removeApproved(ctx))!;
  await publish();
  const tx = vi.mocked(ctx.inventory.db.runTransaction).getMockImplementation()!;
  let abort = true;
  vi.spyOn(ctx.inventory.db, "runTransaction").mockImplementation((fn, options) => tx(async transaction => {
    const result = await fn(transaction);
    if (result === true && abort) { abort = false; throw Error("transaction aborted"); }
    return result;
  }, options));
  await expect(replaceAppleRuns(ctx, "link", file)).rejects.toThrow("transaction aborted");
  expect(docs.get(plan)?.weeks).toEqual([{ entries: [entry] }]);
  await replaceAppleRuns(ctx, "link", file);
  expect(docs.has(manual) || docs.has(auto)).toBe(false);
  expect(readBackup(file, evidence).runs[0].linkedTo).toBe(target);
});

it.each(["reservation", "publication"])("blocks restoration across an overlapping %s", async kind => {
  const { ctx, docs, publish } = setup();
  const file = await removeApproved(ctx);
  if (kind === "publication") await publish();
  else await ctx.inventory.reserve({ workoutID: target, key: "a".repeat(64), binding: "b".repeat(64),
    startMs, endMs: startMs + 60000 }, () => true);
  const before = [...docs];
  await expect(replaceAppleRuns(ctx, "undo", file)).rejects.toThrow();
  expect([...docs]).toStrictEqual(before);
  expect(docs.has(path)).toBe(false);
});

it("restores a legacy v1 file with entry ids only, then repeats as a no-op", async () => {
  const { ctx, docs } = setup();
  const file = (await removeApproved(ctx))!;
  const legacy = readBackup(file, evidence);
  legacy.runs[0].planEntries = [{ entryId: entry.id, planId: "p" }];
  legacy.createdAt = "2026-12-02T00:00:00.000Z";
  const saved = saveBackup(ctx.directory, legacy, evidence);
  await replaceAppleRuns(ctx, "undo", saved);
  expect(docs.get(path)).toStrictEqual(parent);
  const restored = [...docs];
  await replaceAppleRuns(ctx, "undo", saved);
  expect([...docs]).toStrictEqual(restored);
});

it.each(["missing rule", "marker with assignment", "invalid assignment", "bad marker"])(
  "holds malformed automatic state before creating recovery (%s)", async problem => {
    const { ctx, docs } = setup();
    docs.delete(manual);
    docs.delete(edit + id);
    if (problem === "missing rule") docs.delete(shoePath);
    if (problem === "marker with assignment") docs.set(auto, { assignments: { [id]: key }, removedAt: { [id]: "2026-01-01" } });
    if (problem === "invalid assignment") docs.set(auto, { assignments: { [id]: null } });
    if (problem === "bad marker") docs.set(auto, { removedAt: { [id]: "" } });
    await expect(replaceAppleRuns(ctx, "prepare")).rejects.toThrow();
    expect(readdirSync(ctx.directory)).toEqual([]);
    expect(docs.has(path)).toBe(true);
  });

it("prevents removal after incomplete verification or an insecure directory", async () => {
  const { ctx, docs } = setup();
  const { file, confirmation } = await review(ctx);
  const verification = file + ".verified";
  const bytes = readFileSync(verification);
  writeFileSync(verification, bytes.subarray(0, 50));
  await expect(replaceAppleRuns(ctx, "remove", file, confirmation)).rejects.toThrow();
  writeFileSync(verification, bytes);
  chmodSync(ctx.directory, 0o755);
  await expect(replaceAppleRuns(ctx, "remove", file, confirmation)).rejects.toThrow();
  expect(docs.has(path)).toBe(true);
});

it("keeps the independent automatic rule and full pre-link selection after a checkpoint", async () => {
  const { ctx, docs, publish } = setup();
  docs.delete(manual);
  docs.delete(edit + id);
  const { file, confirmation } = await review(ctx);
  const bytes = readFileSync(file);
  const op = (await replaceAppleRuns(ctx, "remove", file, confirmation))!;
  await publish();
  await replaceAppleRuns(ctx, "link", op);
  expect(readFileSync(file)).toEqual(bytes);
  expect(readRecovery(file, evidence).record.selection.runs[0]).toMatchObject({
    sourceRule: rule, linkedTo: null, automaticShoe: key, planEntries: [{ original: entry }],
  });
  expect(readBackup(op, evidence).runs[0].linkedTo).toBe(target);
});

it("holds a wholly excluded automatic group before removal", async () => {
  const { ctx, docs } = setup(true);
  docs.delete(manual);
  docs.set(auto, { assignments: { [id]: key, [second]: key } });
  docs.set(edit + second, { ...docs.get(edit + id), workoutId: second });
  const remove = vi.spyOn(ctx.inventory, "removeNative");
  await expect(removeApproved(ctx)).rejects.toThrow();
  expect(remove).not.toHaveBeenCalled();
  expect(readdirSync(ctx.directory)).toEqual([]);
});

// Try every possible position of the one visible record in a duplicate group.
const duplicateOrders = [2, 3, 4, 5, 7, 8].flatMap(size =>
  Array.from({ length: size }, (_, index) => ({ size, index })));

it.each(duplicateOrders)("keeps visible copy $index last among $size automatic assignments", async ({ size, index }) => {
  const ids = Array.from({ length: size }, (_, i) => i ? "B" + i + id.slice(2) : id);
  const { ctx, docs, publish } = setup(ids.slice(1));
  docs.delete(manual);
  docs.set(auto, { assignments: Object.fromEntries(ids.map(k => [k, key])) });
  const hiddenEdit = docs.get(edit + id);
  docs.delete(edit + id);
  const visible = ids[index], hidden = ids.filter(k => k !== visible);
  for (const workoutId of hidden) docs.set(edit + workoutId, { ...hiddenEdit, workoutId });
  docs.set(root + "performanceState/current", { featureRevisions: ids.map(workoutId => ({ workoutId })) });
  const remove = vi.spyOn(ctx.inventory, "removeNative");
  const { file, confirmation } = await review(ctx);
  const order = [...hidden, visible];
  expect(readRecovery(file, evidence).record.selection.runs.map(r => r.workoutId)).toEqual(order);
  const op = (await replaceAppleRuns(ctx, "remove", file, confirmation))!;
  expect(remove.mock.calls.map(([run]) => run.workoutId)).toEqual(order);
  expect(await ctx.inventory.recordedAt(startMs)).toBe(false);
  await publish();
  await replaceAppleRuns(ctx, "link", op);
  expect(readBackup(op, evidence).runs.map(r => r.linkedTo)).toEqual(ids.map(() => target));
  expect(docs.get(auto)).toEqual({ assignments: { [target]: key }, removedAt: {} });
  expect(docs.get(plan)).toEqual({ weeks: [{ entries: [{ ...entry, matchedWorkoutId: target }] }], untouched: true });
  expect(docs.has(edit + target)).toBe(false);
});

it("rejects a prior visible-first approval before any delete and permits fresh preparation", async () => {
  const { ctx, docs } = setup(true);
  docs.delete(manual);
  docs.set(auto, { assignments: { [id]: key, [second]: key } });
  docs.set(edit + second, { ...docs.get(edit + id), workoutId: second });
  docs.delete(edit + id);
  docs.delete(root + "insights/aggregatedStats");
  const { prepareRecovery, verifyRecovery } = await import("./d29Recovery.mts");
  const { file } = await review(ctx);
  const { selection } = readRecovery(file, evidence).record;
  selection.runs.reverse();
  const old = prepareRecovery(ctx.directory, evidence, selection);
  const code = verifyRecovery(old, evidence, selection, ctx.log);
  const remove = vi.spyOn(ctx.inventory, "removeNative");
  await expect(replaceAppleRuns(ctx, "remove", old, "--confirm-remove=" + code)).rejects.toThrow("Selection changed");
  expect(remove).not.toHaveBeenCalled();
  expect(await removeApproved(ctx)).toBeTruthy();
});

it("keeps the visible primary and recovers shared records after interruption following hidden removal", async () => {
  const { ctx, docs } = setup(true);
  docs.delete(manual);
  docs.set(auto, { assignments: { [id]: key, [second]: key } });
  docs.set(edit + second, { ...docs.get(edit + id), workoutId: second });
  docs.delete(edit + id);
  docs.set(root + "performanceState/current", { featureRevisions: [{ workoutId: id }, { workoutId: second }] });
  const before = new Map(docs);
  const remove = ctx.inventory.removeNative;
  ctx.inventory.removeNative = async (run, current) => {
    if (run.workoutId === id) throw Error("interrupted");
    await remove(run, current);
  };
  await expect(removeApproved(ctx)).rejects.toThrow("Removal incomplete");
  expect(docs.has(path)).toBe(true);
  expect(docs.has(root + "healthWorkouts/" + second)).toBe(false);
  expect(await ctx.inventory.recordedAt(startMs)).toBe(true);
  const file = join(ctx.directory, readdirSync(ctx.directory).find(f => f.startsWith("apple-replace-"))!);
  await replaceAppleRuns(ctx, "undo", file);
  await replaceAppleRuns(ctx, "undo", file);
  for (const [name, value] of before) if (!name.includes("ownerWorkout")) expect(docs.get(name)).toStrictEqual(value);
});
