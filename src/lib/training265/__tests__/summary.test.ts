import { describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { PlannedRunEntry, PlannedWorkoutEntry } from "@/types/plan";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { selectActiveRunningPlan, selectActiveWorkoutPlan } from "@/utils/activePlans";
import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";
import { buildCalendarEvents } from "@/utils/planCalendar";
import { normalizePlanDocument } from "@/utils/planDocument";
import { plannedRunningWeek } from "@/utils/plannedWeekTotals";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { readTraining265Summary, unavailableSummary, type Training265Reader } from "../summary";

const owner = "synthetic-owner";
const monday = "2026-12-07";
const createdAt = "2026-12-01T00:00:00.000Z";
const signal = new AbortController().signal;
const instant = "2026-12-10T15:00:00Z";

function run(id: string, weekIndex: number, weekday: number, distanceMiles = 5): PlannedRunEntry {
  return { id, weekIndex, weekday, dayOfWeek: weekday - 1, distanceMiles, runType: "outdoor", description: "private description" };
}

function cross(id: string, weekday: number, category: PlannedWorkoutEntry["category"], completed: boolean): PlannedWorkoutEntry {
  return { id, weekIndex: 0, weekday, dayOfWeek: weekday - 1, type: "workout", category, completed, exercises: [] };
}

function plan(id: string, weeks: PlannedRunEntry[][], fields: Record<string, unknown> = {}) {
  return {
    id, data: {
      startDate: monday, createdAt, isActive: true, notes: "private notes",
      weeks: weeks.map((entries, i) => ({ weekNumber: i + 1, entries })),
      ...fields,
    },
  };
}

function workout(id: string, date: string, distanceMiles: number, fields: Partial<HealthWorkout> = {}): HealthWorkout {
  return {
    workoutId: id, startDate: new Date(date), activityType: "running", displayType: "Run",
    isRunLike: true, distanceMiles, durationSeconds: 1800, ...fields,
  } as HealthWorkout;
}

function override(workoutId: string, fields: Partial<WorkoutOverride>): WorkoutOverride {
  return {
    workoutId, userId: owner, isExcluded: false, excludedAt: null, excludedReason: null,
    distanceMilesOverride: null, durationSecondsOverride: null, runTypeOverride: null, updatedAt: createdAt, ...fields,
  };
}

function race(id: string, raceDate: string, isActive: boolean, name = "Example Half") {
  return { id, data: { createdAt, raceDate, isActive, name, notes: "private race notes", raceDistance: "half" } };
}

function reader() {
  return {
    readPlans: vi.fn<Training265Reader["readPlans"]>().mockResolvedValue([]),
    readMatchingInputs: vi.fn<Training265Reader["readMatchingInputs"]>().mockResolvedValue({ workouts: [], overrides: {} }),
    readRaces: vi.fn<Training265Reader["readRaces"]>().mockResolvedValue([]),
  };
}

function summary(source: Training265Reader, now = instant) {
  return readTraining265Summary(source, owner, new Date(now), signal);
}

describe("Training 265 canonical summary", () => {
  it("agrees with the full calendar input, including override distance, exclusions and same-day allocation order", async () => {
    const source = reader();
    const plans = [
      plan("private-run-plan", [[
        { ...run("z-first", 0, 4), workoutType: "easy" },
        { ...run("a-second", 0, 4, 8), workoutType: "tempo" },
        { ...run("rest", 0, 4, 0.25), runType: "rest" },
        { ...run("future", 0, 6, 10), workoutType: "long" },
      ]]),
      plan("private-cross-plan", [], {
        planType: "workout", status: "active",
        weeks: [{ weekNumber: 1, entries: [cross("z-yoga", 4, "yoga", true), cross("a-cycling", 4, "cycling", false)] }],
      }),
      plan("ignored-duplicate-active", [[run("ignored", 0, 4, 100)]]),
    ];
    const workouts = [
      workout("ignored-excluded", "2026-12-10T22:00:00Z", 10),
      workout("ignored-withdrawn", "2026-12-10T21:30:00Z", 10, { publicationStatus: "withdrawn" }),
      workout("actual-first", "2026-12-10T21:00:00Z", 1),
      workout("actual-second", "2026-12-10T20:00:00Z", 1),
    ];
    const overrides = {
      "ignored-excluded": override("ignored-excluded", { isExcluded: true }),
      "actual-first": override("actual-first", { distanceMilesOverride: 4.25 }),
    };
    source.readPlans.mockResolvedValue(plans);
    source.readMatchingInputs.mockResolvedValue({ workouts, overrides });
    source.readRaces.mockResolvedValue([race("race-id", "2027-03-20", true)]);

    const normalized = plans.map(({ id, data }) => normalizePlanDocument(id, data));
    const running = selectActiveRunningPlan(normalized)!;
    const crossTraining = selectActiveWorkoutPlan(normalized)!;
    const calendar = buildCalendarEvents([running, crossTraining], selectEffectiveWorkouts(workouts, overrides), overrides)
      .filter((event) => toLocalIsoDate(event.date) === "2026-12-10");
    expect(calendar.map((event) => "status" in event ? event.status : "completed" in event && event.completed))
      .toEqual(["met", "partial", true, false]);

    const result = await summary(source);
    expect(result).toEqual({
      schemaVersion: 1, generatedAt: "2026-12-10T15:00:00.000Z", expiresAt: "2026-12-11T05:00:00.000Z",
      timeZone: "America/New_York", localDate: "2026-12-10", weekStart: monday,
      planStatus: "available",
      weeklyPlannedMeters: Math.round(plannedRunningWeek(running, parseLocalDate(monday)).miles * 1609.344),
      today: [
        { kind: "run", type: "easy", distanceMeters: 8047, status: "completed" },
        { kind: "run", type: "tempo", distanceMeters: 12875, status: "completed_partial" },
        { kind: "cross_training", type: "yoga", distanceMeters: null, status: "completed" },
        { kind: "cross_training", type: "cycling", distanceMeters: null, status: "planned" },
      ],
      nextRun: { date: "2026-12-12", type: "long", distanceMeters: 16093 },
      race: { name: "Example Half", date: "2027-03-20" },
    });
    expect(JSON.stringify(result)).not.toMatch(/private|workoutId|actual-first|ignored|z-first|race-id|overrides/);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(2048);
    expect(source.readMatchingInputs).toHaveBeenCalledExactlyOnceWith(owner, signal);
  });

  it("needs the Sunday before a Monday window, unless the exact-day pass reserves it", async () => {
    const source = reader();
    const priorSunday = workout("sunday-late", "2026-12-07T02:30:00Z", 5);
    source.readMatchingInputs.mockResolvedValue({ workouts: [priorSunday], overrides: {} });
    const now = "2026-12-14T04:30:00Z"; // Sunday, Dec. 13 in Eastern time
    source.readPlans.mockResolvedValue([plan("previous", [[run("today", 0, 7)], [run("next", 1, 1)]])]);
    expect((await summary(source, now)).nextRun?.date).toBe("2026-12-14");

    const mondayNow = "2026-12-07T05:01:00Z";
    source.readPlans.mockResolvedValue([plan("next", [[], [run("today", 1, 1)]], { startDate: "2026-11-30" })]);
    expect((await summary(source, mondayNow)).today?.[0].status).toBe("completed");
    source.readMatchingInputs.mockResolvedValueOnce({ workouts: [], overrides: {} });
    expect((await summary(source, mondayNow)).today?.[0].status).toBe("planned");
    source.readPlans.mockResolvedValue([plan("exact", [[run("sunday", 0, 7)], [run("today", 1, 1)]], { startDate: "2026-11-30" })]);
    expect((await summary(source, mondayNow)).today?.[0].status).toBe("planned");
  });

  it("uses Eastern Sunday night and removes a matched future run from nextRun", async () => {
    const source = reader();
    source.readPlans.mockResolvedValue([plan("run", [
      [run("sun", 0, 7, 9)], [run("mon", 1, 1), run("wed", 1, 3)],
    ])]);
    source.readMatchingInputs.mockResolvedValue({
      // Sunday evening in Eastern, with a Monday exact match on the next civil day.
      workouts: [workout("mon", "2026-12-14T05:30:00Z", 5), workout("sun", "2026-12-14T03:30:00Z", 1)],
      overrides: {},
    });
    const result = await summary(source, "2026-12-14T04:45:00Z");
    expect(result).toMatchObject({
      weekStart: monday, localDate: "2026-12-13", expiresAt: "2026-12-14T05:00:00.000Z",
      today: [{ status: "completed_partial" }], nextRun: { date: "2026-12-16" },
    });
  });

  it("distinguishes a covered zero mile week, a week outside the active plan and no active plan", async () => {
    const source = reader();
    source.readPlans.mockResolvedValue([plan("rest", [[{ ...run("rest", 0, 4, 0), runType: "rest" }]])]);
    expect(await summary(source)).toMatchObject({ planStatus: "available", weeklyPlannedMeters: 0, today: [], nextRun: null });
    expect(await summary(source, "2026-12-14T12:00:00Z")).toMatchObject({
      planStatus: "available", weeklyPlannedMeters: null, today: [],
    });
    source.readPlans.mockResolvedValue([plan("inactive", [[run("draft-run", 0, 4)]], { status: "draft" })]);
    source.readMatchingInputs.mockClear();
    expect(await summary(source)).toMatchObject({ planStatus: "no_active_plan", weeklyPlannedMeters: null, today: [], nextRun: null });
    expect(source.readMatchingInputs).not.toHaveBeenCalled();
  });

  it("updates an edited schedule and rounds the canonical whole-week sum once", async () => {
    const source = reader();
    source.readPlans.mockResolvedValue([plan("run", [[run("removed", 0, 4, 0.001), run("kept", 0, 4, 0.001)]])]);
    expect(await summary(source)).toMatchObject({ weeklyPlannedMeters: 3, today: [{ distanceMeters: 2 }, { distanceMeters: 2 }] });
    source.readPlans.mockResolvedValue([plan("run", [[run("kept", 0, 4, 0.001)]])]);
    expect(await summary(source)).toMatchObject({ weeklyPlannedMeters: 2, today: [{ distanceMeters: 2, status: "planned" }] });
  });

  it("does not read actual workouts for a cross-training-only plan", async () => {
    const source = reader();
    source.readPlans.mockResolvedValue([plan("cross", [], {
      planType: "workout",
      weeks: [{ weekNumber: 1, entries: [cross("cross", 4, undefined, false)] }],
    })]);
    expect(await summary(source)).toMatchObject({
      planStatus: "available", weeklyPlannedMeters: null, nextRun: null,
      today: [{ kind: "cross_training", type: "workout", status: "planned", distanceMeters: null }],
    });
    expect(source.readMatchingInputs).not.toHaveBeenCalled();
  });

  it("only includes explicit race selections, including race day without a plan", async () => {
    const source = reader();
    source.readRaces.mockResolvedValueOnce([race("past", "2026-12-09", true), race("unselected", "2026-12-11", false)]);
    expect((await summary(source)).race).toBeNull();
    source.readRaces.mockResolvedValueOnce([race("today", "2026-12-10", true, "  Example\nHalf  " )]);
    expect(await summary(source)).toMatchObject({ planStatus: "no_active_plan", race: { name: "Example Half", date: "2026-12-10" } });
    source.readRaces.mockRejectedValueOnce(new Error("optional synthetic failure"));
    expect(await summary(source)).toMatchObject({ planStatus: "no_active_plan", race: null });
  });

  it.each([
    ["2026-03-08T04:45:00Z", "2026-03-07", "2026-03-02", "2026-03-08T05:00:00.000Z"],
    ["2026-03-08T05:00:00Z", "2026-03-08", "2026-03-02", "2026-03-09T04:00:00.000Z"],
    ["2026-03-09T03:45:00Z", "2026-03-08", "2026-03-02", "2026-03-09T04:00:00.000Z"],
    ["2026-03-09T04:00:00Z", "2026-03-09", "2026-03-09", "2026-03-10T04:00:00.000Z"],
    ["2026-11-01T04:00:00Z", "2026-11-01", "2026-10-26", "2026-11-02T05:00:00.000Z"],
    ["2026-11-02T04:45:00Z", "2026-11-01", "2026-10-26", "2026-11-02T05:00:00.000Z"],
    ["2026-11-02T05:00:00Z", "2026-11-02", "2026-11-02", "2026-11-03T05:00:00.000Z"],
  ])("resolves DST and week rollover at %s", async (now, localDate, weekStart, expiresAt) => {
    expect(await summary(reader(), now)).toMatchObject({ localDate, weekStart, expiresAt });
  });

  it("uses the immediate expiry and null data for unavailable summaries", () => {
    const result = unavailableSummary(new Date(instant));
    expect(result).toMatchObject({
      generatedAt: result.expiresAt, planStatus: "unavailable", weeklyPlannedMeters: null,
      today: null, nextRun: null, race: null,
    });
  });
});
