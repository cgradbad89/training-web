import type { ActivityRevision, MeasurementDefinition } from "./contracts";

type Interval = Readonly<{ startSeconds: number; endSeconds: number }>;

/** Coordinates, gaps and qualification travel with the channel that established them. */
export type RecordedChannel<U extends string = string> = ActivityRevision & Readonly<{
  originalGeneration: string;
  definition: MeasurementDefinition<U>;
  clock: "elapsed" | "active-timer";
  samples: readonly Readonly<{
    timestamp: string;
    clockSeconds: number;
    value: number;
    qualifiedCumulativeDistanceM?: number;
  }>[];
  pauseIntervals: readonly Interval[];
  missingIntervals: readonly Interval[];
  representedSeconds: number;
}>;

export type RecordedMeasurementPair<U extends string> = ActivityRevision & Readonly<{
  original: { value: number; definition: MeasurementDefinition<U>; generation: string };
  corrected?: { value: number; revision: string };
}>;

export type HeartRateComparisonEvidence = ActivityRevision & (
  | Readonly<{ kind: "native-drift"; percent: number; definition: MeasurementDefinition<"%"> }>
  | Readonly<{
      kind: "weighted-segments";
      definition: MeasurementDefinition<"bpm">;
      split: { clock: "active-timer"; seconds: number } | { clock: "recorded-distance"; meters: number };
      segments: readonly [WeightedSegment, WeightedSegment];
    }>
);

type WeightedSegment = Readonly<{ meanBpm: number; measuredSeconds: number; expectedSeconds: number }>;

export type RecordedZoneEvidence = ActivityRevision & Readonly<{
  definition: MeasurementDefinition<"s">;
  boundariesBpm: readonly number[];
  classifiedSeconds: readonly number[];
  unclassifiedSeconds: number;
  originalGeneration: string;
}>;
