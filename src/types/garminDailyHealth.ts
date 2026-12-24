/** From this date the in-scope daily fields come only from Garmin. */
export const GARMIN_DAILY_HEALTH_CUTOVER = "2026-11-30";

/**
 * One day at users/{uid}/garminDailyHealth/{YYYY-MM-DD}. Only the server writes
 * it. A field Garmin did not report is absent, never zero.
 */
export interface GarminDailyHealth {
  /** Garmin calendarDate, the watch's local date. */
  date: string;
  steps?: number;
  sleep_total_hours?: number;
  sleep_awake_mins?: number;
  /** ISO 8601 UTC. */
  sleep_start?: string;
  /** ISO 8601 UTC. */
  sleep_end?: string;
  resting_hr?: number;
  move_calories?: number;
  intensity_moderate_mins?: number;
  intensity_vigorous_mins?: number;
  source: "garmin";
  /** ISO 8601 UTC. */
  fetchedAt: string;
}
