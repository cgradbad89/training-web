import { garminMergeEnabled } from "@/lib/ringSet";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  limit,
  query,
  orderBy,
  serverTimestamp,
  setDoc,
  where,
  type Timestamp,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { GARMIN_DAILY_HEALTH_CUTOVER, type GarminDailyHealth, type GarminDailyFields } from "@/types/garminDailyHealth";
import { mergeDailyHealth } from "@/utils/garminDailyHealthMerge";

export interface HealthMetric extends GarminDailyFields {
  date: string; // "YYYY-MM-DD"
  weight_lbs?: number;
  bmi?: number;
  resting_hr?: number;
  steps?: number;
  exercise_mins?: number;
  move_calories?: number;
  /** Garmin only. Ring value = moderate + 2 × vigorous (`intensityRingMinutes`). */
  intensity_moderate_mins?: number;
  intensity_vigorous_mins?: number;
  stand_hours?: number;
  sleep_total_hours?: number;
  sleep_awake_mins?: number;
  /** ISO 8601 UTC string when the user fell asleep (e.g. "2026-04-19T23:14:00Z"). */
  sleep_start?: string;
  /** ISO 8601 UTC string when the user woke up (e.g. "2026-04-20T06:45:00Z"). */
  sleep_end?: string;
  brush_count?: number;
  brush_avg_duration_mins?: number;
  vo2_max?: number;
  syncedAt?: string;
}

/** Small recent-doc window used only to validate the cached VO₂ baseline. */
export const VO2_FRESHNESS_LOOKUP_LIMIT = 14;

/**
 * Return the newest qualifying VO₂ sample date from a small, fixed window.
 * The full 180-day history remains a separate read and runs only when this
 * check proves the VO₂ cache needs rebuilding.
 */
export async function fetchLatestVo2SampleDate(
  uid: string
): Promise<string | null> {
  const snap = await getDocsFromServer(
    query(
      collection(db, `users/${uid}/healthMetrics`),
      orderBy("date", "desc"),
      limit(VO2_FRESHNESS_LOOKUP_LIMIT)
    )
  );

  for (const metricDoc of snap.docs) {
    const metric = metricDoc.data() as Partial<HealthMetric>;
    if (typeof metric.vo2_max === "number" && metric.vo2_max > 0) {
      return metric.date ?? metricDoc.id;
    }
  }
  return null;
}

