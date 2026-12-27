import type { HealthMetric } from "@/services/healthMetrics";
import type { GarminDailyHealth } from "@/types/garminDailyHealth";

const garminFields = [
  "steps", "sleep_total_hours", "sleep_awake_mins", "sleep_start", "sleep_end", "resting_hr", "move_calories",
  "intensity_moderate_mins", "intensity_vigorous_mins",
  "sleep_score", "sleep_deep_mins", "sleep_light_mins", "sleep_rem_mins",
  "nap_total_mins", "sleep_awakenings", "sleep_avg_hr", "sleep_stress_avg",
  "sleep_respiration_avg", "stress_avg", "stress_max", "stress_rest_mins",
  "stress_low_mins", "stress_medium_mins", "stress_high_mins", "body_battery_latest",
  "body_battery_charged", "body_battery_drained", "resting_kcal", "total_kcal",

] as const satisfies readonly (keyof GarminDailyHealth & keyof HealthMetric)[];

/**
 * From the cutover the fields above come only from Garmin, even when Garmin has
 * nothing. Every other field, and every earlier date, is returned unchanged.
 * Days are joined by date and returned in ascending order.
 */
export function mergeDailyHealth(
  apple: HealthMetric[], garmin: GarminDailyHealth[], cutoverDate: string,
): HealthMetric[] {
  const days = new Map<string, HealthMetric>();
  for (const day of apple) {
    if (day.date < cutoverDate) {
      days.set(day.date, day);
      continue;
    }
    const passThrough = { ...day };
    for (const field of garminFields) delete passThrough[field];
    days.set(day.date, passThrough);
  }
  for (const source of garmin) {
    if (source.date < cutoverDate) continue;
    const values = Object.fromEntries(garminFields.filter(field => source[field] != null).map(field => [field, source[field]]));
    days.set(source.date, { ...days.get(source.date), date: source.date, ...values });
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}
