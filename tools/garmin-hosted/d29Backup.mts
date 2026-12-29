import { Timestamp } from "@google-cloud/firestore";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { digest, exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { day } from "../../src/lib/garmin/providerResponses";
import { runBackfillFloor } from "../../src/lib/garmin/runLimits";
import { historicalRow, nativeId } from "../../src/services/ownerWorkoutParent.server";
import {
  decodeBackupValue, encodeBackupValue, newYorkDay, skipCause,
  type RemovedRun, type ReplaceEvidence, type ReplacementBackup,
} from "../../src/utils/appleRunReplacement";

export function validateEvidence(e: ReplaceEvidence) {
  exact(e, "ownerUid ownerAccount fromDate throughDate onlyDate");
  requireR1(typeof e.ownerUid === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(e.ownerUid) &&
    typeof e.ownerAccount === "string" && e.ownerAccount.includes("@") && !e.ownerAccount.endsWith(".gserviceaccount.com") &&
    day(e.fromDate) && day(e.throughDate) && e.fromDate >= newYorkDay(runBackfillFloor) &&
    e.fromDate <= e.throughDate && e.throughDate <= newYorkDay(Date.now()) &&
    (e.onlyDate === null || (day(e.onlyDate) && e.onlyDate >= e.fromDate && e.onlyDate <= e.throughDate)));
}

export function candidate(workoutId: string, startMs: number, endMs: number, parent: RemovedRun["parent"]) {
  return { workoutId, startMs, endMs, sourceName: typeof parent.sourceName === "string" ? parent.sourceName : "", isRunLike: parent.isRunLike === true,
    sourceProvider: typeof parent.sourceProvider === "string" ? parent.sourceProvider : null,
    entrySource: typeof parent.entrySource === "string" ? parent.entrySource : undefined,
    hasRoute: parent.hasRoute === true, routePoints: 0 };
}

export function pairIncludes(id: string, data: Record<string, unknown>, workoutId: string) {
  return data.workoutId1 === workoutId || data.workoutId2 === workoutId ||
    id.startsWith(workoutId + "_") || id.endsWith("_" + workoutId);
}

// Paths in a file must never authorize arbitrary document writes. Child paths
// are relative to a single native parent. Other documents have a closed list.
export function validateRun(run: RemovedRun, e: ReplaceEvidence) {
  const { workoutId: id, parent, startMs, endMs, inventoryRow } = run;
  requireR1(typeof id === "string" && nativeId.test(id) && inventoryRow.ownerID === e.ownerUid &&
    inventoryRow.workoutID === id && inventoryRow.kind === "native" && parent.sourceName === "Connect" &&
    !skipCause(candidate(id, startMs, endMs, parent), e, new Set()));
  const facts = historicalRow(e.ownerUid, id, parent, 1);
  requireR1(startMs === facts.startMs && endMs === facts.endMs &&
    (run.linkedTo === null || /^[a-f0-9-]{36}$/.test(run.linkedTo)));
  const edit = run.override;
  if (edit && edit.publicationStatus !== "withdrawn") {
    requireR1(edit.userId === e.ownerUid && edit.workoutId === id && typeof edit.isExcluded === "boolean" &&
      (edit.runTypeOverride == null || ["Run", "Treadmill Run", "OTF", "Long Run"].some(kind => kind === edit.runTypeOverride)) &&
      (!edit.isExcluded || edit.excludedReason == null ||
        (typeof edit.excludedReason === "string" && edit.excludedReason.length <= 500)));
  }
  for (const child of run.subdocs) {
    const parts = child.path.split("/");
    requireR1(parts.length % 2 === 0 && parts[0] !== "route" && parts.every(p => p && p !== "." && p !== ".."));
  }
  for (const pair of run.dismissedPairs)
    requireR1(pair.id && !pair.id.includes("/") && pairIncludes(pair.id, pair.data, id));
  for (const { path, data } of run.related ?? []) {
    const [collection, key, ...rest] = path.split("/");
    requireR1(key && !rest.length && (path === "performanceFeatures/" + id ||
      path === "insights/aggregatedStats" || path === "performanceState/current" ||
      (collection === "workoutDerivedReceipts" && data.workoutId === id) ||
      (collection === "workoutWriteReceipts" && (data.result as { workoutId?: string })?.workoutId === id)));
  }
}

function serialize(backup: ReplacementBackup) {
  const saved = encodeBackupValue(backup) as Record<string, unknown>;
  return JSON.stringify({ ...saved, checksum: digest(saved) }) + "\n";
}

export function readBackup(file: string, evidence: ReplaceEvidence): ReplacementBackup {
  const { checksum, ...saved } = JSON.parse(privateRead(file));
  requireR1(checksum === digest(saved));
  const backup = decodeBackupValue(saved, (s, ns) => new Timestamp(s, ns)) as ReplacementBackup;
  exact(backup, "schema createdAt ownerUid runs");
  requireR1(backup.schema === "apple-run-replacement/v1" && backup.ownerUid === evidence.ownerUid &&
    Array.isArray(backup.runs) && new Set(backup.runs.map(run => run.workoutId)).size === backup.runs.length);
  for (const run of backup.runs) validateRun(run, evidence);
  return backup;
}

export function privateDirectory(directory: string) {
  const stat = lstatSync(directory);
  requireR1(stat.isDirectory() && stat.uid === process.getuid!() && (stat.mode & 0o777) === 0o700);
}

export function privateRead(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    requireR1(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid!() && (stat.mode & 0o777) === 0o600);
    return readFileSync(fd, "utf8");
  } finally { closeSync(fd); }
}

function flush(path: string, bytes?: string) {
  const fd = openSync(path, bytes === undefined ? "r" : "wx", 0o600);
  try {
    if (bytes !== undefined) writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

export function createPrivateFile(file: string, bytes: string) {
  const directory = dirname(file);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  privateDirectory(directory);
  flush(file, bytes);
  flush(directory);
  requireR1(privateRead(file) === bytes);
}

export function saveBackup(directory: string, backup: ReplacementBackup, evidence: ReplaceEvidence) {
  const file = join(directory, "apple-replace-" + backup.createdAt + ".json");
  createPrivateFile(file, serialize(backup));
  requireR1(isDeepStrictEqual(readBackup(file, evidence), backup));
  return file;
}

// Only link can advance a saved file. Never truncate the recovery copy, even
// on ENOSPC or interruption between the Firestore writes and this checkpoint.
export function checkpoint(file: string, backup: ReplacementBackup, evidence: ReplaceEvidence,
  runs: readonly RemovedRun[], target: string) {
  const group = new Set(runs);
  requireR1(group.size > 0 && runs.every(r => r.linkedTo === null && backup.runs.includes(r)));
  const next = { ...backup, runs: backup.runs.map(r => group.has(r) ? { ...r, linkedTo: target } : r) };
  const temp = file + "." + randomUUID() + ".tmp";
  flush(temp, serialize(next));
  requireR1(isDeepStrictEqual(readBackup(temp, evidence), next) &&
    isDeepStrictEqual(readBackup(file, evidence), backup));
  renameSync(temp, file);
  flush(dirname(file));
  for (const run of runs) run.linkedTo = target;
}
