import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  digest,
  requireR1,
} from "../src/lib/garmin/routineContracts.server";
import { ownerRoot } from "../src/lib/garmin/routineStore.server";

export const BASELINE_PINNED_ACTIVITY = Object.freeze({
  activityId: "25443734995",
  startMs: 1797683482000, // 2026-12-19T12:31:22.000Z
  elapsedMs: 4328848,
  endMs: 1797687810848, // 2026-12-19T13:43:30.848Z
});

export type ClockLike =
  | { seconds: number; nanoseconds: number }
  | { toMillis(): number }
  | Date;

export interface ReadOnlyDocSnapshot {
  readonly id: string;
  readonly updateTime?: { seconds: number; nanoseconds: number };
  get(field: string): unknown;
}

export interface ReadOnlyQuerySnapshot {
  readonly readTime: { seconds: number; nanoseconds: number };
  readonly docs: readonly ReadOnlyDocSnapshot[];
}

export interface ReadOnlyCollectionQuery {
  select(...fields: string[]): ReadOnlyCollectionQuery;
  limit(n: number): ReadOnlyCollectionQuery;
  get(): Promise<ReadOnlyQuerySnapshot>;
}

export interface ReadOnlyFirestoreLike {
  readonly projectId: string;
  readonly databaseId: string;
  collection(path: string): ReadOnlyCollectionQuery;
}

export type SupervisedBaselineSummary = Readonly<{
  v: "gar-r1-03-baseline-1";
  capturedAt: string;
  project: "malignant-metro";
  ownerUidHash: string;
  pinnedActivity: typeof BASELINE_PINNED_ACTIVITY;
  defaultDatabase: Readonly<{
    databaseId: "(default)";
    readTimeMs: number;
    workoutCount: number;
    runCount: number;
    overlapCount: 0;
    totalDistanceMiles: number;
    totalDurationSeconds: number;
    intervalsDigest: string;
    planCount: number;
    plansDigest: string;
    overrideCount: number;
    overridesDigest: string;
  }>;
  privateDatabase: Readonly<{
    databaseId: "training-garmin-private";
    readTimeMs: number;
    counts: Readonly<Record<string, number>>;
    clean: boolean;
  }>;
  retirementDigest: string;
}>;

const OWNER_UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function clockToMillis(v: unknown, round: (n: number) => number): number {
  if (v instanceof Date) {
    const ms = v.getTime();
    requireR1(Number.isSafeInteger(ms) && ms > 0);
    return ms;
  }
  if (
    v !== null &&
    typeof v === "object" &&
    "seconds" in v &&
    "nanoseconds" in v &&
    typeof (v as { seconds: unknown }).seconds === "number" &&
    typeof (v as { nanoseconds: unknown }).nanoseconds === "number"
  ) {
    const c = v as { seconds: number; nanoseconds: number };
    requireR1(
      Number.isSafeInteger(c.seconds) &&
        Number.isInteger(c.nanoseconds) &&
        c.nanoseconds >= 0 &&
        c.nanoseconds < 1e9,
    );
    const ms = c.seconds * 1000 + round(c.nanoseconds / 1e6);
    requireR1(Number.isSafeInteger(ms) && ms > 0);
    return ms;
  }
  if (
    v !== null &&
    typeof v === "object" &&
    "toMillis" in v &&
    typeof (v as { toMillis: unknown }).toMillis === "function"
  ) {
    const ms = (v as { toMillis(): number }).toMillis();
    requireR1(Number.isSafeInteger(ms) && ms > 0);
    return ms;
  }
  throw Error("Routine sync held");
}

function formatUpdateTime(ts: { seconds: number; nanoseconds: number } | undefined): string {
  if (!ts) return "";
  return `${ts.seconds}.${String(ts.nanoseconds).padStart(9, "0")}`;
}

