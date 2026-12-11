import { describe, expect, it, vi } from "vitest";
import { GarminClient, garminHttpsTransport } from "../client";
import { normalizeGarminHealthDay } from "../dailyHealthNormalization";
import type { GarminDailyEndpoint, GarminDailyResponse } from "../dailyHealthEndpoints";
import { Fixture, initialTime, response, tokenResponse } from "./fixtures";

const date = "2040-01-03";
const observedAt = Date.parse("2040-01-03T17:00:00Z");
const start = Date.parse("2040-01-03T04:00:00Z");
const end = Date.parse("2040-01-03T12:00:00Z");
const offset = -5 * 60 * 60_000;

function envelope(endpoint: GarminDailyEndpoint, ...rows: Record<string, unknown>[]): GarminDailyResponse {
  return { query: { endpoint, startDate: date, endDate: date }, rows };
}

function normalize(...responses: GarminDailyResponse[]) {
  return Object.fromEntries(normalizeGarminHealthDay({ sourceDate: date, civilDay: "open", observedAt, responses })
    .map(row => [row.metric, row]));
}

const v1 = { calendarDate: date, totalSteps: 25, activeKilocalories: 20.5, bmrKilocalories: 40, totalKilocalories: 60.5,
  moderateIntensityMinutes: 0, vigorousIntensityMinutes: 0, restingHeartRate: 52,
  wellnessStartTimeGmt: date + "T05:00:00", wellnessStartTimeLocal: date + "T00:00:00",
  wellnessEndTimeGmt: date + "T16:00:00", wellnessEndTimeLocal: date + "T11:00:00", durationInMilliseconds: 11 * 3_600_000 };
const v2 = { calendarDate: date, movement: { steps: { value: 25 } },
  calories: { burnedActive: 20.5, burnedResting: 40, burnedTotal: 60.5 },
  intensityMinutes: { moderate: 0, vigorous: 0 }, heartRate: { restingValue: 52 },
  wellnessChronology: { startTimestampGmt: v1.wellnessStartTimeGmt, startTimestampLocal: v1.wellnessStartTimeLocal,
    endTimestampGmt: v1.wellnessEndTimeGmt, endTimestampLocal: v1.wellnessEndTimeLocal, totalDurationInMillis: v1.durationInMilliseconds } };
const night = {
  dailySleepDTO: {
    calendarDate: date, sleepFromDevice: true, sleepWindowConfirmed: true,
    sleepStartTimestampGMT: start, sleepStartTimestampLocal: start + offset,
    sleepEndTimestampGMT: end, sleepEndTimestampLocal: end + offset,
    sleepTimeSeconds: 7 * 3_600, awakeSleepSeconds: 3_600, unmeasurableSleepSeconds: 0,
    deepSleepSeconds: 3_600, remSleepSeconds: 7_200, lightSleepSeconds: 14_400,
    sleepScores: { overall: { value: 80 } },
  },
  dailyNapDTOS: [{ sleepTimeSeconds: 1_800 }],
};

