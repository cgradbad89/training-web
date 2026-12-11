import { URL } from "node:url";
import { Worker } from "node:worker_threads";
import type { GarminOriginal } from "./client";
import { fitLimits } from "./fitLimits.mjs";
import type { FitNormalizationResult, FitSourceEvidence } from "./fitNormalization";

export type FitIntakeEvidence = {
  protocolVersion: number;
  /** Raw version declared in the FIT file header, independent of the SDK. */
  fitProfileVersion: number;
  counts: Record<"definitions" | "messages" | "fieldValues" | "sessions" | "laps" | "records" | "events", number>;
  archiveBytes: number;
  compressedBytes: number;
  uncompressedBytes: number;
  archiveSha256: string;
  fitSha256: string;
};

type FitIntakeFailure = {
  status: "rejected";
  code: "input" | "busy" | "cancelled" | "timeout" | "limit" | "worker" |
    "invalid-archive" | "unsupported-archive" | "invalid-fit" | "unsupported-fit" | "decoder-unavailable";
};
export type FitIntakeResult = { status: "checked"; evidence: FitIntakeEvidence } | FitIntakeFailure;

type Normalized = Extract<FitNormalizationResult, { status: "normalized" }>;
export type FitDecodeResult = FitIntakeFailure | Extract<FitNormalizationResult, { status: "held" }> |
  (Omit<Normalized, "evidence"> & {
    evidence: Normalized["evidence"] & FitIntakeEvidence & {
      parserVersion: string;
      decoderProfileVersion: string;
      decoderCommit: string;
    };
  });

type FitWorkerResult = FitIntakeResult | FitDecodeResult;
type FitWorkerOptions = { signal?: AbortSignal; timeoutMs?: number };

const rejected = (code: FitIntakeFailure["code"]): FitIntakeFailure => ({ status: "rejected", code });
let active = false;

/** Disabled Node-only boundary. Returns preflight evidence and never the member bytes. */
export async function inspectGarminOriginal(
  original: GarminOriginal,
  options: FitWorkerOptions = {},
): Promise<FitIntakeResult> {
  const result = await runFitWorker(original, options);
  return result.status === "checked" || result.status === "rejected" ? result : rejected("worker");
}

/** Owner-approved SDK use is confined to opted-in local synthetic verification. */
export async function decodeGarminOriginal(
  original: GarminOriginal,
  source: FitSourceEvidence,
  options: FitWorkerOptions = {},
): Promise<FitDecodeResult> {
  if (process.env.P08B_LOCAL_FIT_SDK !== "1" || process.env.CI || process.env.GITHUB_ACTIONS ||
      process.env.VERCEL || process.env.NODE_ENV === "production") return rejected("decoder-unavailable");
  return boundedDecode(original, source, options);
}

/** Entry point for the private, digest-pinned Cloud Run artifact. */
export async function decodeGarminPilotOriginal(original: GarminOriginal, source: FitSourceEvidence,
  options: FitWorkerOptions = {}): Promise<FitDecodeResult> {
  if (process.platform !== "linux" || process.arch !== "x64" || process.versions.node.split(".")[0] !== "24" ||
      process.env.K_SERVICE !== "gar-live-worker" || process.env.GARMIN_PILOT_ENABLED !== "true" ||
      process.env.GARMIN_PILOT_FIREBASE_PROJECT_ID !== "training-web-gar-pilot-7q2k6m" ||
      process.env.GARMIN_PILOT_FIXTURES_ENABLED === "1" || process.env.CI || process.env.VERCEL ||
      process.env.NODE_ENV !== "production") return rejected("decoder-unavailable");
  return boundedDecode(original, source, options);
}

async function boundedDecode(original: GarminOriginal, source: FitSourceEvidence,
  options: FitWorkerOptions): Promise<FitDecodeResult> {
  const { environment, manual, structured } = source;
  const result = await runFitWorker(original, options, { environment, manual, structured });
  return result.status === "checked" ? rejected("worker") : result;
}

async function runFitWorker(
  original: GarminOriginal,
  options: FitWorkerOptions,
  source?: FitSourceEvidence,
): Promise<FitWorkerResult> {
  const { signal, timeoutMs = fitLimits.timeoutMs } = options;
  if (signal?.aborted) return rejected("cancelled");
  if (original.contentType !== "application/x-zip-compressed" || !(original.bytes instanceof Uint8Array) ||
      !original.bytes.byteLength || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 ||
      timeoutMs > fitLimits.timeoutMs) return rejected("input");
  if (original.bytes.byteLength > fitLimits.archiveBytes) return rejected("limit");
  if (active) return rejected("busy");

  active = true;
  const deadline = performance.now() + timeoutMs;
  try {
    // Transfer an exact-sized private copy. A view over a larger caller buffer
    // must not copy the rest of its backing store into the worker.
    const bytes = new Uint8Array(original.bytes);
    const worker = new Worker(new URL("./fitIntakeWorker.mjs", import.meta.url), {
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

    return await new Promise<FitWorkerResult>(resolve => {
      let result: FitWorkerResult | undefined;
      let stopped: FitIntakeFailure | undefined;
      const stop = (code: FitIntakeFailure["code"]) => {
        if (stopped) return;
        stopped = rejected(code);
        // Exit is the cleanup acknowledgement, including on abort or error.
        void worker.terminate().catch(() => undefined);
      };
      const cancel = () => stop("cancelled");
      const timer = setTimeout(() => stop("timeout"), Math.max(0, deadline - performance.now()));
      worker.stdout.resume();
      worker.stderr.resume();
      worker.once("message", (message: FitWorkerResult) => { result = message; });
      worker.once("messageerror", () => stop("worker"));
      // Node terminates the worker itself after an uncaught error.
      worker.once("error", () => { result = rejected("worker"); });
      worker.once("exit", code => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        resolve(stopped ?? (performance.now() >= deadline ? rejected("timeout") :
          code === 0 && result ? result : rejected("worker")));
      });
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
    });
  } catch {
    return rejected("worker");
  } finally {
    active = false;
  }
}
