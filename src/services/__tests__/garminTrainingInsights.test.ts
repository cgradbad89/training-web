import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRacePredictionEvidenceReader, type RacePredictionFixture } from "@/lib/garmin/racePredictionEvidence";
import type { Race } from "@/types/race";
import type { RunningPlan } from "@/types/plan";
import { hybridAthlete } from "@/utils/__tests__/fixtures/hybridFixture";
import { buildPlanAdherence } from "@/utils/planAdherence";
import { computeCurrentFitness } from "@/utils/performance/hybridCurrentFitness";
import { estimateRaceDayForecast } from "@/utils/performance/raceDayForecast";
import { evaluateRacePerformance } from "@/utils/racePerformance";
import { buildDailyLoadMap, buildLoadEwmaSeries } from "@/utils/trainingLoadSeries";
import { createExerciseLoadReport } from "../exerciseLoadReporting";
import { createGarminTrainingInsights } from "../garminTrainingInsights";

const ownerUid = "fictional-athlete";
type Request = Parameters<ReturnType<typeof createRacePredictionEvidenceReader>>[0];
const target = { kind: "generic-current-fitness", distanceMeters: 5_000 } as const;
const asOf = "2026-11-07T17:00:00.000Z";
const request: Request = { target, asOf, ownerUid };
const prediction = (input: Request, patch: Partial<RacePredictionFixture> = {}): RacePredictionFixture => ({
  ownerUid: input.ownerUid, target: input.target, methodVersion: "invented-prediction-v1", evidenceRef: "fixture-evidence-2", revision: 2,
  observedAt: "2026-11-07T16:00:00.000Z", availableAt: asOf, finishSeconds: 1250, ...patch,
});

function fixtureReader() {
  return {
    mode: "synthetic" as const, maxAgeMs: 60 * 60 * 1000,
    read: vi.fn(async (input: Request): Promise<RacePredictionFixture | null> => prediction(input)),
    validationRef: vi.fn((): string | null => "fixture-independent-validation"),
    authorizationRef: vi.fn((): string | null => "fixture-authority"),
  };
}

const plan: RunningPlan = {
  id: "fictional-custom-plan", name: "Custom March HM", startDate: "2026-10-12", status: "active", isActive: true,
  createdAt: "2026-09-01", updatedAt: "2026-10-11",
  weeks: Array.from({ length: 19 }, (_, weekIndex) => ({
    weekNumber: weekIndex + 1,
    entries: [{ id: "custom-saturday-" + weekIndex, weekIndex, weekday: 6, dayOfWeek: 5, distanceMiles: 8 + weekIndex * 0.1 }],
  })),
};
const upcomingRace: Pick<Race, "id" | "name" | "raceDate" | "raceDistance"> = {
  id: "march-race", name: "March course", raceDate: "2027-03-20", raceDistance: "halfMarathon",
};
const raceCourse = { raceId: upcomingRace.id, courseRef: "fictional-hilly-course", courseRevision: "v2" };
const athlete = hybridAthlete({ longRunMiles: 8, asOf });
const legacy = {
  ownerUid, asOf, timeZone: athlete.timeZone, plan, upcomingRace, raceCourse,
  load: null, currentFitness: computeCurrentFitness(athlete),
  historicalRaceReports: [evaluateRacePerformance({ ...athlete, asOf: "2026-11-06T17:00:00Z", asOfMode: "historical" })],
  futureRaceDayForecast: estimateRaceDayForecast(athlete, { raceDate: upcomingRace.raceDate, plan, model: "v1.1" }),
  legacyLoadTrend: buildLoadEwmaSeries(buildDailyLoadMap(athlete.workouts), new Date(2026, 10, 1), new Date(2026, 10, 7)),
};