describe("Garmin daily health normalization", () => {
  it("deduplicates V1, V2 and range steps and keeps separate units and partial zero", () => {
    const data = normalize(envelope("wellnessV1", v1), envelope("wellnessV2", v2, v2),
      envelope("stepsRange", { calendarDate: date, totalSteps: 25 }));
    expect(Object.keys(data)).toHaveLength(8);
    expect(data.steps).toMatchObject({ value: 25, completeness: "partial", endpoints: ["stepsRange", "wellnessV1", "wellnessV2"] });
    expect(data.activeKcal).toMatchObject({ value: 20.5 });
    expect(data.restingKcal).toMatchObject({ value: 40 });
    expect(data.totalKcal).toMatchObject({ value: 60.5 });
    expect(data.restingHr).toMatchObject({ value: 52 });
    expect(data.weightedMinutes).toMatchObject({ state: "measuredZero", value: 0, completeness: "partial", civilDay: "open" });
  });

  it("distinguishes missing intensity components, disagreements and invalid units or ranges", () => {
    expect(normalize(envelope("wellnessV1", { ...v1, vigorousIntensityMinutes: undefined })).weightedMinutes.state).toBe("pending");
    expect(normalize(envelope("wellnessV1", { ...v1, totalSteps: "25", restingHeartRate: 0 })).restingHr.state).toBe("failed");
    const conflict = normalize(envelope("wellnessV1", v1), envelope("wellnessV2", { ...v2, movement: { steps: { value: 30 } } }));
    expect(conflict.steps).toMatchObject({ state: "failed" });
    expect(conflict.activeKcal).toMatchObject({ state: "measured" });
    const data = normalize(envelope("wellnessV1", { ...v1, moderateIntensityMinutes: 20, vigorousIntensityMinutes: 12,
      totalKilocalories: 1 }));
    expect(data.weightedMinutes).toMatchObject({ value: 44 });
    expect(data.totalKcal.state).toBe("failed");
  });

  it("only counts confirmed main sleep and qualifies each stage independently", () => {
    const data = normalize(envelope("sleepDay", night), envelope("sleepRange", night));
    expect(data.sleepHours).toMatchObject({ value: 7, civilDay: "open", completeness: "complete" });
    expect(data.sleepStart).toMatchObject({ value: start, window: { clocks: { startOffsetMinutes: -300 } } });
    expect(data.sleepEnd).toMatchObject({ value: end });
    expect(data.awakeMinutes).toMatchObject({ value: 60 });
    expect(data.deepSleepSeconds).toMatchObject({ value: 3_600 });
    expect(data.sleepScore).toMatchObject({ value: 80 });
    const missing = normalize(envelope("sleepDay", { ...night, dailySleepDTO: { ...night.dailySleepDTO, remSleepSeconds: null } }));
    expect(missing.remSleepSeconds.state).toBe("pending");
    expect(missing.lightSleepSeconds).toMatchObject({ value: 14_400 });
    const placeholder = normalize(envelope("sleepDay", { dailySleepDTO: { nextSleepNeed: { actual: 480 } } }),
      envelope("wellnessV1", { ...v1, sleepingSeconds: 30_000 }));
    expect(placeholder.sleepHours.state).toBe("pending");
  });

  it("preserves distinct offsets across a DST transition and travel, and withholds conflicting clocks", () => {
    const sourceDate = "2040-03-11";
    const start = Date.parse("2040-03-11T03:00:00Z");
    const end = Date.parse("2040-03-11T12:00:00Z");
    // Change the local offset only. The elapsed measurement still uses GMT.
    for (const endOffset of [-240, 60]) {
      const dto = { ...night.dailySleepDTO, calendarDate: sourceDate, sleepStartTimestampGMT: start,
        sleepStartTimestampLocal: start - 300 * 60_000, sleepEndTimestampGMT: end,
        sleepEndTimestampLocal: end + endOffset * 60_000, sleepTimeSeconds: 8 * 3_600 };
      const run = (row: typeof dto) => normalizeGarminHealthDay({ sourceDate, civilDay: "open", observedAt: end + 1,
        responses: [{ query: { endpoint: "sleepDay", startDate: sourceDate, endDate: sourceDate },
          rows: [{ dailySleepDTO: row }] }] }).find(metric => metric.metric === "sleepHours");
      expect(run(dto)).toMatchObject({ value: 8, sourceDate, window: { clocks: { startOffsetMinutes: -300, endOffsetMinutes: endOffset } } });
      expect(run({ ...dto, sleepEndTimestampLocal: end - 20 * 3_600_000 })).toMatchObject({ state: "failed" });
    }
  });

  it("keeps nightly HRV independent and prefers only qualified, dated running VO₂", () => {
    const hrvSummary = { calendarDate: date, lastNightAvg: 34, weeklyAvg: null, baseline: null, status: "NONE" };
    const data = normalize(envelope("hrvDay", { hrvSummary, hrvReadings: [{ hrvValue: 90 }] }),
      envelope("hrvRange", hrvSummary), envelope("runningVo2", { generic: { calendarDate: date, vo2MaxPreciseValue: 46.2, vo2MaxValue: 46 } }));
    expect(data.overnightHrv).toMatchObject({ value: 34, completeness: "complete" });
    expect(data.vo2Max).toMatchObject({ value: 46.2, qualification: "precise" });
    expect(normalize(envelope("runningVo2", { generic: { calendarDate: date, vo2MaxValue: 46 } })).vo2Max)
      .toMatchObject({ qualification: "rounded" });
    expect(normalize(envelope("runningVo2", { sport: "CYCLING", generic: { calendarDate: date, vo2MaxValue: 46 } })).vo2Max.state)
      .toBe("failed");
    const absent = normalizeGarminHealthDay({ sourceDate: date, civilDay: "closed", observedAt, responses: [envelope("hrvDay")] });
    expect(absent).toEqual([expect.objectContaining({ state: "missing", metric: "overnightHrv" })]);
  });
});

function clientFixture() {
  const fixture = new Fixture();
  fixture.binding = { ...fixture.binding, category: "dailyHealth" };
  fixture.continuity = fixture.binding;
  const readKey = vi.fn(async () => ({ version: fixture.binding.credentialVersion, apiKey: "invented-key" }));
  const transport = vi.fn(async ({ method }: { method: string }) => method === "POST" ? tokenResponse() : response("", 204));
  const client = new GarminClient(fixture.binding, { read: readKey }, transport, fixture.retryStore);
  return { fixture, readKey, transport, client,
    execution: (attempts = 24) => fixture.execution({ attempts }, { category: "dailyHealth" }) };
}

