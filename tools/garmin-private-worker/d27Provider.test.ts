// @vitest-environment node
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GarminTransport, GarminTransportRequest } from "@/lib/garmin/client";
import { GarminFailure } from "@/lib/garmin/execution";
import { parseProviderJson } from "@/lib/garmin/providerResponses";
import { discoverScheduled, pullDailyHealth } from "./d27Provider.mts";
import { trace } from "./d27Trace.mts";

const now = Date.parse("2026-12-23T23:07:00Z");
const apiKey = "invented-api-key", continuityKey = Buffer.alloc(32, 7), account = "invented-account";
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = [part({ alg: "RS256" }), part({ exp: now / 1000 + 3600, garmin_guid: account }), "c2ln"].join(".");
const policy = {
  accountLineage: "fixture", bindingRevision: "one",
  accountDigest: createHmac("sha256", continuityKey).update(JSON.stringify(account)).digest("hex"),
};

function reply(status: number, type: string, text: string) {
  return {
    status, close: vi.fn(),
    headers: { get: (name: string) => name === "content-type" ? type : null },
    body: (async function* () { yield Buffer.from(text); })(),
  };
}
const page = (id: number): Answer => async () => reply(200, "application/json",
  `[{"activityId":${id},"startTimeLocal":"2026-12-22 10:00:00","startTimeGMT":"2026-12-22 15:00:00","activityType":{"typeKey":"running"}}]`);
type Answer = (request: GarminTransportRequest) => ReturnType<GarminTransport>;
const tokenReply: Answer = async () => reply(200, "text/plain", token);
const emptyPage: Answer = async () => reply(200, "application/json", "[]");
const status = (code: number): Answer => async () => reply(code, "text/plain", "private provider text");
const dropped: Answer = async request => {
  request.reached?.("reply");
  throw new GarminFailure("http");
};
const silent: Answer = request => new Promise((_, reject) => {
  request.reached?.("reply");
  request.signal.addEventListener("abort", () => reject(new GarminFailure("http")), { once: true });
});

let logged: string[];
function discover(answers: Answer[], check: () => Promise<void> = async () => {}, parent = new AbortController().signal) {
  const requests: GarminTransportRequest[] = [];
  const result = trace.run("garmin_token", () => discoverScheduled({ enabled: () => true, now: () => now, policy }, {
    credential: () => ({ role: "discovery", accountLineage: "fixture", version: "one", apiKey, continuityKey: Buffer.from(continuityKey) }),
    sendOnce: async request => {
      requests.push(request);
      const answer = answers[requests.length - 1];
      if (!answer) throw Error("unexpected send");
      return answer(request);
    },
  }, "2026-12-22", "2026-12-23", parent, check));
  return { requests, result };
}
const events = () => logged.map(line => JSON.parse(line) as Record<string, unknown>);

