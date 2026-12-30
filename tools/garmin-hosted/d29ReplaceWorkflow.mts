import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { DocumentReference, DocumentSnapshot, QueryDocumentSnapshot, Transaction } from "@google-cloud/firestore";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";
import type { SyncState } from "../../src/lib/garmin/scheduledSync.server";
import { standingInventoryMatches, type OwnerInventory } from "../../src/services/ownerWorkoutInventory.server";
import { standingOverride } from "../../src/services/ownerWorkoutOverride.server";
import type { RunningShoe } from "../../src/types/shoe";
import { stripUndefined } from "../../src/utils/stripUndefined";
import {
  encodeBackupValue, groupCopies, isHiddenCopy, planLinks, newYorkDay, raceWorkoutIds, skipCause,
  type RemovedRun, type ReplaceEvidence, type ReplacementBackup, type SkipCause,
} from "../../src/utils/appleRunReplacement";
import { candidate, checkpoint, pairIncludes, readBackup, saveBackup, validateEvidence } from "./d29Backup.mts";
import { approvedRecovery, compareSelection, prepareRecovery, verifyRecovery, type Selection } from "./d29Recovery.mts";
import { checkDecisions, moveShoe, shoeSelection, sourceRule } from "./d29Shoes.mts";

export type Mode = "dry" | "prepare" | "verify" | "remove" | "link" | "undo";
type Context = {
  inventory: OwnerInventory;
  evidence: ReplaceEvidence;
  control: () => Promise<Pick<SyncState, "active" | "firstSettled"> &
    { waiting?: number; retryable?: number; nextDate?: string | null }>;
  directory: string;
  log: (message: string) => void;
};
type SavedDoc = RemovedRun["subdocs"][number];
type Week = { entries: { id: string; matchedWorkoutId?: string }[] };
const pair = (d: QueryDocumentSnapshot) => ({ id: d.id, data: d.data() });
const single = { maxAttempts: 1 };
const readOnly = { readOnly: true } as const;

function planWeeks(plan: Record<string, unknown>): Week[] {
  const weeks = plan.weeks as Week[];
  requireR1(Array.isArray(weeks) && weeks.every(w => w && Array.isArray(w.entries)));
  return weeks;
}

const readShoe = (d: QueryDocumentSnapshot) => ({ ...d.data(), id: d.id } as RunningShoe);

function miles(meters: unknown) {
  return typeof meters === "number" ? (meters / 1609.344).toFixed(2) + " mi" : "miles missing";
}

function summary(runs: RemovedRun[], log: Context["log"]) {
  const groups = groupCopies(runs);
  let hidden = 0;
  let totalMeters: number | null = 0;
  for (const group of groups) {
    const count = group.filter(isHiddenCopy).length;
    hidden += count;
    const { distanceMeters } = group[0].parent;
    totalMeters = totalMeters !== null && typeof distanceMeters === "number" ? totalMeters + distanceMeters : null;
    log([newYorkDay(group[0].startMs), miles(distanceMeters), (group.length - count) + " visible", count + " hidden"].join(" | "));
  }
  log(["Total " + groups.length + " runs", runs.length + " copies", (runs.length - hidden) + " visible",
    hidden + " hidden", miles(totalMeters)].join(" | "));
}

function describe(run: RemovedRun) {
  const shoe = run.manualShoe.present ? (run.manualShoe.shoeId === null ? "explicit none" : "manual") :
    run.automaticShoe ? "automatic" : "unassigned";
  const edit = run.override;
  const dropped = [edit?.distanceMilesOverride != null && "distance", edit?.durationSecondsOverride != null && "duration"]
    .filter(Boolean).join(", ");
  return [newYorkDay(run.startMs), run.workoutId, miles(run.parent.distanceMeters), "shoe " + shoe, run.planEntries.length + " stored plan links",
    "title from running plan", edit?.runTypeOverride ? "run type override" : "no type override",
    isHiddenCopy(run) ? "excluded" : "included", dropped && "NOT carried over: " + dropped].filter(Boolean).join(" | ");
}

