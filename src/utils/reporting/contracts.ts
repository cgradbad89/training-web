/** Presentation evidence only. Dates are ISO civil dates in the report's calendar. */
export type DateRange = Readonly<{ start: string; end: string }>;

export type ReportingPeriod = DateRange & Readonly<{
  timeZone: string;
  cutoff: { kind: "complete-day"; date: string } | { kind: "instant"; at: string };
}>;

export type ActivityRevision = Readonly<{ workoutId: string; revision?: string }>;

export type MeasurementDefinition<U extends string = string> = Readonly<{
  source: string;
  measure: string;
  unit: U;
  method: string;
  methodVersion: string;
  scope: string;
  configurationRevision?: string;
}>;

export type Observation =
  | Readonly<{ kind: "date"; date: string; timeZone: string }>
  | Readonly<{ kind: "instant"; at: string }>;

export type MeasurementCoverage = Readonly<{ measured: number; expected: number }>;

export type WithheldMeasurement = "missing" | "pending" | "unsupported" | "unqualified" | "failed" | "withdrawn";

export type Measurement<T, U extends string = string> = Readonly<{
  definition: MeasurementDefinition<U>;
  period?: ReportingPeriod;
  activity?: ActivityRevision;
  coverage?: MeasurementCoverage;
}> & (
  | Readonly<{ status: "measured" | "stale"; value: T; observed: Observation }>
  | Readonly<{ status: WithheldMeasurement; reason?: string }>
);

type HistorySourceEvidence =
  | Readonly<{ kind: "complete-enumeration"; rawCount?: never; limit?: never }>
  | Readonly<{ kind: "bounded-query"; rawCount: number; limit: number }>;

export type HistoryEvidence = Readonly<{
  resolution: "resolved" | "pending" | "failed";
  covered?: DateRange;
  /** Evidence from the reader, before any filtering. Omission does not establish exhaustion. */
  source?: HistorySourceEvidence;
  exhaustiveness: "verified" | "truncated" | "unknown";
  revision?: string;
}>;

export type ReportingCoverage = Readonly<{
  status: "complete" | "partial" | "unknown" | "failed";
  requested: DateRange;
  covered?: DateRange;
  revision?: string;
}>;

/** Proposed configuration evidence for future versioning decisions. No storage contract. */
export type AthleteConfigurationEvidence = Readonly<{
  athlete: string;
  sport: string;
  effectiveFrom: string;
  timeZone: string;
  revision: string;
  provenance: string;
  consentReference: string;
  maxHrBpm?: number;
  restingHrBpm?: number;
  thresholdSecondsPerMile?: number;
}>;

/** A calendar match or a wearable recording alone does not prove a performed log. */
export type WorkoutExecutionEvidence =
  | Readonly<{ status: "unavailable" | "ambiguous"; workoutId: string }>
  | Readonly<{
      status: "verified";
      workoutId: string;
      planId: string;
      entryId: string;
      executionId: string;
      prescriptionRevision: string;
      executionRevision: string;
    }>;
