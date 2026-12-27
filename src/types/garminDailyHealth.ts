/** From this date the in-scope daily fields come only from Garmin. */
export const GARMIN_DAILY_HEALTH_CUTOVER = "2026-11-30";

/**
 * One day at users/{uid}/garminDailyHealth/{YYYY-MM-DD}. Only the server writes
 * it. A field Garmin did not report is absent, never zero.
 */
export interface GarminDailyHealth extends GarminDailyFields {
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

/** Optional observations. Body Battery latest is the level as of fetchedAt. */
export interface GarminDailyFields {
  sleep_score?: number;
  sleep_deep_mins?: number;
  sleep_light_mins?: number;
  sleep_rem_mins?: number;
  nap_total_mins?: number;
  sleep_awakenings?: number;
  sleep_avg_hr?: number;
  sleep_stress_avg?: number;
  sleep_respiration_avg?: number;
  stress_avg?: number;
  stress_max?: number;
  stress_rest_mins?: number;
  stress_low_mins?: number;
  stress_medium_mins?: number;
  stress_high_mins?: number;
  body_battery_latest?: number;
  body_battery_charged?: number;
  body_battery_drained?: number;
  resting_kcal?: number;
  total_kcal?: number;
}
