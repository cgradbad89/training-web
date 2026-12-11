import { expect, it, vi } from "vitest";
import { buildDailyHealthReport } from "@/lib/dailyHealthReporting";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { createOwnerDailyHealthReader, projectMeaActiveCalories } from "@/services/dailyHealth";
import type { DailyHealthMetric, ResolvedHealthDay } from "@/types/dailyHealth";
import type { GarminDailyEndpoint, GarminDailyResponse } from "../dailyHealthEndpoints";
import { createDailyHealthStore } from "../dailyHealthStore";
import { dailyHealthEvidence } from "./dailyHealthFixtures";
import { mockFirestore } from "./mockFirestore";

const uid = "qualification-owner";
vi.mock("@/lib/firebaseAdmin", () => ({ getAuth: () => ({
  verifyIdToken: async () => ({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true }),
}) }));
const date = "2040-06-10";
const midnight = Date.parse(date);
const dayMs = 86_400_000;
const observedAt = midnight + 2 * dayMs;
const binding = { uid, accountKey: "fixture-account", namespace: "fixture-data" };
const garmin = { provider: "garmin", supported: true } as const;
const request = new Request("https://fixture.invalid", { headers: { Authorization: "Bearer fixture" } });
const wellnessFields = {
  steps: "totalSteps", activeKcal: "activeKilocalories", restingKcal: "bmrKilocalories",
  totalKcal: "totalKilocalories", moderateMinutes: "moderateIntensityMinutes",
  vigorousMinutes: "vigorousIntensityMinutes", restingHr: "restingHeartRate",
} as const;

// Values in this table are endpoint fields (source seconds for duration, awake and stages).
const cases = {
  steps: [0, 200_000, [200_001, -1, 0.5]], activeKcal: [0, 50_000, [50_001, -1]],
  restingKcal: [0, 50_000, [50_001, -1]], totalKcal: [0, 50_000, [50_001, -1]],
  moderateMinutes: [0, 1560, [1561, -1, 0.5]], vigorousMinutes: [0, 1560, [1561, -1, 0.5]],
  weightedMinutes: [0, 1560, [1561, -1, 0.5]], restingHr: [20, 250, [19, 251, 22.5]],
  sleepHours: [1, 86_400, [0, 86_401, 1.5]], awakeMinutes: [0, 86_399, [-1, 86_400, 1.5]],
  sleepStart: [midnight - dayMs, midnight - 1000, [midnight - dayMs - 1, midnight, midnight - 0.5]],
  sleepEnd: [midnight, midnight + dayMs - 1000, [midnight - 1, midnight + dayMs, midnight + 0.5]],
  deepSleepSeconds: [0, 86_400, [-1, 86_401, 1.5]], lightSleepSeconds: [0, 86_400, [-1, 86_401, 1.5]],
  remSleepSeconds: [0, 86_400, [-1, 86_401, 1.5]], sleepScore: [0, 100, [-1, 101, 0.5]],
  overnightHrv: [1, 1000, [0, 1001, 1.5]], vo2Max: [1, 150, [0, 151]],
} as const satisfies Record<DailyHealthMetric, readonly [number, number, readonly number[]]>;

function response(metric: DailyHealthMetric, value: number): GarminDailyResponse {
  let endpoint: GarminDailyEndpoint;
  let row: Record<string, unknown>;
  if (Object.hasOwn(wellnessFields, metric) || metric === "weightedMinutes") {
    endpoint = "wellnessV1";
    row = { calendarDate: date, wellnessStartTimeGmt: date + "T00:00:00", wellnessStartTimeLocal: date + "T00:00:00",
      wellnessEndTimeGmt: "2040-06-11T00:00:00", wellnessEndTimeLocal: "2040-06-11T00:00:00" };
    if (metric === "weightedMinutes") Object.assign(row, { moderateIntensityMinutes: value, vigorousIntensityMinutes: value });
    else row[wellnessFields[metric as keyof typeof wellnessFields]] = value;
  } else if (metric === "overnightHrv") {
    endpoint = "hrvDay";
    row = { hrvSummary: { calendarDate: date, lastNightAvg: value } };
  } else if (metric === "vo2Max") {
    endpoint = "runningVo2";
    row = { generic: { calendarDate: date, vo2MaxPreciseValue: value, sport: "RUNNING" } };
  } else {
    endpoint = "sleepDay";
    const end = metric === "sleepEnd" ? value : midnight;
    const start = metric === "sleepStart" ? value : end - dayMs;
    const main = metric === "sleepHours" ? value : metric === "awakeMinutes" ? 86_400 - value : (end - start) / 1000;
    const night = { calendarDate: date, sleepWindowConfirmed: true, sleepFromDevice: true,
      sleepStartTimestampGMT: start, sleepStartTimestampLocal: start, sleepEndTimestampGMT: end, sleepEndTimestampLocal: end,
      sleepTimeSeconds: main, awakeSleepSeconds: metric === "awakeMinutes" ? value : undefined,
      sleepScores: metric === "sleepScore" ? { overall: { value } } : undefined,
      ...(metric.endsWith("SleepSeconds") ? { [metric]: value } : {}),
    };
    row = { dailySleepDTO: night };
  }
  return { query: { endpoint, startDate: date, endDate: date }, rows: [row] };
}