// listDocuments also includes missing intermediate parents. Descend through
// those references so an unfamiliar nested collection cannot be orphaned.
async function descendants(parent: DocumentReference, observe?: (path: string, doc: DocumentSnapshot) => void): Promise<SavedDoc[]> {
  const result: SavedDoc[] = [];
  async function visit(ref: DocumentReference) {
    for (const collection of await ref.listCollections()) {
      if (ref === parent && collection.id === "route") {
        requireR1((await collection.listDocuments()).length === 0);
        continue;
      }
      const refs = await collection.listDocuments();
      for (let i = 0; i < refs.length; i += 20) {
        const batch = refs.slice(i, i + 20);
        const docs = await parent.firestore.runTransaction(tx => tx.getAll(...batch), readOnly);
        for (const doc of docs) if (doc.exists) {
          observe?.(doc.ref.path, doc);
          result.push({ path: doc.ref.path.slice(parent.path.length + 1), data: doc.data()! });
        }
        await Promise.all(batch.map(visit));
      }
    }
  }
  await visit(parent);
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

export async function replaceAppleRuns(ctx: Context, mode: Mode, file?: string, confirmation?: string) {
  const { inventory, evidence, log } = ctx;
  const { db } = inventory;
  const { ownerUid: uid } = evidence;
  validateEvidence(evidence);
  requireR1(standingInventoryMatches(inventory) && uid === inventory.session.ownerID);
  const root = "users/" + uid + "/";
  const doc = (path: string) => db.doc(root + path);
  const collection = (name: string) => db.collection(root + name);
  const get = (path: string) => db.runTransaction(async tx => (await tx.get(doc(path))).data(), readOnly);
  const all = (name: string) => db.runTransaction(async tx => (await tx.get(collection(name))).docs, readOnly);
  const manualRef = doc("shoeAssignments/manual"), automaticRef = doc("shoeAssignments/automatic");
  let approval: Selection | undefined;
  const current = () => inventory.session.ownerID === uid && (mode !== "remove" ||
    isDeepStrictEqual(approvedRecovery(file!, evidence, confirmation), approval));
  async function idle() {
    const control = await ctx.control();
    if (mode !== "dry") requireR1(control.active === null && control.waiting === 0 &&
      control.retryable === 0 && control.nextDate === null);
    requireR1(control.firstSettled && (!control.active || control.active.until <= Date.now()));
  }

  async function select(): Promise<Selection> {
    const { rows, version, reviews, lease, draining } = await inventory.view();
    const strict = mode !== "dry";
    if (strict) requireR1(!reviews && lease <= Date.now() && draining <= Date.now() &&
      !rows.some(row => row.kind === "reservation"));
    const revisions: Record<string, string> = {};
    const track = (path: string, d: DocumentSnapshot) => {
      if (strict && d.exists) {
        requireR1(d.updateTime);
        revisions[path] = d.updateTime.seconds + ":" + d.updateTime.nanoseconds;
      }
    };
    const read = async (ref: DocumentReference) => {
      const snapshot = await db.runTransaction(tx => tx.get(ref), readOnly);
      track(ref.path, snapshot);
      return snapshot.data();
    };
    const get = (path: string) => read(doc(path));
    const dependencies = async (name: string) => {
      const docs = await all(name);
      for (const d of docs) track(root + name + "/" + d.id, d);
      return docs;
    };
    const guard = strict ? await read(db.doc("garminEnrollmentWriteGuards/" + uid)) : undefined;
    const shoes = strict ? (await dependencies("shoes")).map(readShoe) : [];
    const byId = new Map(rows.map(row => [row.workoutID, row]));
    const races = raceWorkoutIds((await dependencies("halfMarathonRaces")).map(d => d.data()));
    const plans = await dependencies("plans"), dismissed = await all("dismissedDuplicates");
    const manual = await get("shoeAssignments/manual") ?? {}, automatic = await get("shoeAssignments/automatic") ?? {};
    let aggregate = await get("insights/aggregatedStats"), performance = await get("performanceState/current");
    const counts: Record<SkipCause, number> = { not_run: 0, has_route: 0, other_source: 0, outside_range: 0, race_linked: 0 };
    const runs: RemovedRun[] = [];
    for (const snapshot of await all("healthWorkouts")) {
      const id = snapshot.id, parent = snapshot.data(), row = byId.get(id);
      if (!row || row.kind !== "native" || parent.source !== "healthkit") {
        counts.other_source++;
        continue;
      }
      const { startMs, endMs } = row;
      const input = candidate(id, startMs, endMs, parent);
      let cause = skipCause(input, evidence, races);
      const ref = doc("healthWorkouts/" + id);
      if (!cause) {
        const route = await db.runTransaction(tx => tx.get(ref.collection("route").limit(1)), readOnly);
        cause = skipCause({ ...input, routePoints: route.size }, evidence, races);
      }
      if (cause) {
        counts[cause]++;
        if (strict && (cause === "race_linked" || cause === "has_route")) {
          log("Protected copy, review required " + id);
          throw Error("Protected selection");
        }
        if (cause === "race_linked") log("race_linked " + newYorkDay(startMs) + " " + id);
        continue;
      }
      track(ref.path, snapshot);
      requireR1(!guard || (typeof guard.workoutRef === "string" && guard.workoutRef.toLowerCase() !== id.toLowerCase()));
      const matches = (name: string, field: string) => db.runTransaction(async tx =>
        (await tx.get(collection(name).where(field, "==", id))).docs.map(d => {
          track(root + name + "/" + d.id, d);
          return pair(d);
        }), readOnly);
      const related: SavedDoc[] = [];
      const feature = await get("performanceFeatures/" + id);
      if (feature) related.push({ path: "performanceFeatures/" + id, data: feature });
      for (const [name, field] of [["workoutDerivedReceipts", "workoutId"], ["workoutWriteReceipts", "result.workoutId"]])
        for (const receipt of await matches(name, field))
          related.push({ path: name + "/" + receipt.id, data: receipt.data });
      const run: RemovedRun = { workoutId: id, startMs, endMs, inventoryRow: row, parent,
        override: await get("workoutOverrides/" + id) ?? null, receipts: await matches("ownerWorkoutReceipts", "original.workoutID"),
        subdocs: await descendants(ref, track), related, ...shoeSelection(id, manual, automatic),
        planEntries: plans.flatMap(plan => planWeeks(plan.data()).flatMap(week =>
          week.entries.filter(entry => entry.matchedWorkoutId === id).map(entry => ({ planId: plan.id, entryId: entry.id, original: entry })))),
        dismissedPairs: dismissed.filter(d => pairIncludes(d.id, d.data(), id)).map(d => {
          track(root + "dismissedDuplicates/" + d.id, d);
          return pair(d);
        }), linkedTo: null };
      runs.push(run);
    }
    // Each remaining suffix is independently rechecked after each deletion.
    // Keep a visible primary until every hidden sibling is gone. Otherwise a
    // valid mixed group can become a prohibited hidden-only automatic group.
    // Bind this order into recovery; never reorder an already approved file.
    runs.sort((a, b) => Number(isHiddenCopy(b)) - Number(isHiddenCopy(a)) ||
      (a.workoutId < b.workoutId ? -1 : a.workoutId > b.workoutId ? 1 : 0));
    for (const run of runs) {
      log("Selected " + describe(run));
      const { workoutId: id, related } = run;
      requireR1(related);
      // Capture shared records once. A backdated change also invalidates
      // aggregate CTL even when its latestWorkoutId is unchanged.
      if (aggregate) {
        related.push({ path: "insights/aggregatedStats", data: aggregate });
        aggregate = undefined;
      }
      if (performance && JSON.stringify(performance).includes(JSON.stringify(id))) {
        related.push({ path: "performanceState/current", data: performance });
        performance = undefined;
      }
    }
    log("Selected " + runs.length + " | skipped " + JSON.stringify(counts));
    if (strict) {
      for (const group of groupCopies(runs)) {
        const { groups, issues } = planLinks(group, [group[0]], new Set());
        for (const issue of issues) log(issue.reason + " " + issue.workoutIds.join(", "));
        requireR1(!issues.length && groups.length === 1);
        checkDecisions(groups[0].primary, group);
        for (const run of group) Object.assign(run, sourceRule(run, shoes));
      }
      const end = await inventory.view();
      requireR1(end.version === version && !end.reviews && end.lease <= Date.now() && end.draining <= Date.now());
      await idle();
    }
    return { runs, revisions, version };
  }

  // Compare every item in a batch before changing any of them. An absent
  // shared pair/cache, or a still-present child on undo, can be a valid retry.
  async function changeBatch(run: RemovedRun, items: SavedDoc[], restore: boolean) {
    // Bound both count and payload well below the transaction size ceiling.
    for (let i = 0; i < items.length;) {
      let bytes = 0;
      const batch: SavedDoc[] = [];
      while (i < items.length && batch.length < 100 && bytes < 3_000_000) {
        const item = items[i++];
        bytes += Buffer.byteLength(JSON.stringify(encodeBackupValue(item)));
        batch.push(item);
      }
      await idle();
      requireR1(current());
      await db.runTransaction(async tx => {
        const parent = await tx.get(doc("healthWorkouts/" + run.workoutId));
        requireR1(restore ? isDeepStrictEqual(parent.data(), run.parent) : !parent.exists);
        const refs = batch.map(item => doc(item.path));
        const before = await tx.getAll(...refs);
        for (const [index, item] of batch.entries()) {
          const saved = before[index];
          if (saved.exists) {
            requireR1(isDeepStrictEqual(saved.data(), item.data));
            if (!restore) {
              const time = saved.updateTime;
              requireR1(time && approval?.revisions[refs[index].path] === time.seconds + ":" + time.nanoseconds);
              tx.delete(refs[index]);
            }
          } else if (restore) tx.create(refs[index], stripUndefined(item.data));
        }
      }, single);
    }
  }

  const children = (run: RemovedRun) => run.subdocs.map(child =>
    ({ ...child, path: "healthWorkouts/" + run.workoutId + "/" + child.path }));
  const pairs = (run: RemovedRun) => run.dismissedPairs.map(p => ({ ...p, path: "dismissedDuplicates/" + p.id }));

  async function verifyGone(run: RemovedRun) {
    const id = run.workoutId, path = "healthWorkouts/" + id;
    const state = await inventory.view();
    requireR1(!state.rows.some(row => row.workoutID === id) && !await get(path) && !await get("workoutOverrides/" + id) &&
      !(await descendants(doc(path))).length);
    const refs = [...pairs(run), ...run.receipts.map(r => ({ path: "ownerWorkoutReceipts/" + r.id })),
      ...(run.related ?? [])];
    for (let i = 0; i < refs.length; i += 100) {
      const docs = await db.runTransaction(tx => tx.getAll(...refs.slice(i, i + 100).map(r => doc(r.path))), readOnly);
      requireR1(docs.every(d => !d.exists));
    }
  }

  async function checkTarget(tx: Transaction, runs: RemovedRun[], target: string) {
    const [copy, ...originals] = await tx.getAll(doc("healthWorkouts/" + target),
      ...runs.map(r => doc("healthWorkouts/" + r.workoutId)));
    requireR1(originals.every(d => !d.exists) && copy.get("sourceProvider") === "garmin" &&
      copy.get("publicationStatus") === "published" && copy.get("isRunLike") === true);
    const races = raceWorkoutIds((await tx.get(collection("halfMarathonRaces"))).docs.map(d => d.data()));
    requireR1(!races.has(target) && runs.every(r => !races.has(r.workoutId)));
    return copy.data()!;
  }

  // planLinks permits at most one distinct entry. Check every plan in the
  // write transaction, including links to hidden copies and the target.
  async function moveMetadata(runs: RemovedRun[], target: string) {
    const [expected] = runs.flatMap(r => r.planEntries);
    const ids = new Set(runs.map(r => r.workoutId));
    await idle();
    return db.runTransaction(async tx => {
      const parent = await checkTarget(tx, runs, target);
      const [manual, automatic, edit] = await tx.getAll(manualRef, automaticRef, doc("workoutOverrides/" + target));
      const shoes = (await tx.get(collection("shoes"))).docs.map(readShoe);
      const plans = (await tx.get(collection("plans"))).docs;
      let found = false;
      let changed: Week[] | undefined;
      for (const plan of plans) {
        const weeks = planWeeks(plan.data());
        for (const week of weeks) for (const entry of week.entries) {
          const match = entry.matchedWorkoutId;
          if (!match || (match !== target && !ids.has(match))) continue;
          if (found || plan.id !== expected?.planId || entry.id !== expected.entryId) return false;
          if ("original" in expected && !isDeepStrictEqual(entry, {
            ...expected.original as object, matchedWorkoutId: match,
          })) return false;
          found = true;
          if (match !== target) {
            changed = weeks.map(w => ({ ...w, entries: w.entries.map(e =>
              e === entry ? { ...e, matchedWorkoutId: target } : e) }));
          }
        }
      }
      if (found !== !!expected) return false;
      const moved = moveShoe(runs, target, parent, edit.data(), shoes, manual.data() ?? {}, automatic.data() ?? {});
      if (moved?.manual) tx.set(manualRef, stripUndefined(moved.manual));
      if (moved?.auto) tx.set(automaticRef, stripUndefined(moved.auto));
      if (changed) tx.update(doc("plans/" + expected.planId), stripUndefined({ weeks: changed }));
      return true;
    }, single);
  }

  async function carryOverride(run: RemovedRun, target: string) {
    const edit = run.override;
    if (!edit || edit.publicationStatus === "withdrawn") return;
    const intents: Record<string, unknown>[] = [];
    if (edit.runTypeOverride != null) intents.push({ runTypeOverride: edit.runTypeOverride });
    if (edit.isExcluded) intents.push({ isExcluded: true, excludedAt: edit.excludedAt ?? new Date().toISOString(),
      excludedReason: edit.excludedReason ?? null });
    for (const data of intents) {
      await idle();
      // D27 handles override separately at runtime, but shares the derived
      // command type whose action union currently omits "override".
      const command = { action: "override", workoutId: target, requestId: randomUUID(), data, expected: null } as unknown as Parameters<typeof standingOverride>[2];
      const { revision } = await standingOverride(inventory, uid, command, current);
      requireR1(revision);
      const saved = await get("workoutOverrides/" + target);
      if (saved && saved.publicationStatus !== "withdrawn") {
        if ("isExcluded" in data && saved.isExcluded) {
          requireR1((saved.excludedReason ?? null) === data.excludedReason);
          continue;
        }
        if ("runTypeOverride" in data && saved.runTypeOverride != null) {
          requireR1(saved.runTypeOverride === data.runTypeOverride);
          continue;
        }
      }
      await standingOverride(inventory, uid, { ...command, expected: revision }, current);
    }
  }

  await idle();
  if (mode === "dry" || mode === "prepare") {
    requireR1(!file && !confirmation);
    const selection = await select();
    summary(selection.runs, log);
    if (mode === "dry") return;
    const path = prepareRecovery(ctx.directory, evidence, selection);
    log("Private recovery prepared. Stop for independent verification: " + path);
    return path;
  }
  if (mode === "verify") {
    requireR1(file && !confirmation);
    const fresh = await select();
    const review = verifyRecovery(file, evidence, fresh, log);
    summary(fresh.runs, log);
    log("Verified. STOP for owner approval. Review code (15 minutes): " + review);
    return review;
  }
  if (mode === "remove") {
    requireR1(file && confirmation);
    approval = approvedRecovery(file, evidence, confirmation);
    compareSelection(approval, await select(), log);
    const { runs } = approval;
    const backup: ReplacementBackup = { schema: "apple-run-replacement/v1",
      createdAt: new Date().toISOString(), ownerUid: uid, runs };
    const path = saveBackup(ctx.directory, backup, evidence);
    log("Verified backup " + path);
    const remaining = { ...approval, revisions: { ...approval.revisions } };
    for (const run of runs) {
      try {
        compareSelection(remaining, await select(), log);
        requireR1(current() && isDeepStrictEqual(readBackup(path, evidence), backup));
        await inventory.removeNative(run, current);
        log("Removed " + describe(run));
        await changeBatch(run, children(run), false);
        await changeBatch(run, pairs(run), false);
        await changeBatch(run, run.related ?? [], false);
        await verifyGone(run);
        // Discount only this command's acknowledged deletes for the next
        // fresh comparison, including a dismissed pair shared by two copies.
        const deleted = ["healthWorkouts/" + run.workoutId, "workoutOverrides/" + run.workoutId,
          ...run.receipts.map(r => "ownerWorkoutReceipts/" + r.id),
          ...[...children(run), ...pairs(run), ...run.related ?? []].map(d => d.path)];
        for (const key of deleted) delete remaining.revisions[root + key];
        remaining.runs = remaining.runs.slice(1).map(r => ({ ...r, dismissedPairs:
          r.dismissedPairs.filter(p => !run.dismissedPairs.some(old => old.id === p.id)) }));
        remaining.version++;
      } catch {
        log("Stopped at " + run.workoutId + ". Reconcile before import or conditional undo with " + path);
        throw Error("Removal incomplete");
      }
    }
    summary(runs, log);
    return path;
  }

  requireR1(file && (mode === "undo" || mode === "link"));
  const backup = readBackup(file, evidence);
  const pending = backup.runs.filter(run => run.linkedTo === null);
  if (mode === "undo") {
    const shared: SavedDoc[] = [];
    let refused = 0;
    for (const run of pending) {
      await idle();
      try {
        await inventory.restoreNative(run, current);
        await changeBatch(run, children(run), true);
        const safePairs = pairs(run).filter(pair => !backup.runs.some(other => other.linkedTo &&
          pairIncludes(pair.path.split("/")[1], pair.data, other.workoutId)));
        await changeBatch(run, safePairs, true);
        const local: SavedDoc[] = [];
        for (const item of run.related ?? []) {
          if (["insights/aggregatedStats", "performanceState/current"].includes(item.path)) shared.push(item);
          else local.push(item);
        }
        await changeBatch(run, local, true);
        await inventory.view();
        log("Restored " + run.workoutId);
      } catch {
        log("Undo blocked for " + run.workoutId + ". Check for an overlapping import or changed record.");
        refused++;
      }
    }
    requireR1(!refused);
    // Restoring shared analysis after a partial undo would reintroduce stale IDs.
    if (shared.length && pending.length === backup.runs.length) await changeBatch(pending[0], shared, true);
    return;
  }

  const state = await inventory.view();
  requireR1(!state.reviews && state.lease <= Date.now() && state.draining <= Date.now() &&
    !state.rows.some(row => row.kind === "reservation"));
  const parents = new Map((await all("healthWorkouts")).map(d => [d.id, d.data()]));
  const copies = state.rows.filter(row => row.kind === "publication" &&
    parents.get(row.workoutID)?.sourceProvider === "garmin" && parents.get(row.workoutID)?.isRunLike === true)
    .map(row => ({ workoutId: row.workoutID, startMs: row.startMs, endMs: row.endMs }));
  const linked = new Set(backup.runs.flatMap(r => r.linkedTo ? [r.linkedTo] : []));
  const { groups, issues } = planLinks(pending, copies, linked);
  for (const issue of issues) log(issue.reason + " " + issue.workoutIds.join(", "));
  for (const { primary, duplicates, target } of groups) {
    const runs = [primary, ...duplicates];
    await idle();
    requireR1(runs.every(r => !parents.has(r.workoutId)));
    if (!await moveMetadata(runs, target)) {
      log("Plan conflict " + primary.workoutId + " -> " + target + ". Already matched elsewhere or entry changed. Retry after review.");
      continue;
    }
    await carryOverride(primary, target);
    await inventory.view();
    checkpoint(file, backup, evidence, runs, target);
    log("Linked " + runs.map(r => r.workoutId).join(", ") + " -> " + target);
  }
}