const hrvQuery = { endpoint: "hrvDay", startDate: date, endDate: date } as const;
describe("Garmin daily health acquisition", () => {
  it("uses admitted credentials and budget and accepts day-level 204", async () => {
    const { execution, client, transport, readKey, fixture } = clientFixture();
    const job = execution();
    await expect(client.dailyHealth(job, hrvQuery)).resolves.toEqual(envelope("hrvDay"));
    expect(transport.mock.calls.map(([request]) => request.method)).toEqual(["POST", "GET"]);
    expect(transport.mock.calls[1][0]).toMatchObject({ url: expect.stringContaining("/hrv-service/hrv/" + date) });
    expect(readKey).toHaveBeenCalledOnce();
    expect(fixture.usage.get(job.authority.executionId)?.attempts).toBe(2);
  });

  it("blocks disabled, unverified, invalid and built-in live execution before credentials or transport", async () => {
    const { execution, client, transport, readKey, fixture } = clientFixture();
    fixture.enabled = false;
    await expect(client.dailyHealth(execution(), hrvQuery)).rejects.toMatchObject({ code: "policy" });
    fixture.enabled = true;
    fixture.owner.emailVerified = false;
    await expect(client.dailyHealth(execution(), hrvQuery)).rejects.toMatchObject({ code: "owner" });
    await expect(client.dailyHealth(execution(), { ...hrvQuery, startDate: "2040-02-30" })).rejects.toMatchObject({ code: "input" });
    const live = new GarminClient(fixture.binding, { read: readKey }, garminHttpsTransport, fixture.retryStore);
    await expect(live.dailyHealth(execution(), hrvQuery)).rejects.toMatchObject({ code: "policy" });
    expect(transport).not.toHaveBeenCalled();
    expect(readKey).not.toHaveBeenCalled();
  });

  it("applies request budgets, route bounds, and strict bounded JSON", async () => {
    const { execution, client, transport } = clientFixture();
    await expect(client.dailyHealth(execution(1), hrvQuery)).rejects.toMatchObject({ code: "budget" });
    expect(transport).toHaveBeenCalledOnce();
    await expect(client.dailyHealth(execution(), { ...hrvQuery, endpoint: "stepsRange", startDate: "2039-12-01" }))
      .rejects.toMatchObject({ code: "input" });
    transport.mockResolvedValueOnce(response('{"hrvSummary":{}, "hrvSummary":{}}'));
    await expect(client.dailyHealth(execution(), hrvQuery)).rejects.toMatchObject({ code: "response" });
  });

  it("sanitizes terminal failures and observes account cooldown", async () => {
    const { execution, client, transport, fixture } = clientFixture();
    transport.mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(response("private response", 429, "text/plain", { "Retry-After": "5" }));
    await expect(client.dailyHealth(execution(), hrvQuery)).rejects.toMatchObject({ code: "deferred", nextAttemptAt: initialTime + 5_000 });
    expect(fixture.cooldown.nextAttemptAt).toBe(initialTime + 5_000);
    await expect(client.dailyHealth(execution(), hrvQuery)).rejects.toMatchObject({ code: "deferred" });
    expect(transport).toHaveBeenCalledTimes(2);
  });
});

it("preserves explicit negative sleep confirmation while allowing a genuinely absent endpoint to corroborate nothing", () => {
  const withConfirmation = (confirmation: unknown) =>
    ({ ...night, dailySleepDTO: { ...night.dailySleepDTO, sleepWindowConfirmed: confirmation } });
  expect(normalize(envelope("sleepDay", withConfirmation(false))).sleepHours.state).toBe("failed");
  expect(normalize(envelope("sleepDay", withConfirmation(undefined))).sleepHours.state).toBe("pending");
  expect(normalize(envelope("sleepDay"), envelope("sleepRange", night)).sleepHours.state).toBe("measured");
  expect(normalize(envelope("sleepDay", withConfirmation(undefined)), envelope("sleepRange", night)).sleepHours.state).toBe("measured");
  expect(normalize(envelope("sleepDay", night), envelope("sleepRange", withConfirmation(false))).awakeMinutes.state).toBe("failed");
  expect(normalize(envelope("sleepDay", { ...night, dailySleepDTO: { ...night.dailySleepDTO, sleepFromDevice: false } }),
    envelope("sleepRange", night)).sleepHours.state).toBe("failed");
});
