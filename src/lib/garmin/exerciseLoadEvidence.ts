import type { DetailIdentity } from "@/types/workoutDetail";
import { isPerformanceInstant } from "@/utils/performanceEvidence";
import { sameWorkoutDetail } from "@/utils/workoutAnalysisRevision";

export type ExerciseLoadKey = Readonly<{
  ownerUid: string;
  workoutId: string;
  definition: string;
}>;

export type ExerciseLoadMeasurement =
  | { state: "measured"; value: number }
  | { state: "missing" | "unsupported" | "withdrawn" };

/** Internal fixture envelope. A provider adapter and provider semantics are pending qualification. */
export type ExerciseLoadFixture = Readonly<{
  key: ExerciseLoadKey;
  workout: DetailIdentity;
  revision: number;
  evidenceRef: string;
  observedAt: string;
  recordedAt: string;
  measurement: ExerciseLoadMeasurement;
}>;

export type ExerciseLoadEvidence = ExerciseLoadFixture & Readonly<{
  source: "garmin";
  metric: "exercise-load";
  qualification: "unqualified";
}>;

type WriteOutcome = "inserted" | "replayed" | "superseded" | "conflict";
type WriteDecision = Readonly<{ state: WriteOutcome; append?: ExerciseLoadEvidence }>;

/** The adapter compares the current head and appends in one atomic operation.
 * readAt returns the highest admitted revision with recordedAt <= asOf.
 * The source partition is exclusively Garmin Exercise Load.
 */
export interface ExerciseLoadStore {
  transact(key: ExerciseLoadKey, decide: (head: ExerciseLoadEvidence | null) => WriteDecision): Promise<WriteOutcome>;
  readAt(key: ExerciseLoadKey, asOf: string): Promise<ExerciseLoadEvidence | null>;
}

type Acquisition =
  | { state: "received"; fixture: ExerciseLoadFixture }
  | { state: "missing" | "unsupported" | "failed" };

export type SyntheticExerciseLoadIntegration = Readonly<{
  mode: "synthetic";
  acquire(key: ExerciseLoadKey): Promise<Acquisition>;
  store: ExerciseLoadStore;
}>;

function sameKey(a: ExerciseLoadKey, b: ExerciseLoadKey): boolean {
  return a.ownerUid === b.ownerUid && a.workoutId === b.workoutId && a.definition === b.definition;
}

function positiveRevision(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function normalize(key: ExerciseLoadKey, fixture: ExerciseLoadFixture): ExerciseLoadEvidence | null {
  const { workout, revision, evidenceRef, observedAt, recordedAt, measurement } = fixture;
  if (!sameKey(key, fixture.key) || !key.ownerUid || !key.workoutId || !key.definition ||
      workout.workoutId !== key.workoutId || !workout.activeGeneration || !positiveRevision(workout.publicationRevision) ||
      !positiveRevision(revision) || !evidenceRef || !isPerformanceInstant(observedAt) || !isPerformanceInstant(recordedAt) ||
      Date.parse(observedAt) > Date.parse(recordedAt)) return null;

  const state = measurement.state;
  if (state === "measured") {
    if (!Number.isFinite(measurement.value) || measurement.value < 0) return null;
  } else if (state !== "missing" && state !== "unsupported" && state !== "withdrawn") {
    return null;
  }

  return {
    key: { ownerUid: key.ownerUid, workoutId: key.workoutId, definition: key.definition },
    workout: { workoutId: workout.workoutId, activeGeneration: workout.activeGeneration, publicationRevision: workout.publicationRevision },
    source: "garmin", metric: "exercise-load", qualification: "unqualified", revision, evidenceRef,
    observedAt: new Date(observedAt).toISOString(), recordedAt: new Date(recordedAt).toISOString(),
    measurement: state === "measured" ? { state, value: measurement.value || 0 } : { state },
  };
}

function decideWrite(head: ExerciseLoadEvidence | null, next: ExerciseLoadEvidence): WriteDecision {
  if (!head) return { state: "inserted", append: next };
  if (next.revision < head.revision) return { state: "superseded" };
  if (next.revision === head.revision) {
    const sameMeasurement = head.measurement.state === "measured" && next.measurement.state === "measured"
      ? head.measurement.value === next.measurement.value : head.measurement.state === next.measurement.state;
    const unchanged = sameWorkoutDetail(head.workout, next.workout) && head.evidenceRef === next.evidenceRef &&
      head.observedAt === next.observedAt && sameMeasurement;
    return { state: unchanged ? "replayed" : "conflict" };
  }
  if (next.recordedAt < head.recordedAt || next.workout.publicationRevision < head.workout.publicationRevision ||
      (next.workout.publicationRevision === head.workout.publicationRevision && !sameWorkoutDetail(head.workout, next.workout))) {
    return { state: "conflict" };
  }
  return { state: "inserted", append: next };
}

function normalizeStoredRow(key: ExerciseLoadKey, row: ExerciseLoadEvidence): ExerciseLoadEvidence | null {
  return row.source === "garmin" && row.metric === "exercise-load" && row.qualification === "unqualified"
    ? normalize(key, row) : null;
}

export type ExerciseLoadRead =
  | { state: "disabled" }
  | { state: "missing" | "failed"; evidence: null }
  | { state: "measured" | "missing" | "unsupported" | "withdrawn" | "stale" | "workout-revision-mismatch"; evidence: ExerciseLoadEvidence };

export function createExerciseLoadIntegration(fixtures?: SyntheticExerciseLoadIntegration) {
  return {
    async acquire(key: ExerciseLoadKey): Promise<WriteOutcome | "disabled" | "missing" | "unsupported" | "failed" | "invalid"> {
      if (fixtures?.mode !== "synthetic") return "disabled";
      try {
        const attempt = await fixtures.acquire(key);
        if (attempt.state !== "received") return attempt.state;
        const next = normalize(key, attempt.fixture);
        if (!next) return "invalid";
        return await fixtures.store.transact(key, row => {
          const head = row && normalizeStoredRow(key, row);
          return row && !head ? { state: "conflict" } : decideWrite(head, next);
        });
      } catch {
        return "failed";
      }
    },

    async read(key: ExerciseLoadKey, workout: DetailIdentity, asOf: string, maxAgeMs?: number): Promise<ExerciseLoadRead> {
      if (fixtures?.mode !== "synthetic") return { state: "disabled" };
      if (!isPerformanceInstant(asOf) || (maxAgeMs !== undefined && (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0))) throw new TypeError("Invalid Exercise Load cutoff");
      try {
        const row = await fixtures.store.readAt(key, asOf);
        if (!row) return { state: "missing", evidence: null };
        const evidence = normalizeStoredRow(key, row);
        const cutoff = Date.parse(asOf);
        if (!evidence || Date.parse(evidence.recordedAt) > cutoff) return { state: "failed", evidence: null };
        if (!sameWorkoutDetail(workout, evidence.workout)) return { state: "workout-revision-mismatch", evidence };
        if (evidence.measurement.state !== "measured") return { state: evidence.measurement.state, evidence };
        return { state: maxAgeMs !== undefined && cutoff - Date.parse(evidence.observedAt) > maxAgeMs ? "stale" : "measured", evidence };
      } catch {
        return { state: "failed", evidence: null };
      }
    },
  };
}
