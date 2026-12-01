import type {
  MeasurementAvailability, ProviderWorkoutSummary, WorkoutMeasurementChannel, WorkoutSourceFields, WorkoutSummaryEvidence,
} from "@/types/healthWorkout";

type Parent = Record<string, unknown>;

export function workoutSourceFields(data: Parent): WorkoutSourceFields {
  const fields: WorkoutSourceFields = {};
  if (typeof data.sourceProvider === "string") fields.sourceProvider = data.sourceProvider;
  if (typeof data.activeGeneration === "string" && data.activeGeneration.trim()) {
    fields.activeGeneration = data.activeGeneration;
  }
  const revision = data.publicationRevision;
  if (typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0) {
    fields.publicationRevision = revision;
  }
  if (data.publicationStatus === "published" || data.publicationStatus === "withdrawn") {
    fields.publicationStatus = data.publicationStatus;
  }
  return fields;
}

function nonnegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function availability(value: number | null): MeasurementAvailability {
  return value === null ? "unavailable" : "measured";
}

function instant(value: unknown): Date | null {
  if (value && typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    value = value.toDate();
  }
  if (typeof value === "string") {
    const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
    if (!match) return null;
    const day = new Date(match[1] + "T00:00:00Z");
    if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(match[1] + "T")) return null;
    value = new Date(value);
  }
  return value instanceof Date && Number.isFinite(value.getTime()) ? value : null;
}

function projectSummary(id: string, data: Parent, evidence: WorkoutSummaryEvidence): ProviderWorkoutSummary | null {
  const fields = workoutSourceFields(data);
  // The evidence and parent must describe the same workout and revision.
  if (!id || data.workoutId !== id || evidence.workoutId !== id || data.sourceProvider !== "garmin") return null;
  if (data.activeGeneration !== evidence.activeGeneration || data.publicationRevision !== evidence.publicationRevision ||
      fields.publicationRevision !== data.publicationRevision || fields.activeGeneration !== data.activeGeneration) return null;
  if (data.publicationStatus !== undefined &&
      !(fields.publicationStatus === "published" && fields.activeGeneration && fields.publicationRevision)) return null;

  // Only the mapped, single-session outdoor running class has provisional clock/rate semantics.
  if (data.activityType !== "running" || data.isRunLike !== true || data.displayType !== "Run" ||
      evidence.environment !== "outdoor" || evidence.sessionCount !== 1 || evidence.providerManual === true) return null;

  const startDate = instant(data.startDate);
  const elapsedSeconds = nonnegative(evidence.elapsedSeconds);
  const timer = nonnegative(evidence.timerSeconds);
  const durationSeconds = timer !== null && elapsedSeconds !== null && timer > elapsedSeconds ? null : timer;
  const endDate = startDate && elapsedSeconds !== null
    ? instant(new Date(startDate.getTime() + elapsedSeconds * 1000)) : null;
  function measurement(key: WorkoutMeasurementChannel): { value: number | null; state: MeasurementAvailability } {
    if (evidence.unsupportedChannels?.includes(key)) return { value: null, state: "unsupported" };
    const raw = nonnegative(data[key]);
    const value = key === "avgHeartRate" && raw === 0 ? null : raw;
    return { value, state: availability(value) };
  }
  const distance = measurement("distanceMeters");
  const heartRate = measurement("avgHeartRate");
  const cadence = measurement("cadenceSPM");
  const elevation = measurement("elevationGainM");
  const distanceMeters = distance.value;
  const distanceMiles = distanceMeters === null ? null : distanceMeters / 1609.344;

  return {
    ...fields,
    workoutId: id, sourceProvider: "garmin", sourceName: "Garmin",
    activityType: "running", displayType: "Run", name: "Run", isRunLike: true,
    importedAt: instant(data.importedAt), sourceUpdatedAt: instant(data.sourceUpdatedAt),
    startDate, endDate, durationSeconds, elapsedSeconds, distanceMeters, distanceMiles,
    avgPaceSecPerMile: durationSeconds !== null && distanceMiles !== null && distanceMiles > 0
      ? nonnegative(durationSeconds / distanceMiles) : null,
    avgSpeedMPS: durationSeconds !== null && durationSeconds > 0 && distanceMeters !== null
      ? nonnegative(distanceMeters / durationSeconds) : null,
    avgHeartRate: heartRate.value, cadenceSPM: cadence.value, elevationGainM: elevation.value, calories: null,
    availability: {
      durationSeconds: availability(durationSeconds), elapsedSeconds: availability(elapsedSeconds),
      distanceMeters: distance.state, avgHeartRate: heartRate.state,
      cadenceSPM: cadence.state, elevationGainM: elevation.state,
      calories: "unsupported", // G19: no approved Apple-equivalent active energy.
    },
  };
}

/** Only callers supplying normalized evidence receive the nullable provider view.
 * Legacy consumers cannot accept missing dates, distance or energy. Fail closed
 * if a direct Garmin parent ever reaches them before publication is authorized. */
export function withProviderWorkoutSummary<T>(readLegacy: (id: string, data: Parent) => T) {
  function read(id: string, data: Parent, evidence: WorkoutSummaryEvidence): ProviderWorkoutSummary | null;
  function read(id: string, data: Parent): T;
  function read(id: string, data: Parent, evidence?: WorkoutSummaryEvidence) {
    if (evidence) return projectSummary(id, data, evidence);
    if (data.sourceProvider === "garmin") {
      throw new Error("Direct Garmin workouts require a provider-aware summary reader");
    }
    return readLegacy(id, data);
  }
  return read;
}
