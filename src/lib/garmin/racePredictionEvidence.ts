import { isPerformanceInstant } from "@/utils/performanceEvidence";
import { HALF_MARATHON_METERS } from "@/utils/racePerformance";

export const genericPredictionDistances = [5_000, 10_000, HALF_MARATHON_METERS, 42_195] as const;

export type PredictionTarget =
  | { kind: "generic-current-fitness"; distanceMeters: typeof genericPredictionDistances[number] }
  | { kind: "course-current-prediction"; distanceMeters: number; raceId: string; courseRef: string; courseRevision: string };

type PredictionRequest = Readonly<{ ownerUid: string; asOf: string; target: PredictionTarget }>;

/** An invented internal envelope. The two targets describe capability as of observedAt. */
export type RacePredictionFixture = Readonly<{
  ownerUid: string;
  target: PredictionTarget;
  methodVersion: string;
  evidenceRef: string;
  revision: number;
  observedAt: string;
  availableAt: string;
  finishSeconds: number;
}>;

type PredictionEvidence = RacePredictionFixture & Readonly<{ source: "garmin"; qualification: "unqualified" }>;

export type SyntheticRacePredictionReader = Readonly<{
  mode: "synthetic";
  maxAgeMs: number;
  /** Latest revision available at the supplied cutoff, within this exact owner and target. */
  read(request: PredictionRequest): Promise<RacePredictionFixture | null>;
  /** Simulated independent validation and release authorization, evaluated on the exact evidence. */
  validationRef(evidence: PredictionEvidence): string | null;
  authorizationRef(evidence: PredictionEvidence, validationRef: string, asOf: string): string | null;
}>;

export type RacePredictionRead =
  | { state: "disabled" | "missing" | "failed" }
  | { state: "stale" | "unqualified"; evidence: PredictionEvidence }
  | { state: "synthetic-primary"; evidence: PredictionEvidence; validationRef: string; authorizationRef: string };

function matchesTarget(actual: PredictionTarget, expected: PredictionTarget): boolean {
  return actual.kind === expected.kind && actual.distanceMeters === expected.distanceMeters &&
    (actual.kind === "generic-current-fitness" || (expected.kind === "course-current-prediction" &&
      actual.raceId === expected.raceId && actual.courseRef === expected.courseRef && actual.courseRevision === expected.courseRevision));
}

function validTarget(target: PredictionTarget): boolean {
  if (target.kind === "generic-current-fitness") return genericPredictionDistances.includes(target.distanceMeters);
  return target.kind === "course-current-prediction" && Number.isFinite(target.distanceMeters) && target.distanceMeters > 0 &&
    Boolean(target.raceId && target.courseRef && target.courseRevision);
}

function normalizePrediction(request: PredictionRequest, fixture: RacePredictionFixture): PredictionEvidence | null {
  const { ownerUid, target, methodVersion, evidenceRef, revision, observedAt, availableAt, finishSeconds } = fixture;
  if (ownerUid !== request.ownerUid || !matchesTarget(target, request.target) || !methodVersion || !evidenceRef ||
      !Number.isSafeInteger(revision) || revision < 1 || !Number.isFinite(finishSeconds) || finishSeconds <= 0 ||
      !isPerformanceInstant(observedAt) || !isPerformanceInstant(availableAt) || Date.parse(observedAt) > Date.parse(availableAt) ||
      Date.parse(availableAt) > Date.parse(request.asOf)) return null;

  return {
    source: "garmin", qualification: "unqualified", ownerUid, target: { ...request.target }, methodVersion, evidenceRef, revision,
    observedAt: new Date(observedAt).toISOString(), availableAt: new Date(availableAt).toISOString(), finishSeconds,
  };
}

/** A real source and live primary selection require a separately implemented and approved integration. */
export function createRacePredictionEvidenceReader(fixtures?: SyntheticRacePredictionReader) {
  return async (request: PredictionRequest): Promise<RacePredictionRead> => {
    if (fixtures?.mode !== "synthetic") return { state: "disabled" };
    if (!request.ownerUid || !isPerformanceInstant(request.asOf) || !validTarget(request.target) ||
        !Number.isSafeInteger(fixtures.maxAgeMs) || fixtures.maxAgeMs < 0) throw new TypeError("Invalid prediction evidence request");
    try {
      const row = await fixtures.read(request);
      if (!row) return { state: "missing" };
      const evidence = normalizePrediction(request, row);
      if (!evidence) return { state: "failed" };
      if (Date.parse(request.asOf) - Date.parse(evidence.observedAt) > fixtures.maxAgeMs) return { state: "stale", evidence };
      const validationRef = fixtures.validationRef(evidence);
      const authorizationRef = validationRef && fixtures.authorizationRef(evidence, validationRef, request.asOf);
      return validationRef && authorizationRef
        ? { state: "synthetic-primary", evidence, validationRef, authorizationRef }
        : { state: "unqualified", evidence };
    } catch {
      return { state: "failed" };
    }
  };
}
