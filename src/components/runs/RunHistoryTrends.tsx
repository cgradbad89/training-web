"use client";

import type { HealthWorkout } from "@/types/healthWorkout";
import { ActivityTrends, type TrendOptions } from "@/components/activities/ActivityTrends";

export function RunHistoryTrends({ runs, ...options }: { runs: HealthWorkout[] } & TrendOptions) {
  return <ActivityTrends rows={runs} runs {...options} />;
}
