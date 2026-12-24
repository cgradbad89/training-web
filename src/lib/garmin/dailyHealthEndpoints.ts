import { GarminFailure } from "./execution";
import { day, parseProviderJson, providerObject, utf8 } from "./providerResponses";

const endpoints = {
  wellnessV1: ["/usersummary-service/usersummary/daily", "calendarDate"],
  wellnessV2: ["/usersummary-service/v2/dailysummaries", "range"],
  stepsRange: ["/usersummary-service/stats/steps/daily", "path"],
  sleepDay: ["/sleep-service/sleep/dailySleep", "date"],
  sleepRange: ["/sleep-service/sleep/dailySleepSummariesByDate", "range"],
  hrvDay: ["/hrv-service/hrv", "dayPath"],
  hrvRange: ["/hrv-service/hrv/daily", "path"],
  runningVo2: ["/metrics-service/metrics/maxmet/daily", "runningPath"],
} as const;

export type GarminDailyEndpoint = keyof typeof endpoints;
export function isGarminDailyEndpoint(value: unknown): value is GarminDailyEndpoint {
  return typeof value === "string" && Object.hasOwn(endpoints, value);
}
export type GarminDailyQuery = Readonly<{ endpoint: GarminDailyEndpoint; startDate: string; endDate: string }>;
export type GarminDailyResponse = Readonly<{
  query: GarminDailyQuery;
  rows: readonly Readonly<Record<string, unknown>>[];
}>;

/** The most days Garmin returns for one daily range request. */
export const dailyHealthWindowDays = 31;
export const garminDailyEndpointPath = (endpoint: GarminDailyEndpoint) => endpoints[endpoint][0];

export function garminDailyPath(query: GarminDailyQuery, windowDays: number): string {
  const { startDate, endDate, endpoint } = query;
  if (!isGarminDailyEndpoint(endpoint) || !day(startDate) || !day(endDate) || startDate > endDate ||
      Date.parse(endDate) - Date.parse(startDate) >= Math.min(endpoint === "stepsRange" ? 28 : 31, windowDays) * 86_400_000) {
    throw new GarminFailure("input");
  }
  const [path, kind] = endpoints[endpoint];
  if (kind === "range") return path + "?" + new URLSearchParams({ startDate, endDate });
  if (kind === "path" || kind === "runningPath") {
    return path + "/" + startDate + "/" + endDate + (kind === "runningPath" ? "?sport=RUNNING" : "");
  }
  if (startDate !== endDate) throw new GarminFailure("input");
  return kind === "dayPath" ? path + "/" + startDate : path + "?" + new URLSearchParams({ [kind]: startDate });
}

export function readGarminDailyResponse(query: GarminDailyQuery, bytes: Uint8Array | null): GarminDailyResponse {
  if (bytes === null) return { query, rows: [] };
  const payload = parseProviderJson(utf8(bytes));
  const kind = endpoints[query.endpoint][1];
  const ranged = kind === "range" || kind === "path" || kind === "runningPath";
  if (!ranged) return { query, rows: [providerObject(payload)] };
  const days = (Date.parse(query.endDate) - Date.parse(query.startDate)) / 86_400_000 + 1;
  if (!Array.isArray(payload) || payload.length > days * 2) throw new GarminFailure("response");
  return { query, rows: payload.map(providerObject) };
}
