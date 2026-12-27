// Detached ordinary-outdoor FIT port. No credential, network, storage, or runtime composition.
import type { AddedObservation, AddedOutcome, Observation, Outcome, RunObservation, RunOutcome } from "../../src/lib/garmin/outdoorPolicy";
import { Worker } from "node:worker_threads";
import type { GarminOriginal } from "../../src/lib/garmin/client.ts";
import type { FitDecodeResult } from "../../src/lib/garmin/fitIntake.ts";
import { fitDecoder, fitLimits } from "../../src/lib/garmin/fitLimits.mjs";
import type {
  GarminActivityDetail,
  GarminActivityId,
  GarminAssociatedWorkout,
} from "../../src/lib/garmin/providerResponses.ts";

type ImmutableTarget = Readonly<{ activityId: GarminActivityId; utcStartMs: number; cutoff: number }>;
type Source = Readonly<{
  activityId: GarminActivityId;
  utcStartMs: number;
  environment: "outdoor" | "indoor" | "unknown";
  manual: boolean;
  structured: boolean;
}>;
type Failure = Extract<FitDecodeResult, { status: "rejected" }>;
let active = false;
const rejected = (code: Failure["code"]): Failure => ({ status: "rejected", code });
const workerUrl = new URL("../../src/lib/garmin/fitIntakeWorker.mjs", import.meta.url);
const validId = (value: unknown) =>
  typeof value === "string" &&
  /^[1-9][0-9]{0,18}$/.test(value) &&
  BigInt(value) <= BigInt("9223372036854775807");
const validTime = (value: unknown): value is number =>
  Number.isSafeInteger(value) && typeof value === "number" && value > 0;

export function createOrdinaryOutdoorFitDecoder(target: ImmutableTarget) {
  if (!validId(target.activityId) || !validTime(target.utcStartMs) || !validTime(target.cutoff)) {
    throw Error("invalid ordinary FIT target");
  }
  const { activityId, utcStartMs, cutoff } = Object.freeze({ ...target });

  return async function decode(input: {
    original: GarminOriginal;
    detail: GarminActivityDetail;
    associated: readonly GarminAssociatedWorkout[];
    // Legacy v1 supervised / fixture contracts only. Owner v2 uses decodeOwnerOriginal.
    // Never infer outdoor from "running", an empty list, the caller, or synthetic defaults.
    source: Source;
    signal: AbortSignal;
  }): Promise<FitDecodeResult> {
    const { original, detail, associated, source, signal } = input;
    if (signal.aborted) return rejected("cancelled");
    const remaining = cutoff - Date.now();
    if (remaining < 1) return rejected("timeout");
    if (
      !original ||
      original.activityId !== activityId ||
      original.contentType !== "application/x-zip-compressed" ||
      !(original.bytes instanceof Uint8Array) ||
      !original.bytes.byteLength ||
      !detail ||
      detail.activityId !== activityId ||
      detail.typeKey !== "running" ||
      detail.timeZone !== "America/New_York" ||
      detail.isOriginal !== true ||
      detail.manualActivity !== false ||
      !/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d\.\d{1,9}$/.test(detail.startTimeGMT) ||
      Date.parse(detail.startTimeGMT + "Z") !== utcStartMs ||
      !Array.isArray(associated) ||
      associated.length !== 0 ||
      !source ||
      source.activityId !== activityId ||
      source.utcStartMs !== utcStartMs ||
      source.environment !== "outdoor" ||
      source.manual !== false ||
      source.structured !== false
    )
      return rejected("input");
    const result = await runBounded(original.bytes, cutoff, signal, {
      environment: source.environment,
      manual: source.manual,
      structured: source.structured,
    });
    if ("state" in result) return rejected("worker");
    if (result.status !== "normalized") return result;
    if (
      result.detail.sessions.length !== 1 ||
      result.detail.sessions[0].startMs !== utcStartMs ||
      result.detail.sessions[0].sport !== "running" ||
      result.evidence.counts.sessions !== 1 ||
      result.evidence.parserVersion !== fitDecoder.parserVersion ||
      result.evidence.decoderProfileVersion !== fitDecoder.profileVersion ||
      result.evidence.decoderCommit !== fitDecoder.commit
    )
      return rejected("input");
    return result;
  };
}

