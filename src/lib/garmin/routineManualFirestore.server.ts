import { createRoutineFirestoreAdapter, type RoutineFirestorePorts } from "./routineFirestoreAdapter.server";
import { createRoutineTerminalVerifier } from "./routineTerminalSettlement.server";

const base = "projects/malignant-metro/databases/training-garmin-private/documents";
const endpoint = "https://firestore.googleapis.com/v1/" + base + ":";
const verifyTerminalEvidence = createRoutineTerminalVerifier((_ticket, bucket, object) =>
  bucket === "malignant-metro-training-garmin-private" && typeof object === "string" && /^private-import\/[a-f0-9]{64}$/.test(object));

/** Detached production-shaped pins. The fixture build excludes this wrapper. */
export function createRoutineManualFirestore(ports: RoutineFirestorePorts) {
  return createRoutineFirestoreAdapter(ports, { base, endpoint, verifyTerminalEvidence });
}
