/**
 * Tests + env-gated runner for scripts/set-garmin-ring-goals.ts. The runners are
 * SKIPPED unless GARMIN_RING_GOALS is set, so `npm test` never touches Firestore.
 *
 *   Dry-run (writes nothing):  npm run goals:garmin-rings:dry
 *   Commit (creates one doc):  npm run goals:garmin-rings:commit
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import { resolveGoalForDate } from "../src/lib/ringMath";
import type { DayOfWeekGoals, HealthGoalVersion } from "../src/types/healthGoal";
import { EFFECTIVE_FROM, GOAL_DOC_ID, planRingGoalVersion, runSetGarminRingGoals } from "./set-garmin-ring-goals";

const week = (value: number): DayOfWeekGoals => ({ mon: value, tue: value, wed: value, thu: value, fri: value, sat: value, sun: value + 1 });
const version = (effectiveFrom: string, createdAt: number, base: number): HealthGoalVersion => ({ effectiveFrom, createdAt,
  metrics: { steps: week(base), exercise_mins: week(base + 10), move_calories: week(base + 20), stand_hours: week(base + 30),
    sleep_total_hours: week(base + 40) } });

function planned(existing: HealthGoalVersion[]) {
  const plan = planRingGoalVersion(existing, EFFECTIVE_FROM);
  if ("blocked" in plan) throw Error(plan.blocked);
  return plan;
}

describe("planRingGoalVersion", () => {
  const existing = [version("2026-10-01", 5, 100), version("2026-11-01", 6, 200), version("2026-11-01", 9, 300)];

  it("sets the approved goals and copies the rest from the version in effect", () => {
    const plan = planned(existing);
    expect(plan).toMatchObject({ effectiveFrom: "2026-11-30", intensity_minutes_weekly: 150 });
    expect(plan.metrics.exercise_mins).toEqual(week(310));
    expect(plan.metrics.stand_hours).toEqual(week(330));
    expect(plan.metrics.move_calories).toEqual({ mon: 500, tue: 500, wed: 500, thu: 500, fri: 500, sat: 500, sun: 400 });
  });

  it("changes goals from 2026-11-30 and not before", () => {
    const all = [...existing, planned(existing)];
    expect(resolveGoalForDate(all, "steps", "2026-11-28")).toBe(300);
    expect(resolveGoalForDate(all, "move_calories", "2026-11-29")).toBe(321);
    expect(resolveGoalForDate(all, "steps", "2026-11-30")).toBe(10_000);
    expect(resolveGoalForDate(all, "move_calories", "2026-12-05")).toBe(500);
    expect(resolveGoalForDate(all, "move_calories", "2026-12-06")).toBe(400);
    expect(resolveGoalForDate(all, "sleep_total_hours", "2026-12-06")).toBe(8);
  });

  it("wins over a version already saved for the same date", () => {
    const sameDay = version(EFFECTIVE_FROM, Date.now() + 1e9, 700);
    const plan = planned([...existing, sameDay]);
    expect(resolveGoalForDate([...existing, sameDay, plan], "steps", EFFECTIVE_FROM)).toBe(10_000);
    expect(plan.metrics.exercise_mins).toEqual(sameDay.metrics.exercise_mins);
  });

  it("uses the app defaults when nothing was saved", () => {
    expect(planned([]).metrics).toMatchObject({ exercise_mins: { mon: 30, sun: 30 }, stand_hours: { mon: 12 } });
  });

  it("is blocked by a later version", () => {
    expect(planRingGoalVersion([...existing, version("2026-12-15", 1, 1)], EFFECTIVE_FROM))
      .toEqual({ blocked: expect.stringContaining("2026-12-15") });
  });
});

describe("runSetGarminRingGoals", () => {
  beforeEach(() => { vi.spyOn(console, "log").mockImplementation(() => {}); });
  function memory(seed: [string, HealthGoalVersion][]) {
    const docs = new Map(seed);
    const db = {
      collection: () => ({ doc: (id: string) => ({ id }) }),
      runTransaction: (work: (tx: unknown) => unknown) => work({
        get: async () => ({ docs: [...docs].map(([id, value]) => ({ id, data: () => value })) }),
        create: ({ id }: { id: string }, value: HealthGoalVersion) => {
          if (docs.has(id)) throw Error("already exists");
          docs.set(id, value);
        },
      }),
    } as unknown as Firestore;
    return { db, docs };
  }

  it("writes nothing on a dry run and once across two commits", async () => {
    const old = version("2026-10-01", 5, 100);
    const { db, docs } = memory([["old", old]]);
    expect(await runSetGarminRingGoals({ db })).toEqual({ outcome: "dry" });
    expect(docs.size).toBe(1);
    expect(await runSetGarminRingGoals({ db, commit: true })).toEqual({ outcome: "created" });
    const saved = structuredClone(docs.get(GOAL_DOC_ID));
    expect(await runSetGarminRingGoals({ db, commit: true })).toEqual({ outcome: "already-saved" });
    expect([docs.size, docs.get(GOAL_DOC_ID), docs.get("old")]).toEqual([2, saved, old]);
  });

  it("writes nothing when a later version exists", async () => {
    const { db, docs } = memory([["later", version("2026-12-01", 5, 100)]]);
    expect(await runSetGarminRingGoals({ db, commit: true })).toEqual({ outcome: "blocked" });
    expect(docs.size).toBe(1);
  });
});

const MODE = process.env.GARMIN_RING_GOALS;

it.skipIf(MODE !== "dry")("DRY-RUN: list saved versions and the new one (writes nothing)", async () => {
  expect(["dry", "already-saved", "blocked"]).toContain((await runSetGarminRingGoals()).outcome);
}, 120_000);

it.skipIf(MODE !== "commit")("COMMIT: create the 2026-11-30 version", async () => {
  expect(["created", "already-saved"]).toContain((await runSetGarminRingGoals({ commit: true })).outcome);
}, 120_000);