/** Inclusive local-calendar cutoff used by the rolling metrics query/cache. */
export function healthMetricsCutoffISO(
  days: number,
  now = new Date()
): string {
  const cutoff = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - days
  );
  const year = cutoff.getFullYear();
  const month = String(cutoff.getMonth() + 1).padStart(2, "0");
  const day = String(cutoff.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export type GarminReadStatus = "ok" | "failed" | "not_applicable";
export interface HealthRead { metrics: HealthMetric[]; garminStatus: GarminReadStatus }

/**
 * Return a separate failure status so callers can show Apple fields, suppress
 * partial totals and retry without treating the date range as covered.
 */
async function fetchGarminDays(uid: string, from: string, to?: string): Promise<{ days: GarminDailyHealth[]; status: GarminReadStatus }> {
  const start = from > GARMIN_DAILY_HEALTH_CUTOVER ? from : GARMIN_DAILY_HEALTH_CUTOVER;
  if (!garminMergeEnabled() || (to !== undefined && to < start)) return { days: [], status: "not_applicable" };
  try {
    const snap = await getDocs(
      query(
        collection(db, `users/${uid}/garminDailyHealth`),
        where("date", ">=", start),
        ...(to === undefined ? [] : [where("date", "<=", to)]),
        orderBy("date", "asc")
      )
    );
    return { days: snap.docs.map((d) => d.data() as GarminDailyHealth), status: "ok" };
  } catch (err) {
    console.warn("[garminDailyHealth] read failed; showing other health fields only", err);
    return { days: [], status: "failed" };
  }
}

/** Every daily reader goes through here, so all pages see the same values. */
function withGarminDays(metrics: HealthMetric[], garmin: GarminDailyHealth[]): HealthMetric[] {
  return garminMergeEnabled()
    ? mergeDailyHealth(metrics, garmin, GARMIN_DAILY_HEALTH_CUTOVER)
    : metrics;
}

export async function fetchHealthMetrics(
  uid: string,
  days = 90
): Promise<HealthMetric[]> {
  const cutoffStr = healthMetricsCutoffISO(days);

  const [snap, garmin] = await Promise.all([
    getDocs(
      query(
        collection(db, `users/${uid}/healthMetrics`),
        where("date", ">=", cutoffStr),
        orderBy("date", "desc")
      )
    ),
    fetchGarminDays(uid, cutoffStr),
  ]);
  return withGarminDays(snap.docs.map((d) => d.data() as HealthMetric), garmin.days)
    .sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Fetch all healthMetrics documents whose `date` field falls within the
 * inclusive [fromDate, toDate] range. Both bounds are ISO date strings
 * ("YYYY-MM-DD"). Used by the This Week dashboard to compute per-week
 * health KPI averages without subscribing to the full collection.
 */
export async function fetchHealthMetricsRange(
  uid: string,
  fromDate: string,
  toDate: string
): Promise<HealthMetric[]> {
  return (await fetchHealthMetricsRangeWithStatus(uid, fromDate, toDate)).metrics;
}

export async function fetchHealthMetricsRangeWithStatus(
  uid: string,
  fromDate: string,
  toDate: string
): Promise<HealthRead> {
  const [snap, garmin] = await Promise.all([
    getDocs(
      query(
        collection(db, `users/${uid}/healthMetrics`),
        where("date", ">=", fromDate),
        where("date", "<=", toDate),
        orderBy("date", "asc")
      )
    ),
    fetchGarminDays(uid, fromDate, toDate),
  ]);
  return { metrics: withGarminDays(snap.docs.map((d) => d.data() as HealthMetric), garmin.days), garminStatus: garmin.status };
}

export async function fetchAllHealthMetrics(
  uid: string
): Promise<HealthMetric[]> {
  return (await fetchAllHealthMetricsWithStatus(uid)).metrics;
}

export async function fetchAllHealthMetricsWithStatus(
  uid: string
): Promise<HealthRead> {
  const [snap, garmin] = await Promise.all([
    getDocs(
      query(
        collection(db, `users/${uid}/healthMetrics`),
        orderBy("date", "asc")
      )
    ),
    fetchGarminDays(uid, GARMIN_DAILY_HEALTH_CUTOVER),
  ]);
  return { metrics: withGarminDays(snap.docs.map((d) => d.data() as HealthMetric), garmin.days), garminStatus: garmin.status };
}

// ── Hourly Heart Rate ────────────────────────────────────────────────────────

export interface HourlyHeartRate {
  hourlyAvgBpm: Record<string, number>; // "0"–"23", only hours with data
  sampleCount: Record<string, number>;
  updatedAt: Timestamp;
  periodDays: number;
}

/**
 * Fetch the single hourlyHeartRate document (one-time getDoc, not a listener).
 * Returns null if the document doesn't exist.
 */
export async function fetchHourlyHeartRate(
  uid: string
): Promise<HourlyHeartRate | null> {
  const snap = await getDoc(
    doc(db, `users/${uid}/healthMetrics/hourlyHeartRate`)
  );
  if (!snap.exists()) return null;
  return snap.data() as HourlyHeartRate;
}

// ── Health Goals ─────────────────────────────────────────────────────────────

/** Single-direction metric goal (resting HR, steps, sleep, brushing). */
export interface MetricGoal {
  goal: number;
  /** % deviation from goal that triggers warning (default 5). */
  warningPct?: number;
  /** % deviation from goal that triggers danger (default 15). */
  dangerPct?: number;
}

/** Weight goal — target weight ± a tolerance band counted as success. */
export interface WeightGoal {
  goal: number;
  tolerance: number;
  warningPct?: number;
  dangerPct?: number;
}

/** BMI goal — a min/max range counted as success. */
export interface BMIGoal {
  min: number;
  max: number;
  warningPct?: number;
  dangerPct?: number;
}

export interface HealthGoals {
  weight?: WeightGoal;
  bmi?: BMIGoal;
  /** Lower-is-better. */
  restingHR?: MetricGoal;
  /** Higher-is-better. */
  steps?: MetricGoal;
  /** Higher-is-better, hours. */
  sleep?: MetricGoal;
  /** Higher-is-better, sessions per day. */
  brushing?: MetricGoal;
  /** Higher-is-better, daily active minutes. */
  exerciseMins?: MetricGoal;
  /** Higher-is-better, active calories burned per day. */
  moveCalories?: MetricGoal;
  /** Higher-is-better, stand hours per day. */
  standHours?: MetricGoal;
  /** Lower-is-better, minutes awake during sleep. */
  awakeMins?: MetricGoal;
  /** Higher-is-better, average brushing duration in minutes. */
  avgBrushMins?: MetricGoal;
  updatedAt?: Timestamp;
}

const HEALTH_GOALS_DOC = (uid: string) =>
  doc(db, `users/${uid}/settings/healthGoals`);

/** Fetch the single healthGoals document. Returns null if not yet created. */
export async function fetchHealthGoals(uid: string): Promise<HealthGoals | null> {
  const snap = await getDoc(HEALTH_GOALS_DOC(uid));
  if (!snap.exists()) return null;
  return snap.data() as HealthGoals;
}

/**
 * Save (replace) the healthGoals document. Strips undefined values so
 * Firestore doesn't choke on them — undefined fields effectively clear that
 * metric's goal on next read.
 */
export async function saveHealthGoals(
  uid: string,
  goals: HealthGoals
): Promise<void> {
  // JSON round-trip drops undefined keys (Firestore rejects undefined).
  const cleaned = JSON.parse(JSON.stringify(goals)) as HealthGoals;
  await setDoc(HEALTH_GOALS_DOC(uid), {
    ...cleaned,
    updatedAt: serverTimestamp(),
  });
}

/** Delete all goals (used by the modal's "Clear All Goals" action). */
export async function clearHealthGoals(uid: string): Promise<void> {
  await deleteDoc(HEALTH_GOALS_DOC(uid));
}
