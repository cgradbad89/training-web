/** Detached owner-only summary projection. No HTTP, SDK, or production wiring. */
import { createHash } from "node:crypto";
import { decodeCompactWorkout } from "./compactWorkoutEnvelope.mts";
import type { Generation, ImportPin, ImportStatus } from "./durableImport.mts";
import { compareStamp, cutoffStamp, validAcquisitionProfile } from "./acquisitionEvidence.mts";

type Summary = Readonly<{
  source: "Garmin";
  sport: "outdoor-running";
  startUtc?: string;
  recordedDistanceM?: number;
  elapsedSeconds?: number;
  timerSeconds?: number;
}>;
type Metric = "startUtc" | "recordedDistanceM" | "elapsedSeconds" | "timerSeconds";
type Qualification = Readonly<{
  schema: "garmin-compact-outdoor-v1";
  owner: string;
  account: string;
  fields: readonly Metric[];
}>;
type Selection = Readonly<{ pin: ImportPin; startMs: number }>;
type ReadResult = Readonly<{ status: ImportStatus; generation?: Generation }>;
const metrics = ["startUtc", "recordedDistanceM", "elapsedSeconds", "timerSeconds"] as const;

export function createQualifiedPrivateWorkoutSummary(ports: {
  /** Must use the exact signed selection and the durable visibility check, never an import acknowledgement. */
  readVisible(selection: Selection): Promise<ReadResult>;
  /** Must fetch only this immutable generation, with a cap enforced during transport. */
  readExact(generation: Generation, limit: 512): Promise<Uint8Array | undefined>;
}) {
  return async function read(input: {
    /** Supply only the verified server session UID, never an identity from the request body. */
    ownerUid: string;
    /** Supply both selection and qualification from trusted server-side scope. */
    selection: Selection;
    qualification: Qualification | undefined;
  }): Promise<Summary | undefined> {
    try {
      const { ownerUid, qualification, selection } = input;
      const { pin, startMs } = selection;
      if (!ownerUid || ownerUid !== pin.owner || !validAcquisitionProfile(pin.acquisition) ||
          !Number.isSafeInteger(pin.cutoff) || !Number.isSafeInteger(startMs) ||
          startMs >= pin.cutoff ||
          qualification?.schema !== "garmin-compact-outdoor-v1" ||
          qualification.owner !== ownerUid || qualification.account !== pin.account) return;
      const fields = new Set(qualification.fields);
      if (!fields.size || fields.size !== qualification.fields.length ||
          [...fields].some(field => !metrics.includes(field))) return;
      const pinned = Object.freeze({ startMs, pin: Object.freeze({ ...pin, acquisition: Object.freeze({
        authorityDigest: pin.acquisition.authorityDigest, steps: Object.freeze([...pin.acquisition.steps]),
      }) }) });
      const { status, generation } = await ports.readVisible(pinned);
      if (status !== "published" || !generation ||
          !/^private-import\/[a-f0-9]{64}$/.test(generation.key) ||
          !/^[1-9][0-9]{0,29}$/.test(generation.generation) ||
          !/^[a-f0-9]{64}$/.test(generation.digest) ||
          !Number.isSafeInteger(generation.created?.seconds) || generation.created.seconds < 0 ||
          !Number.isInteger(generation.created.nanoseconds) || generation.created.nanoseconds < 0 ||
          generation.created.nanoseconds >= 1e9 ||
          compareStamp(generation.created, cutoffStamp(pinned.pin.cutoff)) >= 0) return;
      const expected = Object.freeze({ ...generation, created: Object.freeze({ ...generation.created }) });
      const raw = await ports.readExact(expected, 512);
      if (!(raw instanceof Uint8Array) || raw.byteLength < 1 || raw.byteLength > 512) return;
      const bytes = Buffer.from(raw);
      if (createHash("sha256").update(bytes).digest("hex") !== expected.digest) return;
      const workout = decodeCompactWorkout({ workoutId: pinned.pin.workout, startMs: pinned.startMs }, bytes);
      return Object.freeze({
        source: "Garmin", sport: "outdoor-running",
        ...(fields.has("startUtc") ? { startUtc: workout.startUtc } : {}),
        ...(fields.has("recordedDistanceM") ? { recordedDistanceM: workout.recordedDistanceM } : {}),
        ...(fields.has("elapsedSeconds") ? { elapsedSeconds: workout.elapsedSeconds } : {}),
        ...(fields.has("timerSeconds") ? { timerSeconds: workout.timerSeconds } : {}),
      });
    } catch {
      // No fallback to a prior successful view; nothing is visible on an uncertain read.
      return undefined;
    }
  };
}