describe("synthetic race prediction evidence", () => {
  it("defaults disabled and selects simulated primary only with both scoped decisions", async () => {
    expect(await createRacePredictionEvidenceReader()(request)).toEqual({ state: "disabled" });
    const fixtures = fixtureReader();
    const read = createRacePredictionEvidenceReader(fixtures);
    fixtures.validationRef.mockReturnValueOnce(null);
    expect(await read(request)).toMatchObject({ state: "unqualified" });
    expect(fixtures.authorizationRef).not.toHaveBeenCalled();
    fixtures.authorizationRef.mockReturnValueOnce(null);
    expect(await read(request)).toMatchObject({ state: "unqualified" });
    expect(await read(request)).toMatchObject({ state: "synthetic-primary", validationRef: "fixture-independent-validation",
      authorizationRef: "fixture-authority", evidence: { source: "garmin", qualification: "unqualified", target,
        observedAt: "2026-11-07T16:00:00.000Z", availableAt: asOf, finishSeconds: 1250 } });
  });

  it("prevents stale and future evidence from becoming primary and surfaces missing or failed source reads", async () => {
    const fixtures = fixtureReader();
    const read = createRacePredictionEvidenceReader(fixtures);
    fixtures.read.mockResolvedValueOnce(prediction(request, { observedAt: "2026-11-07T15:59:59.999Z" }));
    expect(await read(request)).toMatchObject({ state: "stale" });
    fixtures.read.mockResolvedValueOnce(prediction(request, { availableAt: "2026-11-07T17:00:00.001Z" }));
    expect(await read(request)).toEqual({ state: "failed" });
    fixtures.read.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("fixture read failure"));
    expect(await read(request)).toEqual({ state: "missing" });
    expect(await read(request)).toEqual({ state: "failed" });
    expect(fixtures.validationRef).not.toHaveBeenCalled();
    expect(fixtures.authorizationRef).not.toHaveBeenCalled();
  });

  it("requires the exact owner, target kind, distance, race, course version, and a positive time", async () => {
    const fixtures = fixtureReader();
    const read = createRacePredictionEvidenceReader(fixtures);
    const course = { kind: "course-current-prediction", distanceMeters: 21_097.5, ...raceCourse } as const;
    const courseRequest: Request = { ...request, target: course };
    for (const invalid of [
      { ownerUid: "another-owner" }, { finishSeconds: 0 }, { target }, { target: { ...course, distanceMeters: 5000 } },
      { target: { ...course, raceId: "another-race" } }, { target: { ...course, courseRef: "another-course" } },
      { target: { ...course, courseRevision: "v1" } },
    ]) {
      fixtures.read.mockResolvedValueOnce(prediction(courseRequest, invalid));
      expect(await read(courseRequest)).toEqual({ state: "failed" });
    }
    expect(await read(courseRequest)).toMatchObject({ state: "synthetic-primary", evidence: { target: course } });
  });
});

