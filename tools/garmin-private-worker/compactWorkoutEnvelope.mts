/** Detached private data format only; no decoder, provider, cloud, visibility or publication wiring. */
import { createHash } from "node:crypto";
import type { FitDecodeResult } from "../../src/lib/garmin/fitIntake";
import type { FitSourceEvidence } from "../../src/lib/garmin/fitNormalization";

const version = 1;
const type = "outdoor-running";
const cap = 512;
const capSeconds = 6 * 3600;
const capMeters = 150_000;
const from = Date.UTC(2000, 0, 1);
const until = Date.UTC(2100, 0, 1);
const keys = ["version", "type", "workoutRef", "startUtc", "elapsedSeconds", "timerSeconds", "recordedDistanceM"] as const;
const invalid = () => Error("Invalid private workout envelope");

type Pin = Readonly<{ workoutId: string; startMs: number }>;
type Observed = Readonly<FitSourceEvidence & { workoutId: string }>;
type Envelope = Readonly<{
  version: typeof version; type: typeof type; workoutRef: string; startUtc: string;
  elapsedSeconds: number; timerSeconds: number; recordedDistanceM: number;
}>;

function expected(pin: Pin) {
  if (!pin || typeof pin.workoutId !== "string" || !/^[1-9][0-9]{0,18}$/.test(pin.workoutId) ||
      BigInt(pin.workoutId) > BigInt("9223372036854775807") || !Number.isSafeInteger(pin.startMs) ||
      pin.startMs < from || pin.startMs >= until) throw invalid();
  return {
    // An opaque matching reference, not a cryptographic claim of anonymity.
    workoutRef: createHash("sha256").update("training-web-private-workout-v1\0" + pin.workoutId).digest("hex"),
    startUtc: new Date(pin.startMs).toISOString(),
  };
}

function measure(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max &&
    Math.round(value * 1000) / 1000 === value;
}

function envelope(pin: Pin, elapsedSeconds: unknown, timerSeconds: unknown, recordedDistanceM: unknown): Envelope {
  const { workoutRef, startUtc } = expected(pin);
  if (!measure(elapsedSeconds, capSeconds) || !measure(timerSeconds, elapsedSeconds) ||
      !measure(recordedDistanceM, capMeters)) throw invalid();
  return Object.freeze({ version, type, workoutRef, startUtc, elapsedSeconds, timerSeconds, recordedDistanceM });
}

const serialize = (value: Envelope): Buffer => Buffer.from(JSON.stringify(value), "utf8");

/**
 * Project the existing normalized SDK output, not the FIT inputs.
 * The caller must independently bind the observed source and approved pin to the same authenticated acquisition.
 * Runtime qualification for any new live worker is outside this module.
 */
export function encodeCompactWorkout(pin: Pin, observed: Observed, fit: FitDecodeResult): Buffer {
  try {
    const { startMs, workoutId } = pin;
    if (observed.workoutId !== workoutId || observed.environment !== "outdoor" ||
        observed.structured !== false || observed.manual !== false || fit.status !== "normalized") throw invalid();
    const { detail, evidence } = fit;
    if (detail.schemaVersion !== 1 || !Array.isArray(detail.sessions) || detail.sessions.length !== 1 ||
        !Array.isArray(detail.records) || detail.records.length < 1 ||
        evidence.counts.sessions !== 1 || evidence.counts.records !== detail.records.length ||
        evidence.normalizerVersion !== "garmin-fit-detail-v1" ||
        evidence.classificationVersion !== "garmin-outdoor-run-v1" ||
        evidence.clockPolicyVersion !== "garmin-session-elapsed-v1") throw invalid();
    const session = detail.sessions[0];
    if (session.sport !== "running" || (session.subtype !== undefined && session.subtype !== "generic" &&
        session.subtype !== "street") || session.startMs !== startMs) throw invalid();
    return serialize(envelope(pin, session.elapsedSeconds, session.timerSeconds, session.recordedDistanceM));
  } catch { throw invalid(); }
}

/** No fields are returned unless they reproduce the exact canonical, pinned bytes. */
export function decodeCompactWorkout(pin: Pin, raw: Uint8Array): Envelope {
  try {
    if (!(raw instanceof Uint8Array) || raw.byteLength < 1 || raw.byteLength > cap) throw invalid();
    const bytes = Buffer.from(raw);
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) throw invalid();
    const candidate = value as Record<string, unknown>;
    const clean = envelope(pin, candidate.elapsedSeconds, candidate.timerSeconds, candidate.recordedDistanceM);
    if (!bytes.equals(serialize(clean))) throw invalid();
    return clean;
  } catch { throw invalid(); }
}