function expected(metric: DailyHealthMetric, value: number) {
  if (metric === "weightedMinutes") return value * 3;
  if (metric === "sleepHours") return value / 3600;
  if (metric === "awakeMinutes") return value / 60;
  return value;
}

function ownerResult(day: ResolvedHealthDay) {
  const reader = createOwnerDailyHealthReader({ reader: () => ({ ownerUid: uid,
    readDay: async label => ({ state: "ready", day: label === date ? day : { ...day, date: label,
      sleepMembership: { state: "vacant" }, metrics: {} } }), status: async () => ({ state: "disabled" }) }) });
  return reader(request, date, date);
}

it.each(Object.keys(cases) as DailyHealthMetric[])("qualifies %s at acquisition, storage, projection and consumption", async metric => {
  const evidence = dailyHealthEvidence(binding);
  const db = mockFirestore();
  const store = createDailyHealthStore({ fixture: true, firestore: db.firestore, scope: binding,
    owner: { uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true }, now: () => observedAt + 100,
    readEvidence: evidence.readEvidence });
  await store.appendPolicy({ version: "qualified", effectiveFrom: date, zone: "UTC", approvedAt: observedAt,
    metricOwners: { [metric]: garmin } });
  const [min, max, invalid] = cases[metric];
  for (const bad of [...invalid, NaN, Infinity]) {
    const receipt = evidence.provide({ sourceDate: date, observedAt, civilDay: "closed", responses: [response(metric, bad)] }, metric);
    expect(receipt.measurement.state).toBe("failed");
    await expect(store.recordObservation({ ...receipt, sequence: 1, expectedRevision: 0, measurement: {
      ...receipt.measurement, state: "measured", value: bad, completeness: "complete", window: { kind: "civil-day" },
    } })).rejects.toThrow("input");
  }
  for (const [index, value] of [min, max].entries()) {
    // Clock boundary variants identify distinct nights and use independent date heads.
    const clockMetric = metric === "sleepStart" || metric === "sleepEnd";
    const target = clockMetric && index ? createDailyHealthStore({ fixture: true, firestore: mockFirestore().firestore,
      owner: { uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true }, scope: binding, now: () => observedAt + 100,
      readEvidence: evidence.readEvidence }) : store;
    if (target !== store) await target.appendPolicy({ version: "qualified", effectiveFrom: date, zone: "UTC",
      approvedAt: observedAt, metricOwners: { [metric]: garmin } });
    const input = { sourceDate: date, observedAt: observedAt + index, sourceUpdatedAt: observedAt + index,
      civilDay: "closed" as const, responses: [response(metric, value)] };
    const revision = target === store ? index : 0;
    const write = async (field: DailyHealthMetric, prior: number) => {
      const receipt = evidence.provide(input, field);
      expect(receipt.measurement.state).toMatch(/^measured/);
      expect((await target.recordObservation({ ...receipt, sequence: index + 1, expectedRevision: prior })).state).toBe("recorded");
    };
    if (input.responses[0].query.endpoint === "sleepDay" && metric !== "sleepHours") {
      await write("sleepHours", revision);
    }
    if (metric === "weightedMinutes") {
      await write("moderateMinutes", revision);
      await write("vigorousMinutes", revision);
    }
    await write(metric, revision);
    const projected = await target.projectDay(date, revision);
    expect(await target.readDay(date)).toMatchObject({ state: "ready" });
    expect(projected.metrics[metric]?.value).toBe(expected(metric, value));
    expect(await ownerResult(projected)).toMatchObject({ state: "ready", days: [{ result: { state: "ready" } }] });
    const forged = { ...projected, metrics: { [metric]: { ...projected.metrics[metric]!, value: Number.MAX_SAFE_INTEGER,
      state: "measured" as const } } };
    expect(await ownerResult(forged)).toEqual({ state: "unavailable" });
    if (metric === "activeKcal" || metric === "steps") {
      const aboveLimit = { ...projected, metrics: { [metric]: { ...projected.metrics[metric]!, state: "measured" as const, value: max + 1 } } };
      expect(await ownerResult(aboveLimit)).toEqual({ state: "unavailable" });
      for (const day of [projected, aboveLimit]) {
        const report = buildDailyHealthReport({ asOf: midnight, period: { kind: "day" }, daily: [day],
          historical: { goals: [], days: [] }, policy: { effectiveFrom: date, timeZone: "UTC" } });
        expect(report.prospective?.rings.find(ring => ring.metric === metric)?.measuredSubtotal).toBe(day === projected ? value : 0);
        if (metric === "activeKcal") expect(projectMeaActiveCalories({ date, effectiveFrom: date, resolved: day }).move_calories)
          .toBe(day === projected ? value : undefined);
      }
    }
  }
});
