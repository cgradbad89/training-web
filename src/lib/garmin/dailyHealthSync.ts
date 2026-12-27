import { GARMIN_DAILY_HEALTH_CUTOVER, type GarminDailyHealth } from "@/types/garminDailyHealth";
import type { DailyHealthMetric } from "@/types/dailyHealth";
import { metricNumber, weightedIntensity } from "../dailyHealthQualification";
import { normalizeGarminHealthDay, optionalDailyFields, validDailyField } from "./dailyHealthNormalization";
import { dailyHealthWindowDays } from "./dailyHealthEndpoints";
import { GarminFailure } from "./execution";
import { day } from "./providerResponses";

type Day = Partial<GarminDailyHealth>;
type Row = Record<string, unknown>;

const rereadDays = 3;

const object = (value: unknown): Row | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined;

export function shiftCalendarDate(date: string, days: number) {
  // Both ends are UTC midnights, so this is calendar arithmetic with no zone.
  return new Date(Date.parse(date + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
}

/** Inclusive windows of at most maxDays, oldest first. */
export function splitDateRange(startDate: string, endDate: string, maxDays = dailyHealthWindowDays) {
  const windows: { startDate: string; endDate: string }[] = [];
  for (let start = startDate; start <= endDate; start = shiftCalendarDate(start, maxDays)) {
    const end = shiftCalendarDate(start, maxDays - 1);
    windows.push({ startDate: start, endDate: end < endDate ? end : endDate });
  }
  return windows;
}

/**
 * The first pull starts at the cutover. Later pulls read the last three days
 * again, reaching further back when the newest stored day is older than that.
 */
export function dailyHealthRange(newestStored: string | null, today: string,
  backfill?: Readonly<{ backfilledThrough: string | null }>): { startDate: string; endDate: string } {
  if (backfill) {
    const cursor = backfill.backfilledThrough;
    if (!cursor || cursor < GARMIN_DAILY_HEALTH_CUTOVER)
      return { startDate: GARMIN_DAILY_HEALTH_CUTOVER, endDate: today };
    if (cursor < today) return { startDate: shiftCalendarDate(cursor, 1), endDate: today };
  }
  if (!newestStored) return { startDate: GARMIN_DAILY_HEALTH_CUTOVER, endDate: today };
  const recent = shiftCalendarDate(today, 1 - rereadDays);
  const resume = shiftCalendarDate(newestStored, 2 - rereadDays);
  const startDate = resume < recent ? resume : recent;
  return { startDate: startDate < GARMIN_DAILY_HEALTH_CUTOVER ? GARMIN_DAILY_HEALTH_CUTOVER : startDate, endDate: today };
}

/** The daily summary range answers { data: [...] }. The sleep range answers a bare list. */
function unwrapGarminRows(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  const data = object(payload)?.data;
  if (Array.isArray(data)) return data;
  throw new GarminFailure("response");
}

/** The sleep range sends flat nights. The normalizer reads a night under dailySleepDTO. */
function toSleepRow(row: Row): Row {
  return Object.hasOwn(row, "dailySleepDTO") ? row : { dailySleepDTO: row };
}

// Keys only a night carries, so an unknown shape is not mistaken for an empty night.
const nightKeys = ["calendarDate", "sleepTimeSeconds", "sleepWindowConfirmed", "sleepFromDevice",
  "sleepStartTimestampGMT", "sleepEndTimestampGMT", "nextSleepNeed"];
const sleepDataKeys = ["sleepTimeSeconds", "napTimeSeconds", "deepSleepSeconds", "lightSleepSeconds",
  "remSleepSeconds", "awakeSleepSeconds", "unmeasurableSleepSeconds", "sleepStartTimestampGMT", "sleepEndTimestampGMT",
  "sleepStartTimestampLocal", "sleepEndTimestampLocal"];

/** Garmin's answer for a date without sleep: a night with no calendarDate and nothing measured. */
function isPlaceholderNight(row: Row) {
  const night = object(row.dailySleepDTO);
  return !!night && night.calendarDate == null && nightKeys.some(key => Object.hasOwn(night, key)) &&
    sleepDataKeys.every(key => !night[key]);
}

/**
 * Reads each calendarDate with the qualified normalizer. A malformed,
 * conflicting or unconfirmed value is left out of its own day only.
 */
function readDays(payload: unknown, endpoint: "wellnessV2" | "sleepRange", dateOf: (row: Row) => unknown,
  prepare: (row: Row) => Row, convert: (values: ReadonlyMap<DailyHealthMetric, number>) => Day) {
  const received = unwrapGarminRows(payload).map(value => {
    const source = object(value);
    return source && prepare(source);
  }).filter(row => !(row && isPlaceholderNight(row)));
  const rows = new Map<string, Row[]>();
  for (const row of received) {
    const date = row && dateOf(row);
    if (row && day(date)) rows.set(date, [...rows.get(date) ?? [], row]);
  }
  // Rows with no readable date at all mean an unknown shape, not an empty range.
  if (received.length && !rows.size) throw new GarminFailure("response");
  const days = new Map<string, Day>();
  for (const [date, dated] of rows) {
    let measurements: ReturnType<typeof normalizeGarminHealthDay>;
    try {
      measurements = normalizeGarminHealthDay({
        sourceDate: date, civilDay: "unknown", observedAt: Date.now(),
        responses: [{ query: { endpoint, startDate: date, endDate: date }, rows: dated }],
      });
    } catch { continue; }
    const values = new Map(measurements.flatMap(item =>
      item.state === "measured" || item.state === "measuredZero" ? [[item.metric, item.value] as const] : []));
    const result = {
      ...Object.fromEntries(Object.entries(convert(values)).filter(([, value]) => value !== undefined)),
      ...optionalDailyFields(dated, endpoint, values, date),
    };
    if (Object.keys(result).length) days.set(date, result);
  }
  return days;
}

export function parseGarminDailySummary(payload: unknown): Map<string, Partial<GarminDailyHealth>> {
  // These totals do not depend on the summary's clock window. Its end can sit
  // on the current minute for a partial day, so it must not decide validity.
  return readDays(payload, "wellnessV2", row => row.calendarDate, row => ({ ...row, wellnessChronology: undefined }),
    values => ({
      steps: values.get("steps"),
      resting_hr: values.get("restingHr"),
      move_calories: values.get("activeKcal"),
      intensity_moderate_mins: values.get("moderateMinutes"),
      intensity_vigorous_mins: values.get("vigorousMinutes"),
    }));
}

export function parseGarminDailySleep(payload: unknown): Map<string, Partial<GarminDailyHealth>> {
  const instant = (value: number | undefined) => value === undefined ? undefined : new Date(value).toISOString();
  return readDays(payload, "sleepRange", row => object(row.dailySleepDTO)?.calendarDate, toSleepRow, values => ({
    sleep_total_hours: values.get("sleepHours"),
    sleep_awake_mins: values.get("awakeMinutes"),
    sleep_start: instant(values.get("sleepStart")),
    sleep_end: instant(values.get("sleepEnd")),
  }));
}

/** Garmin counts a vigorous minute twice. Undefined when either part is missing. */
export function intensityRingMinutes(moderate?: number, vigorous?: number): number | undefined {
  return moderate == null || vigorous == null ? undefined : weightedIntensity(moderate, vigorous);
}

/** One record per date with at least one value, inside the requested window. */
export function combineDailyHealth(summary: ReadonlyMap<string, Day>, sleep: ReadonlyMap<string, Day>,
  window: { startDate: string; endDate: string }, fetchedAt: string): GarminDailyHealth[] {
  return [...new Set([...summary.keys(), ...sleep.keys()])]
    .filter(date => date >= window.startDate && date <= window.endDate).sort()
    .map(date => ({ ...summary.get(date), ...sleep.get(date), date, source: "garmin", fetchedAt }));
}

const numbers = {
  steps: "steps", resting_hr: "restingHr", move_calories: "activeKcal", intensity_moderate_mins: "moderateMinutes",
  intensity_vigorous_mins: "vigorousMinutes", sleep_total_hours: "sleepHours", sleep_awake_mins: "awakeMinutes",
} as const satisfies Partial<Record<keyof GarminDailyHealth, DailyHealthMetric>>;
const instants = ["sleep_start", "sleep_end", "fetchedAt"] as const;

function isInstant(value: unknown) {
  if (typeof value !== "string") return false;
  const at = Date.parse(value);
  return Number.isFinite(at) && new Date(at).toISOString() === value;
}

export const publicationDays = 10;
export function publicationBatches(days: GarminDailyHealth[]) {
  const batches: GarminDailyHealth[][] = [];
  for (let i = 0; i < days.length; i += publicationDays) batches.push(days.slice(i, i + publicationDays));
  return batches;
}

/** The publisher's own check of what the worker sent. Rejects the whole batch. */
export function readDailyHealthBatch(value: unknown): GarminDailyHealth[] {
  if (!Array.isArray(value) || !value.length || value.length > publicationDays) throw new GarminFailure("input");
  const dates = new Set<string>();
  return value.map(item => {
    const row = object(item);
    if (!row || !day(row.date) || row.date < GARMIN_DAILY_HEALTH_CUTOVER || dates.has(row.date) ||
        row.source !== "garmin" || !isInstant(row.fetchedAt)) throw new GarminFailure("input");
    dates.add(row.date);
    let measured = 0;
    for (const [key, entry] of Object.entries(row)) {
      if (key === "date" || key === "source") continue;
      const known = Object.hasOwn(numbers, key)
        ? metricNumber(numbers[key as keyof typeof numbers], entry) === entry && entry !== undefined
        : validDailyField(key, entry) || (instants.some(name => name === key) && isInstant(entry));
      if (!known) throw new GarminFailure("input");
      if (key !== "fetchedAt") measured++;
    }
    if (!measured) throw new GarminFailure("input");
    return row as unknown as GarminDailyHealth;
  });
}
