import type { RoutePoint } from "@/services/routes";
import type { HRStreamSample } from "@/services/hrStream";
import type { WorkoutSourceFields } from "./healthWorkout";

/** UTC epoch milliseconds. All optional measurements are already in canonical units. */
export interface DetailRecord {
  ordinal: number;
  tMs: number;
  latDeg?: number;
  lonDeg?: number;
  distanceM?: number;
  speedMps?: number;
  altitudeM?: number;
  hrBpm?: number;
  cadenceSpm?: number;
  powerW?: number;
  stepLengthM?: number;
  groundContactMs?: number;
  verticalOscillationCm?: number;
  verticalRatioPct?: number;
}

interface TimedSummary {
  startMs: number;
  summaryTimestampMs?: number;
  timerSeconds: number;
  elapsedSeconds: number;
  avgHeartRate?: number;
  maxHeartRate?: number;
  cadenceSPM?: number;
  reportedSpeedMps?: number;
  elevationGainM?: number;
  elevationLossM?: number;
  avgPowerW?: number;
  maxPowerW?: number;
  stepLengthM?: number;
  groundContactMs?: number;
  verticalOscillationCm?: number;
  verticalRatioPct?: number;
}

export interface DetailSession extends TimedSummary {
  sessionIndex: number;
  sport: string;
  subtype?: string;
  recordedDistanceM?: number;
  zones?: { mode: string; thresholds: number[]; secondsByBin: number[] };
}

export interface DeviceLap extends TimedSummary {
  lapIndex: number;
  sessionIndex?: number;
  distanceM?: number;
  derivedEndMs?: number;
}

export interface DetailEvent {
  ordinal: number;
  tMs: number;
  type: string;
  eventType: string;
  sessionIndex?: number;
}

export interface PauseInterval {
  fromMs: number;
  toMs: number;
  fromEventOrdinal: number;
  toEventOrdinal: number;
}

export interface ChannelCoverage {
  validCount: number;
  eligibleRecordCount: number;
  availability: "measured" | "missing";
  sensorRole?: string;
  source?: string;
}

export type DetailChannel = "gps" | "distance" | "speed" | "altitude" | "hr" | "cadence" |
  "power" | "stepLength" | "groundContact" | "verticalOscillation" | "verticalRatio";

export interface NormalizedDetail {
  schemaVersion: 1;
  records: DetailRecord[];
  laps: DeviceLap[];
  sessions: DetailSession[];
  events: DetailEvent[];
  pauseIntervals: PauseInterval[];
  coverage: Partial<Record<DetailChannel, ChannelCoverage>> & {
    gps: ChannelCoverage;
    hr: ChannelCoverage;
    pauseState: "resolved" | "unresolved";
  };
}

export type DetailIdentity = { workoutId: string } &
  Required<Pick<WorkoutSourceFields, "activeGeneration" | "publicationRevision">>;
export type DetailParent = { workoutId: string } & WorkoutSourceFields;

export type GeometryPoint = Omit<RoutePoint, "altitude"> & { altitude?: number };
export type Observations<T> = { status: "available"; values: T[] } | { status: "unavailable" };

/** Supplied independently of device laps, for the same generation as the stream. */
export interface MileHR {
  mile: number;
  avgBpm: number;
  sampleCount: number;
}

/** Original running session only. An empty object means no selected values
 * survived. Older readers and other sports omit this extension entirely. */
export type RunningDynamics = Pick<DetailSession,
  "avgPowerW" | "maxPowerW" | "stepLengthM" | "groundContactMs" | "verticalOscillationCm" | "verticalRatioPct">;

export interface DetailProjection {
  /** Disabled Garmin candidate. Verification only, never a native mile HR cache. */
  splitHeartRate?: import("@/utils/garminSplitHr").SplitHeartRateProof;
  /** Original session maximum in bpm, only on full settled running detail. */
  maxHeartRate?: number;
  runningDynamics?: RunningDynamics;
  geometry: Observations<GeometryPoint>;
  /** Full-resolution input only. Consumers still apply their own calculation gates. */
  altitudeRoute: Observations<RoutePoint>;
  hrStream: Observations<HRStreamSample>;
  mileHR: Observations<MileHR>;
  /** Ordinals with a decrease from the last measured distance, or a resumption after missing distance. */
  distanceBreaks: { ordinal: number; reset: boolean; afterMissing: boolean }[];
}

export type DetailOutcome =
  | { status: "complete"; detail: NormalizedDetail; projection: DetailProjection }
  | { status: "partial"; displayGeometry: GeometryPoint[] }
  | { status: "unsupported"; reason: "schema" | "activity" }
  | { status: "invalid"; reason: string }
  | { status: "unavailable"; reason: "withdrawn" | "absent" }
  | { status: "failed" | "cancelled" | "stale" };

export interface WorkoutDetailReader {
  read(identity: DetailIdentity, options?: { maxRecords?: number; signal?: AbortSignal }):
    Promise<DetailOutcome & { identity: DetailIdentity }>;
}
