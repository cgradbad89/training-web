/**
 * One-off, OWNER-RUN script: append one ring-goal version that applies from
 * 2026-11-30, the first day the ring values come from Garmin.
 *
 *   active calories 500 (Sunday 400) · steps 10,000 · sleep 8 h · weekly intensity 150
 *
 * exercise_mins and stand_hours are copied from the version in effect on that
 * date. healthGoals is append-only: nothing is updated or deleted, and earlier
 * days keep their own goals. The script stops if a later version exists.
 *
 *   Dry-run (writes NOTHING):    npm run goals:garmin-rings:dry
 *   Commit (creates one doc):    npm run goals:garmin-rings:commit
 *
 * Credentials match the other owner-run scripts: FIREBASE_SERVICE_ACCOUNT_JSON
 * from process.env, else from `.env.local` in the current directory. It is
 * never printed. Committing twice writes once.
 */
import { readFileSync } from "node:fs";
import admin from "firebase-admin";
import { DEFAULT_GOALS } from "../src/lib/ringMath";
import type { DayOfWeekGoals, HealthGoalVersion } from "../src/types/healthGoal";
import { stripUndefined } from "../src/utils/stripUndefined";

export const TARGET_UID = "eR9gJQK1eBflP9syhPRtPbiF6Kh2";
export const EFFECTIVE_FROM = "2026-11-30";
/** A fixed ID, so a repeated or concurrent commit cannot create a second version. */
export const GOAL_DOC_ID = `garmin-rings-${EFFECTIVE_FROM}`;

const everyDay = (value: number): DayOfWeekGoals =>
  ({ mon: value, tue: value, wed: value, thu: value, fri: value, sat: value, sun: value });

/** The same rule resolveGoalForDate uses: latest effectiveFrom, then latest createdAt. */
function versionInEffect(existing: HealthGoalVersion[], date: string): HealthGoalVersion | undefined {
  return existing.filter(version => version.effectiveFrom <= date)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.createdAt - b.createdAt).at(-1);
}

export function planRingGoalVersion(
  existing: HealthGoalVersion[], effectiveFrom: string,
): HealthGoalVersion | { blocked: string } {
  const later = existing.filter(version => version.effectiveFrom > effectiveFrom).map(version => version.effectiveFrom).sort();
  if (later.length) return { blocked: `A later version would replace these goals from its own date: ${later.join(", ")}` };
  const base = versionInEffect(existing, effectiveFrom)?.metrics;
  return {
    effectiveFrom,
    // Newer than any version saved for the same date, so this one is the one in effect.
    createdAt: Math.max(Date.now(), ...existing.map(version => version.createdAt + 1)),
    metrics: {
      steps: everyDay(10_000),
      exercise_mins: base?.exercise_mins ?? everyDay(DEFAULT_GOALS.exercise_mins),
      move_calories: { ...everyDay(500), sun: 400 },
      stand_hours: base?.stand_hours ?? everyDay(DEFAULT_GOALS.stand_hours),
      sleep_total_hours: everyDay(8),
    },
    intensity_minutes_weekly: 150,
  };
}

/** Load the service account in code only. Same lookup as backfillHrTargets20261118.ts. */
function loadServiceAccount(): Record<string, unknown> {
  // JSON.parse quotes its input in the error, so its error is not passed on.
  const parse = (value: string) => {
    try { return JSON.parse(value); } catch { throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON"); }
  };
  const fromEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (fromEnv) return parse(fromEnv);
  const line = readFileSync(".env.local", "utf8").split("\n").find(l => l.startsWith("FIREBASE_SERVICE_ACCOUNT_JSON="));
  if (!line) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON not found in the environment or in .env.local");
  let val = line.slice("FIREBASE_SERVICE_ACCOUNT_JSON=".length).trim();
  if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) val = val.slice(1, -1);
  return parse(val);
}

function getDb(): admin.firestore.Firestore {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(loadServiceAccount() as admin.ServiceAccount) });
  }
  return admin.firestore();
}

export type RingGoalRun = { outcome: "dry" | "created" | "already-saved" | "blocked" };

export async function runSetGarminRingGoals(opts: { commit?: boolean; db?: admin.firestore.Firestore } = {}): Promise<RingGoalRun> {
  const db = opts.db ?? getDb();
  const versions = db.collection(`users/${TARGET_UID}/healthGoals`);
  const target = versions.doc(GOAL_DOC_ID);
  // Reading and creating in one transaction, so a version saved meanwhile is seen.
  return db.runTransaction(async tx => {
    const saved = (await tx.get(versions)).docs.map(doc => ({ id: doc.id, version: doc.data() as HealthGoalVersion }));
    console.log(`${opts.commit ? "COMMIT" : "DRY-RUN"}: ${saved.length} saved ring-goal version(s)`);
    for (const { id, version } of saved) console.log(`  ${id} ${JSON.stringify(version)}`);
    if (saved.some(({ id }) => id === GOAL_DOC_ID)) {
      console.log(`${GOAL_DOC_ID} is already saved. Nothing to write.`);
      return { outcome: "already-saved" };
    }
    const plan = planRingGoalVersion(saved.map(({ version }) => version), EFFECTIVE_FROM);
    if ("blocked" in plan) {
      console.log(`BLOCKED: ${plan.blocked}`);
      return { outcome: "blocked" };
    }
    console.log(`  new: ${GOAL_DOC_ID} ${JSON.stringify(plan)}`);
    if (!opts.commit) return { outcome: "dry" };
    tx.create(target, stripUndefined(plan));
    return { outcome: "created" };
  });
}