export function assertPathOutsideGitTree(
  targetPath: string,
  options?: { allowTempDir?: boolean },
): string {
  const resolved = resolve(targetPath);
  let dir = dirname(resolved);
  for (;;) {
    if (existsSync(resolve(dir, ".git"))) {
      throw Error("Refusing to write baseline inside a git worktree");
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (!options?.allowTempDir) {
    if (
      resolved === "/tmp" ||
      resolved.startsWith("/tmp/") ||
      resolved === "/private/tmp" ||
      resolved.startsWith("/private/tmp/")
    ) {
      throw Error("Refusing to write baseline inside /tmp");
    }
  }
  if (existsSync(resolved) && lstatSync(resolved).isSymbolicLink()) {
    throw Error("Refusing to overwrite a symlink");
  }
  return resolved;
}

// Strict READ-ONLY capture against malignant-metro/(default) and
// malignant-metro/training-garmin-private. Never invokes any Firestore write API
// and never includes GPS, heart rate, notes, customTitle, or secrets in output.
export async function captureSupervisedBaseline(ports: {
  ownerUid: string;
  legacyDb: ReadOnlyFirestoreLike;
  privateDb: ReadOnlyFirestoreLike;
  now?: () => number;
}): Promise<SupervisedBaselineSummary> {
  const { ownerUid, legacyDb, privateDb } = ports;
  const now = ports.now ?? Date.now;
  requireR1(
    OWNER_UID_RE.test(ownerUid) &&
      legacyDb.projectId === "malignant-metro" &&
      legacyDb.databaseId === "(default)" &&
      privateDb.projectId === "malignant-metro" &&
      privateDb.databaseId === "training-garmin-private",
  );

  // 1. Read-only scan of malignant-metro/(default) healthWorkouts (max 3,200)
  const workoutsSnap = await legacyDb
    .collection(`users/${ownerUid}/healthWorkouts`)
    .select("startDate", "endDate", "distanceMiles", "durationSeconds", "activityType", "entrySource")
    .limit(3201)
    .get();
  const readTimeMs = clockToMillis(workoutsSnap.readTime, Math.floor);
  requireR1(workoutsSnap.docs.length <= 3200);

  const intervalRows: Array<{ id: string; startMs: number; endMs: number; updated: string }> = [];
  let runCount = 0;
  let totalDistanceMiles = 0;
  let totalDurationSeconds = 0;

  for (const doc of workoutsSnap.docs) {
    const startMs = clockToMillis(doc.get("startDate"), Math.floor);
    const endMs = clockToMillis(doc.get("endDate"), Math.ceil);
    requireR1(doc.id.length > 0 && startMs < endMs);
    // Strict overlap check against pinned activity [startMs, endMs)
    const overlaps =
      startMs < BASELINE_PINNED_ACTIVITY.endMs && BASELINE_PINNED_ACTIVITY.startMs < endMs;
    if (overlaps) {
      throw Error("Overlap detected with pinned activity 25443734995");
    }
    const activityType = doc.get("activityType");
    if (typeof activityType === "string" && activityType.toLowerCase().includes("run")) {
      runCount++;
    }
    const dist = doc.get("distanceMiles");
    if (typeof dist === "number" && Number.isFinite(dist) && dist > 0) {
      totalDistanceMiles += dist;
    }
    const dur = doc.get("durationSeconds");
    if (typeof dur === "number" && Number.isFinite(dur) && dur > 0) {
      totalDurationSeconds += dur;
    }
    intervalRows.push({
      id: doc.id,
      startMs,
      endMs,
      updated: formatUpdateTime(doc.updateTime),
    });
  }
  intervalRows.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
  const intervalsDigest = digest(intervalRows);

  // 2. Read-only scan of plans and workoutOverrides (redacted IDs + updateTime only)
  const [plansSnap, overridesSnap] = await Promise.all([
    legacyDb.collection(`users/${ownerUid}/plans`).select("updatedAt").limit(200).get(),
    legacyDb.collection(`users/${ownerUid}/workoutOverrides`).select("updatedAt").limit(500).get(),
  ]);
  const planRows = plansSnap.docs
    .map((d) => ({ id: d.id, updated: formatUpdateTime(d.updateTime) }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const overrideRows = overridesSnap.docs
    .map((d) => ({ id: d.id, updated: formatUpdateTime(d.updateTime) }))
    .sort((a, b) => a.id.localeCompare(b.id));

  // 3. Read-only scan of malignant-metro/training-garmin-private (pilot/claims/tombstones)
  const privatePaths: ReadonlyArray<readonly [string, string]> = [
    ["pilotWorkouts", `garminPrivate/${ownerUid}/workouts`],
    ["pilotClaims", `garminPrivate/${ownerUid}/workoutClaims`],
    ["pilotMappings", `garminPrivate/${ownerUid}/activityMappings`],
    ["pilotAliases", `garminPrivate/${ownerUid}/activityAliases`],
    ["pilotJournal", `garminPrivate/${ownerUid}/publicationJournal`],
    ["pilotJobs", `garminPrivate/${ownerUid}/publicationJobs`],
    ["r1Commands", `${ownerRoot(ownerUid)}/commands`],
    ["r1Claims", `${ownerRoot(ownerUid)}/claims`],
    ["r1Tombstones", `${ownerRoot(ownerUid)}/tombstones`],
    ["directClaims", "garminDirectClaims"],
  ];

  const counts: Record<string, number> = {};
  let privateReadTimeMs = 0;
  for (const [label, path] of privatePaths) {
    const snap = await privateDb.collection(path).select().limit(50).get();
    counts[label] = snap.docs.length;
    privateReadTimeMs = Math.max(privateReadTimeMs, clockToMillis(snap.readTime, Math.floor));
  }
  const clean = Object.values(counts).every((n) => n === 0);

  const ownerUidHash = createHash("sha256").update(ownerUid).digest("hex");
  const retirementDigest = digest([
    "gar-r1-03-baseline-retirement-v1",
    ownerUidHash,
    readTimeMs,
    intervalsDigest,
    counts,
  ]);

  return Object.freeze({
    v: "gar-r1-03-baseline-1" as const,
    capturedAt: new Date(now()).toISOString(),
    project: "malignant-metro" as const,
    ownerUidHash,
    pinnedActivity: BASELINE_PINNED_ACTIVITY,
    defaultDatabase: Object.freeze({
      databaseId: "(default)" as const,
      readTimeMs,
      workoutCount: intervalRows.length,
      runCount,
      overlapCount: 0 as const,
      totalDistanceMiles: Math.round(totalDistanceMiles * 1000) / 1000,
      totalDurationSeconds: Math.round(totalDurationSeconds * 1000) / 1000,
      intervalsDigest,
      planCount: planRows.length,
      plansDigest: digest(planRows),
      overrideCount: overrideRows.length,
      overridesDigest: digest(overrideRows),
    }),
    privateDatabase: Object.freeze({
      databaseId: "training-garmin-private" as const,
      readTimeMs: privateReadTimeMs,
      counts: Object.freeze(counts),
      clean,
    }),
    retirementDigest,
  });
}

export function writeBaselineFile(
  outPath: string,
  summary: SupervisedBaselineSummary,
  options?: { allowTempDir?: boolean },
): string {
  const safe = assertPathOutsideGitTree(outPath, options);
  const parent = dirname(safe);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  writeFileSync(safe, JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
  chmodSync(safe, 0o600);
  return safe;
}

function parseFlag(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx === -1 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

async function main() {
  const argv = process.argv.slice(2);
  const ownerUid = parseFlag(argv, "--owner-uid");
  const out = parseFlag(argv, "--out");
  if (!ownerUid || !out) {
    throw Error(
      "Usage: captureSupervisedBaseline.mts --owner-uid <uid> --out <path-outside-git>",
    );
  }
  const safeOut = assertPathOutsideGitTree(out);
  const { Firestore } = await import("@google-cloud/firestore");
  const legacyDb = new Firestore({ projectId: "malignant-metro", databaseId: "(default)" });
  const privateDb = new Firestore({
    projectId: "malignant-metro",
    databaseId: "training-garmin-private",
  });
  try {
    const summary = await captureSupervisedBaseline({
      ownerUid,
      legacyDb: legacyDb as unknown as ReadOnlyFirestoreLike,
      privateDb: privateDb as unknown as ReadOnlyFirestoreLike,
    });
    writeBaselineFile(safeOut, summary);
    process.stdout.write(
      JSON.stringify({
        ok: true,
        out: safeOut,
        workoutCount: summary.defaultDatabase.workoutCount,
        overlapCount: summary.defaultDatabase.overlapCount,
        privateClean: summary.privateDatabase.clean,
        retirementDigest: summary.retirementDigest,
      }) + "\n",
    );
  } finally {
    await Promise.all([legacyDb.terminate(), privateDb.terminate()]);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    process.stderr.write(
      `captureSupervisedBaseline error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
}
