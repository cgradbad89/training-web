/** Source-qualified daily health values for future owner-authorized consumers. */
export const garminDailyMetrics = {
  steps: ["count", "garmin.daily-steps"],
  activeKcal: ["kcal", "garmin.daily-active-energy"],
  restingKcal: ["kcal", "garmin.daily-resting-energy"],
  totalKcal: ["kcal", "garmin.daily-total-energy"],
  moderateMinutes: ["min", "garmin.moderate-intensity"],
  vigorousMinutes: ["min", "garmin.vigorous-intensity"],
  weightedMinutes: ["weighted min", "training-web.garmin-weighted-intensity"],
  sleepHours: ["h", "garmin.confirmed-main-sleep"],
  awakeMinutes: ["min", "garmin.confirmed-main-sleep-awake"],
  sleepStart: ["epoch ms", "garmin.confirmed-main-sleep-start"],
  sleepEnd: ["epoch ms", "garmin.confirmed-main-sleep-end"],
  deepSleepSeconds: ["s", "garmin.main-sleep-deep"],
  lightSleepSeconds: ["s", "garmin.main-sleep-light"],
  remSleepSeconds: ["s", "garmin.main-sleep-rem"],
  sleepScore: ["score", "garmin.main-sleep-overall-score"],
  restingHr: ["bpm", "garmin.daily-resting-hr"],
  overnightHrv: ["ms", "garmin.last-night-average-hrv"],
  vo2Max: ["mL/kg/min", "garmin.running-vo2-max"],
} as const;

export type DailyHealthMetric = keyof typeof garminDailyMetrics;
export type DailyHealthUnit = (typeof garminDailyMetrics)[DailyHealthMetric][0];
export type DailyHealthProvider = "garmin" | "apple" | "manual";
export type DailyHealthCompleteness = "complete" | "partial" | "unknown";
export type DailyHealthClocks = Readonly<{
  startAt: number;
  endAt: number;
  startOffsetMinutes: number;
  endOffsetMinutes: number;
}>;
export type DailyHealthWindow = Readonly<{
  kind: "civil-day" | "main-sleep" | "nightly-hrv" | "source-date";
  clocks?: DailyHealthClocks;
}>;

export type DailyHealthAvailability =
  | Readonly<{ state: "measured" | "measuredZero"; value: number }>
  | Readonly<{ state: "stale"; value: number; staleSince: number }>
  | Readonly<{ state: "unsupported" | "missing" | "pending" | "failed"; value?: never }>;

export type ResolvedDailyHealthCell = DailyHealthAvailability & Readonly<{
  sourceDate: string;
  sourceProvider: DailyHealthProvider;
  definition: string;
  unit: DailyHealthUnit;
  civilDay: "open" | "closed" | "unknown";
  completeness: DailyHealthCompleteness;
  window: DailyHealthWindow;
  observedAt?: number;
  lastCheckedAt?: number;
  observationRevision?: number;
  sourceUpdatedAt?: number;
  qualification?: "precise" | "rounded";
}>;

export type ResolvedHealthDay = Readonly<{
  date: string;
  policyVersion: string;
  projectionRevision: number;
  projectedAt: number;
  sleepMembership?: Readonly<{ state: "vacant" } | { state: "assigned"; startAt: number; endAt: number;
    endOffsetMinutes: number; sleepSeconds: number; observationRevision: number; staleSince?: number }>;
  intensityBasis?: Readonly<{ projectionRevision: number; weightedRevision: number;
    moderateMinutes: ResolvedDailyHealthCell; vigorousMinutes: ResolvedDailyHealthCell }>;
  metrics: Readonly<Partial<Record<DailyHealthMetric, ResolvedDailyHealthCell>>>;
}>;

export const appleDailyDefinitions = {
  steps: "apple.healthkit-steps",
  activeKcal: "apple.healthkit-active-energy",
  sleepHours: "apple.mea-noon-to-noon-asleep",
  awakeMinutes: "apple.mea-noon-to-noon-awake",
  sleepStart: "apple.mea-bedtime",
  sleepEnd: "apple.mea-wake-time",
  restingHr: "apple.healthkit-latest-resting-hr",
  vo2Max: "apple.healthkit-vo2-max",
} as const satisfies Partial<Record<DailyHealthMetric, string>>;
