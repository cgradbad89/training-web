import { Timestamp } from "@google-cloud/firestore";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { digest, exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { decodeBackupValue, encodeBackupValue, groupCopies,
  type RemovedRun, type ReplaceEvidence } from "../../src/utils/appleRunReplacement";
import { createPrivateFile, privateDirectory, privateRead, validateRun } from "./d29Backup.mts";

export type Selection = {
  version: number;
  revisions: Record<string, string>;
  runs: RemovedRun[];
};
type Recovery = {
  schema: "apple-run-recovery/v1";
  evidence: ReplaceEvidence;
  createdAt: number;
  id: string;
  groups: string[][];
  selection: Selection;
};
const groups = (runs: RemovedRun[]) => groupCopies(runs).map(group => group.map(run => run.workoutId));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validity = 15 * 60_000;

function serialize(record: object) {
  const body = encodeBackupValue(record);
  return JSON.stringify({ body, checksum: digest(body) }) + "\n";
}

function decode(file: string) {
  privateDirectory(dirname(file));
  const bytes = privateRead(file);
  const { body, checksum } = JSON.parse(bytes);
  const value = decodeBackupValue(body, (s, ns) => new Timestamp(s, ns)) as object;
  // Also reject duplicate JSON keys, trailing data and lossy representations.
  requireR1(checksum === digest(body) && serialize(value) === bytes);
  return { value, checksum };
}

export function readRecovery(file: string, evidence: ReplaceEvidence) {
  const { value, checksum } = decode(file);
  exact(value, "schema id evidence createdAt groups selection");
  const record = value as Recovery;
  requireR1(record.schema === "apple-run-recovery/v1" && typeof record.id === "string" && uuid.test(record.id) && isDeepStrictEqual(record.evidence, evidence) &&
    Number.isSafeInteger(record.createdAt) && record.createdAt > 0 && record.createdAt <= Date.now());
  exact(record.selection, "version revisions runs");
  const { runs, version, revisions } = record.selection;
  requireR1(Number.isSafeInteger(version) && version > 0 && Object.getPrototypeOf(revisions) === Object.prototype &&
    Object.values(revisions).every(t => typeof t === "string" && /^\d+:\d+$/.test(t)));
  requireR1(Array.isArray(runs) && runs.length && new Set(runs.map(r => r.workoutId)).size === runs.length &&
    isDeepStrictEqual(groups(runs), record.groups));
  for (const run of runs) {
    validateRun(run, evidence);
    const parent = "users/" + evidence.ownerUid + "/healthWorkouts/" + run.workoutId;
    requireR1(run.linkedTo === null && revisions[parent] &&
      run.subdocs.every(d => revisions[parent + "/" + d.path]));
  }
  return { record, checksum };
}

export function prepareRecovery(directory: string, evidence: ReplaceEvidence, selection: Selection) {
  const record: Recovery = { schema: "apple-run-recovery/v1", id: randomUUID(), createdAt: Date.now(),
    evidence, selection, groups: groups(selection.runs) };
  const file = join(directory, "apple-recovery-" + record.id + ".json");
  createPrivateFile(file, serialize(record));
  requireR1(isDeepStrictEqual(readRecovery(file, evidence).record, record));
  return file;
}

export function compareSelection(saved: Selection, fresh: Selection, log: (message: string) => void) {
  if (isDeepStrictEqual(saved, fresh)) return;
  const changes = new Set<string>();
  for (const key of new Set([...Object.keys(saved.revisions), ...Object.keys(fresh.revisions)])) {
    if (saved.revisions[key] !== fresh.revisions[key]) changes.add(key);
  }
  for (const run of [...fresh.runs, ...saved.runs]) {
    if (!isDeepStrictEqual(saved.runs.find(r => r.workoutId === run.workoutId),
      fresh.runs.find(r => r.workoutId === run.workoutId))) changes.add(run.workoutId);
  }
  log("Review stopped. Changed, added or missing: " + [...changes].join(", ") +
    (saved.version !== fresh.version ? " inventory revision" : ""));
  throw Error("Selection changed");
}

// Verification never rewrites the recovery file. A separate, exclusive local
// receipt identifies this particular comparison and expires even on a quiet DB.
export function verifyRecovery(file: string, evidence: ReplaceEvidence, fresh: Selection, log: (message: string) => void) {
  const { record, checksum } = readRecovery(file, evidence);
  compareSelection(record.selection, fresh, log);
  const receipt = { schema: "apple-run-verification/v1", recovery: checksum, verifiedAt: Date.now(), review: randomUUID() };
  createPrivateFile(file + ".verified", serialize(receipt));
  requireR1(isDeepStrictEqual(decode(file + ".verified").value, receipt));
  return receipt.review;
}

export function approvedRecovery(file: string, evidence: ReplaceEvidence, confirmation: string | undefined) {
  const { record, checksum } = readRecovery(file, evidence);
  const { value } = decode(file + ".verified");
  exact(value, "schema recovery verifiedAt review");
  const receipt = value as { schema: string; recovery: string; verifiedAt: number; review: string };
  requireR1(receipt.schema === "apple-run-verification/v1" && receipt.recovery === checksum &&
    typeof receipt.review === "string" && uuid.test(receipt.review) &&
    confirmation === "--confirm-remove=" + receipt.review && Number.isSafeInteger(receipt.verifiedAt) &&
    receipt.verifiedAt >= record.createdAt && receipt.verifiedAt <= Date.now() &&
    Date.now() < receipt.verifiedAt + validity);
  return record.selection;
}