describe("read composition for the four approved areas", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "preview");
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", "true");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("passes through existing gated results and applies no new release gate to unavailable results", async () => {
    const read = createGarminTrainingInsights();
    const result = await read(legacy);
    expect(result.health.trainingLoad).toBeNull();
    expect(result.weeklyDashboard.upcomingRace).toBe(upcomingRace);
    expect(result.personalInsights.legacyCurrentFitness).toBe(legacy.currentFitness);
    expect(result.personalInsights.currentFitness.map(row => row.distanceMeters)).toEqual([5000, 16093.44, 21097.5, 42195]);
    expect(result.personalInsights.historicalRaceReports).toBe(legacy.historicalRaceReports);
    expect(result.personalInsights.legacyLoadTrend).toBe(legacy.legacyLoadTrend);
    expect(result.planInsights.currentCoursePrediction).toEqual({ state: "disabled" });
    expect(result.planInsights.plan).toBe(plan);
    expect(result.planInsights.futureRaceDayForecast).toBe(legacy.futureRaceDayForecast);
    const withheld = await read({ ...legacy, futureRaceDayForecast: null, currentFitness: null, historicalRaceReports: [], legacyLoadTrend: null });
    expect(withheld.personalInsights.currentFitness).toEqual([]);
    expect(withheld.planInsights.futureRaceDayForecast).toBeNull();
  });

  it("passes one source-qualified load view to Health and Dashboard for the same owner and clock", async () => {
    const read = createGarminTrainingInsights();
    const load = await createExerciseLoadReport()({ ownerUid, asOf, timeZone: legacy.timeZone, scope: "all-activities",
      startDate: "2026-11-07", endDate: "2026-11-07", completeRosterDates: new Set(), workouts: [], maxHr: 190, restingHr: 55 });
    const result = await read({ ...legacy, load });
    expect(result.health.trainingLoad).toBe(load);
    expect(result.weeklyDashboard.trainingLoad).toBe(load);
    await expect(read({ ...legacy, load: { ...load, ownerUid: "other-owner" } })).rejects.toThrow("must share an owner");
    await expect(read({ ...legacy, load: { ...load, asOf: "2026-11-05T17:00:00Z" } })).rejects.toThrow("and cutoff");
  });

  it("does not read Garmin predictions when the existing race display gate is closed", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", "false");
    const fixtures = fixtureReader();
    const read = createGarminTrainingInsights(fixtures);
    const result = await read({ ...legacy, currentFitness: null, historicalRaceReports: [], futureRaceDayForecast: null });
    expect(fixtures.read).not.toHaveBeenCalled();
    expect(result.personalInsights.currentFitness).toEqual([]);
    expect(result.planInsights.currentCoursePrediction).toBeNull();
    expect(result.planInsights.futureRaceDayForecast).toBeNull();
  });

  it("keeps synthetic generic, course and future-day numbers distinct and preserves custom plan matching and historical evidence", async () => {
    const fixtures = fixtureReader();
    fixtures.read.mockImplementation(async input => prediction(input, {
      finishSeconds: input.target.kind === "course-current-prediction" ? 8111 : 7272,
    }));
    const read = createGarminTrainingInsights(fixtures);

    const planBefore = structuredClone(plan);
    const adherenceOptions = { maxHr: 190, restingHr: 55 };
    const adherenceBefore = buildPlanAdherence(plan, [...athlete.workouts], adherenceOptions);
    const before = structuredClone(legacy.historicalRaceReports);
    const result = await read(legacy);
    const half = result.personalInsights.currentFitness.find(row => row.distanceMeters === 21097.5);
    expect(half).toMatchObject({ primary: "synthetic-garmin", garmin: { state: "synthetic-primary",
      evidence: { finishSeconds: 7272, target: { kind: "generic-current-fitness" } } } });
    const tenMile = result.personalInsights.currentFitness.find(row => row.distanceMeters === 16093.44);
    expect(tenMile).toMatchObject({ legacy: { id: "10mi" }, garmin: null });
    expect(result.personalInsights.currentFitness.find(row => row.distanceMeters === 10000)).toMatchObject({
      legacy: null, primary: "synthetic-garmin",
    });
    expect(result.planInsights.currentCoursePrediction).toMatchObject({ state: "synthetic-primary", evidence: {
      finishSeconds: 8111, target: { kind: "course-current-prediction", ...raceCourse },
    } });
    expect(result.planInsights.futureRaceDayForecast).toMatchObject({
      version: "experimental-raceday-forecast-v2", status: "provisional", raceDate: upcomingRace.raceDate,
    });
    expect(result.planInsights.futureRaceDayForecast?.seconds).not.toBeNull();
    expect(result.planInsights.futureRaceDayForecast).toEqual(estimateRaceDayForecast(athlete, { raceDate: upcomingRace.raceDate, plan, model: "v1.1" }));
    expect(result.personalInsights.historicalRaceReports).toEqual(before);
    expect(result.planInsights.plan).toEqual(planBefore);
    expect(buildPlanAdherence(plan, [...athlete.workouts], adherenceOptions)).toEqual(adherenceBefore);
    expect(fixtures.read.mock.calls.map(([r]) => r.target.kind)).toEqual([
      "generic-current-fitness", "generic-current-fitness", "generic-current-fitness", "generic-current-fitness", "course-current-prediction",
    ]);
  });

  it("keeps exact-distance legacy precedence if evidence is unqualified and never guesses a course", async () => {
    const fixtures = fixtureReader();
    fixtures.validationRef.mockReturnValue(null);
    const read = createGarminTrainingInsights(fixtures);
    const unqualified = await read({ ...legacy, raceCourse: { ...raceCourse, raceId: "other-race" } });
    expect(unqualified.personalInsights.currentFitness.find(row => row.distanceMeters === 10000)).toMatchObject({
      garmin: { state: "unqualified" }, legacy: null, primary: null,
    });
    expect(unqualified.personalInsights.currentFitness.find(row => row.distanceMeters === 21097.5)).toMatchObject({
      garmin: { state: "unqualified" }, primary: "training-web",
    });
    expect(unqualified.planInsights.currentCoursePrediction).toBeNull();
    expect(fixtures.read).toHaveBeenCalledTimes(4);
    const past = await read({ ...legacy, upcomingRace: { ...upcomingRace, raceDate: "2026-11-06" } });
    expect(past.weeklyDashboard.upcomingRace).toBeNull();
    expect(past.planInsights.currentCoursePrediction).toBeNull();
    expect(past.personalInsights.historicalRaceReports).toBe(legacy.historicalRaceReports);
  });
});