beforeEach(() => {
  logged = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(console, "warn").mockImplementation(line => { logged.push(String(line)); });
  trace.begin();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([
  ["a request with no reply", silent, null, "reply"],
  ["a dropped connection", dropped, null, "reply"],
  ["a gateway timeout", status(504), 504, "body"],
  ["a server error", status(503), 503, "body"],
])("retries the token once after %s", async (_, first, code, waitingFor) => {
  const { requests, result } = discover([first, tokenReply, emptyPage]);
  void result.catch(() => {});
  await vi.advanceTimersByTimeAsync(20_000);
  await expect(result).resolves.toEqual([]);
  expect(requests.map(request => request.method)).toEqual(["POST", "POST", "GET"]);
  expect(events()).toEqual([expect.objectContaining({
    event: "garmin_d27_step_failed", step: "garmin_token", attempt: 1, status: code, waitingFor, willRetry: true,
  })]);
});

it("stops after the second failure and reports both attempts", async () => {
  const { requests, result } = discover([silent, silent]);
  const failure = expect(result).rejects.toMatchObject({ reason: "provider_unavailable" });
  await vi.advanceTimersByTimeAsync(30_000);
  await failure;
  expect(requests).toHaveLength(2);
  expect(events().map(event => [event.step, event.attempt, event.willRetry, event.elapsedMs])).toEqual([
    ["garmin_token", 1, true, 10_000], ["garmin_token", 2, false, 10_000],
  ]);
});

it.each([
  [401, "credential_expired"], [403, "credential_expired"], [429, "provider_rate_limited"], [400, "provider_unavailable"],
])("never resends the key after a %s reply", async (code, reason) => {
  const { requests, result } = discover([status(code)]);
  await expect(result).rejects.toMatchObject({ reason });
  expect(requests).toHaveLength(1);
  expect(events()).toEqual([expect.objectContaining({ step: "garmin_token", status: code, willRetry: false })]);
});

it("keeps the five-send limit when the token was retried", async () => {
  const { requests, result } = discover([dropped, tokenReply, page(1), page(2), page(3), emptyPage]);
  const failure = expect(result).rejects.toMatchObject({ reason: "incomplete_discovery" });
  await vi.advanceTimersByTimeAsync(5_000);
  await failure;
  expect(requests).toHaveLength(5);
});

it("does not retry an activity page", async () => {
  const { requests, result } = discover([tokenReply, dropped]);
  await expect(result).rejects.toMatchObject({ reason: "provider_unavailable" });
  expect(requests).toHaveLength(2);
  expect(events()).toEqual([expect.objectContaining({ step: "garmin_activities", attempt: 1, willRetry: false })]);
});

it("does not retry once the sync is paused or cancelled", async () => {
  let checks = 0;
  const { requests, result } = discover([dropped, tokenReply], async () => { if (++checks > 1) throw Error("paused"); });
  void result.catch(() => {});
  await vi.advanceTimersByTimeAsync(5_000);
  await expect(result).rejects.toBeDefined();
  expect(requests).toHaveLength(1);

  const stop = new AbortController();
  const second = discover([silent, tokenReply], undefined, stop.signal);
  void second.result.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  stop.abort();
  await vi.advanceTimersByTimeAsync(5_000);
  await expect(second.result).rejects.toBeDefined();
  expect(second.requests).toHaveLength(1);
});

it("marks only the first request on a server as a cold start and logs no private values", async () => {
  vi.resetModules();
  const fresh = (await import("./d27Trace.mts")).trace;
  for (let i = 0; i < 2; i++) {
    fresh.begin();
    fresh.enter("read_key");
    fresh.failed(Error(apiKey + token));
  }
  expect(events().map(event => event.coldStart)).toEqual([true, false]);
  const { result } = discover([status(503), status(503)]);
  void result.catch(() => {});
  await vi.advanceTimersByTimeAsync(5_000);
  await expect(result).rejects.toBeDefined();
  expect(Object.keys(events().at(-1)!).sort()).toEqual(["attempt", "coldStart", "elapsedMs", "error", "event", "runMs",
    "serverAgeMs", "status", "step", "waitingFor", "willRetry"]);
  expect(logged.join()).not.toMatch(/invented|ApiKey|Bearer|garmin\.com|private provider/);
  expect(logged.join()).not.toContain(token);
});

function pull(answers: Answer[], windows = [{ startDate: "2026-11-30", endDate: "2026-12-02" }], role: "discovery" | "import" = "discovery") {
  const requests: GarminTransportRequest[] = [];
  const result = trace.run("garmin_token", () => pullDailyHealth({ enabled: () => true, now: () => now, policy }, {
    credential: () => ({ role, accountLineage: "fixture", version: "one", apiKey, continuityKey: Buffer.from(continuityKey) }),
    sendOnce: async request => { requests.push(request); return answers[requests.length - 1](request); },
  }, windows, new AbortController().signal, async () => {}));
  return { requests, result };
}
const dailyJson = (value: unknown): Answer => async () => reply(200, "application/json", JSON.stringify(value));
const summaryDay = (calendarDate: string) => ({ calendarDate, movement: { steps: { value: 4321 } } });
const summaryList = (...data: object[]) => dailyJson({ data });

it("pulls daily health with one discovery token and two range requests per window", async () => {
  const { requests, result } = pull([tokenReply, summaryList(summaryDay("2026-12-01")), dailyJson([]),
    summaryList(summaryDay("2027-01-01")), dailyJson([])],
  [{ startDate: "2026-11-30", endDate: "2026-12-30" }, { startDate: "2026-12-31", endDate: "2027-01-02" }]);
  const fetchedAt = new Date(now).toISOString();
  await expect(result).resolves.toEqual([
    [{ date: "2026-12-01", steps: 4321, source: "garmin", fetchedAt }], [{ date: "2027-01-01", steps: 4321, source: "garmin", fetchedAt }],
  ]);
  const base = "https://personal.connectapi.garmin.com";
  expect(requests.slice(1).map(request => request.url)).toEqual([
    base + "/usersummary-service/v2/dailysummaries?startDate=2026-11-30&endDate=2026-12-30",
    base + "/sleep-service/sleep/dailySleepSummariesByDate?startDate=2026-11-30&endDate=2026-12-30",
    base + "/usersummary-service/v2/dailysummaries?startDate=2026-12-31&endDate=2027-01-02",
    base + "/sleep-service/sleep/dailySleepSummariesByDate?startDate=2026-12-31&endDate=2027-01-02",
  ]);
});

it("stores a day from answers shaped like the public definition", async () => {
  // Invented values. Field names, nesting and the two wrappers follow the definition.
  const bedtime = Date.parse("2026-12-01T04:10:00Z"), wake = bedtime + 8 * 3_600_000, offset = -5 * 3_600_000;
  const summaries = { data: [{
    uuid: "00000000-0000-4000-8000-000000000000", userProfilePk: 1000001, calendarDate: "2026-12-01", source: "INVENTED",
    includesWellnessData: true, includesActivityData: true,
    wellnessChronology: { startTimestampGmt: "2026-12-01T05:00:00", startTimestampLocal: "2026-12-01T00:00:00",
      endTimestampGmt: "2026-12-02T05:00:00", endTimestampLocal: "2026-12-02T00:00:00", totalDurationInMillis: 86_400_000 },
    movement: { steps: { goal: 8000, value: 9876, distanceInMeters: 7100.5 }, floorsAscended: { goal: 10, value: 4 } },
    calories: { burnedResting: 1800, burnedActive: 640, burnedTotal: 2440, consumedGoal: 2200 },
    heartRate: { minValue: 47, maxValue: 162, restingValue: 52, alertCount: 0 },
    intensityMinutes: { goal: 150, moderate: 14, vigorous: 22 },
    stress: { avgLevel: 31, maxLevel: 88, qualifier: "BALANCED", totalDurationInMillis: 80_000_000 },
    bodyBattery: { minValue: 22, maxValue: 91, latestValue: 40,
      activityEvents: [{ eventType: "ACTIVITY", activityId: 9000000001, bodyBatteryImpact: -9 }] },
  }] };
  const nights = [{
    id: 1, userProfilePK: 1000001, calendarDate: "2026-12-01", sleepTimeSeconds: 27_000, napTimeSeconds: 0,
    sleepWindowConfirmed: true, sleepWindowConfirmationType: "auto_confirmed_final", sleepFromDevice: true,
    // The definition types these as strings. The live read of 2026-12-03 saw integer milliseconds.
    sleepStartTimestampGMT: bedtime, sleepEndTimestampGMT: wake,
    sleepStartTimestampLocal: bedtime + offset, sleepEndTimestampLocal: wake + offset,
    deepSleepSeconds: 5_400, lightSleepSeconds: 16_200, remSleepSeconds: 5_400, awakeSleepSeconds: 1_800,
    unmeasurableSleepSeconds: 0, deviceRemCapable: true, awakeCount: 2, avgHeartRate: 54.5,
    sleepScores: { overall: { value: 81, qualifierKey: "GOOD" } }, sleepNeed: { actual: 480 }, dailyNapDTOS: [],
  }];
  await expect(pull([tokenReply, dailyJson(summaries), dailyJson(nights)]).result).resolves.toEqual([[{
    date: "2026-12-01", source: "garmin", fetchedAt: new Date(now).toISOString(),
    stress_avg: 31, stress_max: 88, body_battery_latest: 40, total_kcal: 2440, resting_kcal: 1800,
    sleep_deep_mins: 90, sleep_light_mins: 270, sleep_rem_mins: 90, sleep_score: 81, sleep_awakenings: 2,
    sleep_avg_hr: 54.5, nap_total_mins: 0,
    steps: 9876, resting_hr: 52, move_calories: 640, intensity_moderate_mins: 14, intensity_vigorous_mins: 22,
    sleep_total_hours: 7.5, sleep_awake_mins: 30,
    sleep_start: "2026-12-01T04:10:00.000Z", sleep_end: "2026-12-01T12:10:00.000Z",
  }]]);
});

const batteryEvent = (activityId: unknown) => ({ bodyBattery: { activityEvents: [{ eventType: "SLEEP", activityId }] } });

it("stores a day whose Body Battery events carry a null activity ID", async () => {
  const summaries = summaryList({ ...summaryDay("2026-12-01"), ...batteryEvent(null) });
  await expect(pull([tokenReply, summaries, dailyJson([])]).result).resolves.toEqual([[
    { date: "2026-12-01", steps: 4321, source: "garmin", fetchedAt: new Date(now).toISOString() },
  ]]);
});

it.each([
  ["elsewhere in the summary", { data: [{ ...summaryDay("2026-12-01"), activityId: null }] }, []],
  ["as an invalid value in the event", { data: [{ ...summaryDay("2026-12-01"), ...batteryEvent(0) }] }, []],
  ["in the sleep response", { data: [summaryDay("2026-12-01")] }, { data: [batteryEvent(null)] }],
])("still rejects a bad activity ID %s", async (_, summaries, nights) => {
  await expect(pull([tokenReply, dailyJson(summaries), dailyJson(nights)]).result)
    .rejects.toMatchObject({ reason: "provider_unavailable" });
});

it("leaves workout parsing strict about a null activity ID", async () => {
  const body = JSON.stringify({ data: [batteryEvent(null)] });
  expect(() => parseProviderJson(body)).toThrow();
  const nullPage: Answer = async () => reply(200, "application/json",
    '[{"activityId":null,"startTimeLocal":"2026-12-22 10:00:00","startTimeGMT":"2026-12-22 15:00:00","activityType":{"typeKey":"running"}}]');
  await expect(discover([tokenReply, nullPage]).result).rejects.toMatchObject({ reason: "provider_unavailable" });
});

it("stores the summary when the sleep answer holds only placeholders", async () => {
  const nights = [{ calendarDate: null, sleepTimeSeconds: null, nextSleepNeed: { actual: 480 } }];
  await expect(pull([tokenReply, summaryList(summaryDay("2026-12-01")), dailyJson(nights)]).result).resolves.toEqual([[
    { date: "2026-12-01", steps: 4321, source: "garmin", fetchedAt: new Date(now).toISOString() },
  ]]);
});

it("treats a 204 as no observation and returns nothing to store", async () => {
  const none: Answer = async () => ({ ...reply(204, "application/json", ""), body: (async function* () {})() });
  await expect(pull([tokenReply, none, none]).result).resolves.toEqual([]);
});

it("stores nothing when either daily request fails, and names the step", async () => {
  const { requests, result } = pull([tokenReply, summaryList(summaryDay("2026-12-01")), status(503)]);
  await expect(result).rejects.toMatchObject({ reason: "provider_unavailable" });
  expect(requests).toHaveLength(3);
  expect(events()).toEqual([expect.objectContaining({ step: "garmin_daily_sleep", status: 503, willRetry: false })]);
});

it("refuses a credential of another role before any request", async () => {
  const { requests, result } = pull([tokenReply], undefined, "import");
  await expect(result).rejects.toBeDefined();
  expect(requests).toHaveLength(0);
});
