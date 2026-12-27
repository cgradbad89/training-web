import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  deleteField,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { COLLECTIONS } from "@/lib/firestore";
import { type UserSettings } from "@/types";
import { getRoutePoints } from "@/utils/routeCache";
import { workoutSourceFields } from "@/utils/providerWorkoutSummary";
import { requiresPublishedDetail } from "@/utils/workoutAnalysisRevision";
import { fetchRoutePoints } from "@/services/routes";

const PREFS_DOC = "prefs";
const DEFAULT_MAX_RUNS_FOR_HR_GATHER = 30;

function stripUndefined<T extends object>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

function parseOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function docToUserSettings(data: Record<string, unknown>): UserSettings {
  return {
    uid: (data.uid as string) ?? "",
    displayName: data.displayName as string | undefined,
    email: data.email as string | undefined,
    weightThresholdGreen:
      parseOptionalNumber(data.weightThresholdGreen) ?? 173,
    weightThresholdYellow:
      parseOptionalNumber(data.weightThresholdYellow) ?? 180,
    defaultTargetPaceSecPerMile:
      parseOptionalNumber(data.defaultTargetPaceSecPerMile) ?? 600,
    maxHeartRate: parseOptionalNumber(data.maxHeartRate),
    restingHeartRate: parseOptionalNumber(data.restingHeartRate),
    thresholdPaceSecPerMile: parseOptionalNumber(
      data.thresholdPaceSecPerMile
    ),
    suggestedMaxHeartRate: parseOptionalNumber(data.suggestedMaxHeartRate),
    suggestedThresholdPaceSecPerMile: parseOptionalNumber(
      data.suggestedThresholdPaceSecPerMile
    ),
    suggestionsUpdatedAt: data.suggestionsUpdatedAt as
      | UserSettings["suggestionsUpdatedAt"]
      | undefined,
    createdAt: (data.createdAt as string) ?? "",
    updatedAt: (data.updatedAt as string) ?? "",
  };
}

export async function fetchUserSettings(uid: string): Promise<UserSettings | null> {
  const ref = doc(db, COLLECTIONS.userSettings(uid), PREFS_DOC);
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  return docToUserSettings(snap.data() as Record<string, unknown>);
}

export async function saveUserSettings(
  uid: string,
  settings: Partial<UserSettings>
): Promise<void> {
  const ref = doc(db, COLLECTIONS.userSettings(uid), PREFS_DOC);
  const writes = Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [
      key,
      value === undefined ? deleteField() : value,
    ])
  );
  await setDoc(
    ref,
    {
      ...writes,
      uid,
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );
}

export async function saveUserSettingsSuggestions(
  uid: string,
  suggestions: Pick<
    UserSettings,
    "suggestedMaxHeartRate" | "suggestedThresholdPaceSecPerMile"
  >
): Promise<void> {
  const ref = doc(db, COLLECTIONS.userSettings(uid), PREFS_DOC);
  await setDoc(
    ref,
    {
      ...stripUndefined(suggestions),
      uid,
      updatedAt: new Date().toISOString(),
      suggestionsUpdatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

export async function gatherRecentRunHr(
  uid: string,
  maxRuns = DEFAULT_MAX_RUNS_FOR_HR_GATHER,
  effectiveRuns?: import("@/types/healthWorkout").HealthWorkout[]
): Promise<number[]> {
  // Settings already has the effective projection. Limit that projection, so
  // excluded runs never consume a slot or trigger a detail read.
  const candidates = effectiveRuns
    ? effectiveRuns.filter(w => w.isRunLike && w.hasRoute)
        .sort((a, b) => b.startDate.getTime() - a.startDate.getTime())
        .slice(0, maxRuns).map(workout => ({ id: workout.workoutId, workout }))
    : (await getDocs(query(
        collection(db, "users", uid, "healthWorkouts"),
        where("isRunLike", "==", true), where("hasRoute", "==", true),
        orderBy("startDate", "desc"), limit(maxRuns)
      ))).docs.map(row => ({ id: row.id, workout: workoutSourceFields(row.data()) }));
  const hrValues: number[] = [];
  for (const { id, workout } of candidates) {
    if (workout.publicationStatus === "withdrawn") continue;
    const points = requiresPublishedDetail(workout)
      ? await getRoutePoints(uid, id, { workout, geometryOnly: true })
      : await fetchRoutePoints(uid, id);
    for (const point of points) {
      if (point.hr != null) hrValues.push(point.hr);
    }
  }

  return hrValues;
}