export async function decodeOwnerOriginal(
  original: Uint8Array,
  cutoff: number,
  signal: AbortSignal,
  observation: Observation,
): Promise<Outcome> {
  const value = await runBounded(original, cutoff, signal, { routine: observation, manual: false });
  return "state" in value && (value.state === "eligible" || value.state === "ineligible" || value.state === "uncertain")
    ? value : { state: "uncertain", reason: "original" };
}

/** The same bounded decoder for a treadmill, strength or Pilates original. */
export async function decodeAddedOriginal(
  original: Uint8Array,
  cutoff: number,
  signal: AbortSignal,
  observation: AddedObservation,
): Promise<AddedOutcome> {
  const value = await runBounded(original, cutoff, signal, { routine: observation, manual: false });
  return "state" in value && ((value.state === "verified" && !("route" in value)) || value.state === "unverified")
    ? value : { state: "unverified", reason: "original" };
}

export type RunDecode = RunOutcome | { state: "unavailable" };
type Road = Extract<Outcome, { state: "eligible" }>;
type Bounded = FitDecodeResult | Outcome | AddedOutcome | RunOutcome;

export function decodeRunOriginal(original: Uint8Array, cutoff: number, signal: AbortSignal,
  observation: RunObservation): Promise<RunDecode>;
export function decodeRunOriginal(original: Uint8Array, cutoff: number, signal: AbortSignal,
  observation: RunObservation, preferV1: boolean): Promise<RunDecode | Road>;
export async function decodeRunOriginal(original: Uint8Array, cutoff: number, signal: AbortSignal,
  observation: RunObservation, preferV1 = false): Promise<RunDecode | Road> {
  const value = await runBounded(original, cutoff, signal, { manual: false, run: observation, preferV1 });
  if ("state" in value) {
    if (value.state === "eligible" && preferV1) return value;
    if (value.state === "refused" || (value.state === "verified" && "route" in value)) return value;
  } else if (value.status === "rejected") {
    if (["busy", "cancelled", "timeout", "worker", "decoder-unavailable"].includes(value.code))
      return { state: "unavailable" };
    if (value.code === "limit") return { state: "refused", reason: "limit" };
  }
  return { state: "refused", reason: "file" };
}

async function runBounded(
  original: Uint8Array,
  cutoff: number,
  signal: AbortSignal,
  source: object,
): Promise<Bounded> {
  const remaining = cutoff - Date.now();
  if (remaining < 1) return rejected("timeout");
  if (original.byteLength > fitLimits.archiveBytes) return rejected("limit");
  if (active) return rejected("busy");
  active = true;
  const deadline = performance.now() + Math.min(remaining, fitLimits.timeoutMs);
  const expired = () => Date.now() >= cutoff || performance.now() >= deadline;
  try {
    const bytes = new Uint8Array(original);
    if (signal.aborted) return rejected("cancelled");
    if (expired()) return rejected("timeout");
    const worker = new Worker(workerUrl, {
      workerData: { bytes: bytes.buffer, source },
      transferList: [bytes.buffer],
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
      resourceLimits: {
        maxOldGenerationSizeMb: fitLimits.oldGenerationMb,
        maxYoungGenerationSizeMb: fitLimits.youngGenerationMb,
        stackSizeMb: fitLimits.stackMb,
      },
    });
    const result = await new Promise<Bounded>((resolve) => {
      let message: Bounded | undefined;
      let stopped: Failure | undefined;
      function stop(code: Failure["code"]) {
        if (stopped) return;
        stopped = rejected(code);
        void worker.terminate().catch(() => undefined);
      }
      const abort = () => stop("cancelled");
      const timer = setTimeout(() => stop("timeout"), Math.max(0, deadline - performance.now()));
      worker.stdout.resume();
      worker.stderr.resume();
      worker.on("message", (value: Bounded) => {
        if (message) stop("worker");
        else message = value;
      });
      worker.once("messageerror", () => stop("worker"));
      worker.once("error", () => stop("worker"));
      worker.once("exit", (code) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        resolve(
          stopped ??
            (signal.aborted
              ? rejected("cancelled")
              : expired()
                ? rejected("timeout")
                : code === 0 && message
                  ? message
                  : rejected("worker")),
        );
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    if (signal.aborted) return rejected("cancelled");
    if (expired()) return rejected("timeout");
    return result;
  } catch {
    return rejected("worker");
  } finally {
    active = false;
  }
}
