import type { HealthWorkout } from "@/types/healthWorkout";
import type { DetailSession } from "@/types/workoutDetail";
import { withoutUnverifiedWorkoutCaches } from "@/utils/workoutAnalysisRevision";
import { withProviderWorkoutSummary } from "@/utils/providerWorkoutSummary";
import type { GarminClaim, GarminPublicationHead } from "./canonicalState";
import type { GarminActivityDetail } from "./providerResponses";
import type { GarminStagingManifest } from "./staging";
import { sha256 } from "./stagingCodec";

const projectProviderSummary = withProviderWorkoutSummary(() => null);

export function canonicalGarminJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
      : item);
}

export function garminManifestDigest(manifest: GarminStagingManifest): string {
  return sha256(canonicalGarminJson(manifest));
}

export function garminSourceRevision(claim: GarminClaim, detail: GarminActivityDetail, fitSha256: string): string {
  const { startTimeLocal, startTimeGMT, typeKey, timeZone, isOriginal, manualActivity, summaryDTO } = detail;
  return sha256(canonicalGarminJson([
    "garmin-source-revision-v1", claim.scope.namespace, claim.canonicalKey,
    { startTimeLocal, startTimeGMT, typeKey, timeZone, isOriginal, manualActivity, summaryDTO },
    fitSha256,
  ]));
}

type NormalizationRevisionInput = Pick<GarminStagingManifest, "streamSchemaVersion"> & {
  evidence: Omit<GarminStagingManifest["evidence"], "normalizerVersion"> & { normalizerVersion: string };
};

export function garminNormalizationRevision(manifest: NormalizationRevisionInput): string {
  const { streamSchemaVersion, evidence } = manifest;
  return sha256(canonicalGarminJson([
    "garmin-normalization-v1", streamSchemaVersion, evidence.normalizedSha256, evidence.normalizerVersion,
    evidence.parserVersion, evidence.decoderCommit, evidence.decoderProfileVersion,
    evidence.classificationVersion, evidence.clockPolicyVersion,
  ]));
}

export function candidateSummary(
  claim: GarminClaim, manifest: GarminStagingManifest, session: DetailSession, provider: GarminActivityDetail, revision: number,
) {
  const activeGeneration = manifest.generation;
  const publicationRevision = revision;
  return projectProviderSummary(claim.workoutId, {
    workoutId: claim.workoutId, sourceProvider: "garmin", activeGeneration, publicationRevision,
    publicationStatus: "published", activityType: "running", displayType: "Run", isRunLike: true,
    startDate: new Date(provider.startTimeGMT + "Z"), distanceMeters: provider.summaryDTO.distance,
    avgHeartRate: session.avgHeartRate, cadenceSPM: session.cadenceSPM, elevationGainM: session.elevationGainM,
    importedAt: new Date(claim.importedAt),
    sourceUpdatedAt: manifest.source.sourceUpdatedAt === undefined ? undefined : new Date(manifest.source.sourceUpdatedAt),
  }, {
    workoutId: claim.workoutId, activeGeneration, publicationRevision, environment: "outdoor", sessionCount: 1,
    timerSeconds: session.timerSeconds, elapsedSeconds: session.elapsedSeconds,
  });
}

/** Only the synthetic publication reader uses this projection. The original
 * native row (including provenance and its detail children) remains intact. */
export function projectLinkedNativeWorkout(native: HealthWorkout, head: GarminPublicationHead): HealthWorkout {
  const { content, revision } = head;
  if (!content) return withoutUnverifiedWorkoutCaches({ ...native, publicationRevision: revision });
  const { summary, selectedFields, detailCoverage } = content;
  const selected = new Set(selectedFields);
  const durationSeconds = selected.has("timing") ? summary.durationSeconds! : native.durationSeconds;
  const distanceMeters = selected.has("distance") ? summary.distanceMeters! : native.distanceMeters;
  const distanceMiles = selected.has("distance") ? summary.distanceMiles! : native.distanceMiles;
  const clocksChanged = selected.has("timing") || selected.has("distance");
  return withoutUnverifiedWorkoutCaches({
    ...native,
    ...(selected.has("timing") ? { startDate: summary.startDate!, endDate: summary.endDate!, durationSeconds } : {}),
    ...(selected.has("distance") ? { distanceMeters, distanceMiles } : {}),
    ...(clocksChanged ? {
      avgPaceSecPerMile: distanceMiles > 0 ? durationSeconds / distanceMiles : null,
      avgSpeedMPS: durationSeconds > 0 && distanceMeters !== null ? distanceMeters / durationSeconds : null,
    } : {}),
    ...(selected.has("averageHeartRate") ? { avgHeartRate: summary.avgHeartRate } : {}),
    ...(selected.has("cadence") ? { cadenceSPM: summary.cadenceSPM } : {}),
    ...(selected.has("elevation") ? { elevationGainM: summary.elevationGainM } : {}),
    activeGeneration: summary.activeGeneration, publicationRevision: revision, publicationStatus: "published",
    ...detailCoverage, hasRoute: detailCoverage.routePointCount > 0,
    ...(detailCoverage.routePointCount > 0 ? { routeComplete: true } : { routeComplete: undefined }),
  });
}
