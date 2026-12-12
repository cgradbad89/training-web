import { Worker } from "node:worker_threads";
import { GarminFailure, sameScope, type GarminScope } from "../../src/lib/garmin/execution";
import type { FitDecodeResult } from "../../src/lib/garmin/fitIntake";
import { fitLimits } from "../../src/lib/garmin/fitLimits.mjs";
import { sha256 } from "../../src/lib/garmin/stagingCodec";
import { makeZip, recordingFit } from "../../src/lib/garmin/__tests__/fitFixtures";
import { fitStart, sourceTimeZone } from "../../src/lib/garmin/__tests__/publicationFixtures";
import type { composeGarminHostedWorker } from "./composition.mts";
import { claimKeyVersion, createSyntheticTransport, credentialVersion, fixtureCredential, target } from "./syntheticTransport.mts";

export const compatibilityShapes = ["dense", "sparse", "paused"] as const;
export const compatibilityNamespace = "garmin-hosted-compat-v1";
export type CompatibilityShape = typeof compatibilityShapes[number];
type Config = Parameters<typeof composeGarminHostedWorker>[0];
type Decoder = Config["decode"];

export function compatibilityFixture(shape: CompatibilityShape) {
  if (!compatibilityShapes.includes(shape)) throw new GarminFailure("policy");
  const elapsed = fitLimits.elapsedSeconds;
  const pause = shape === "paused" ? [7_200, 7_800] as const : undefined;
  const samples: number[] = [];
  for (let second = 0; second < elapsed; second += shape === "sparse" ? 3 + samples.length % 6 : 1) {
    if (!pause || second < pause[0] || second >= pause[1]) samples.push(second);
  }
  const { fit, timer, distanceM } = recordingFit({ start: fitStart, elapsed, samples, pause });
  return { fit, archive: makeZip(fit, { method: 8 }), elapsed, samples, pause, timer, distanceM };
}

function decodeFixtureArchive(bytes: Uint8Array, signal: AbortSignal): Promise<FitDecodeResult> {
  const copy = new Uint8Array(bytes);
  const deadline = performance.now() + fitLimits.timeoutMs;
  return new Promise(resolve => {
    const worker = new Worker(new URL("../../src/lib/garmin/fitIntakeWorker.mjs", import.meta.url), {
      workerData: { bytes: copy.buffer, source: { environment: "outdoor", manual: false, structured: false } },
      transferList: [copy.buffer], env: {}, execArgv: [], stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: fitLimits.oldGenerationMb,
        maxYoungGenerationSizeMb: fitLimits.youngGenerationMb, stackSizeMb: fitLimits.stackMb },
    });
    let result: FitDecodeResult | undefined;
    let stopped: "cancelled" | "timeout" | "worker" | undefined;
    const stop = (code: NonNullable<typeof stopped>) => {
      if (stopped) return;
      stopped = code;
      void worker.terminate().catch(() => undefined);
    };
    const abort = () => stop("cancelled");
    const timer = setTimeout(() => stop("timeout"), Math.max(0, deadline - performance.now()));
    worker.stdout.resume();
    worker.stderr.resume();
    worker.once("message", (message: FitDecodeResult) => { result = message; });
    worker.once("messageerror", () => stop("worker"));
    worker.once("error", () => stop("worker"));
    worker.once("exit", code => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (!stopped && performance.now() >= deadline) stopped = "timeout";
      resolve(stopped || code !== 0 || !result ? { status: "rejected", code: stopped ?? "worker" } : result);
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function createCompatibilitySource(uid: string, shape: CompatibilityShape) {
  const { archive, timer, distanceM, elapsed } = compatibilityFixture(shape);
  const archiveDigest = sha256(archive);
  const scope: GarminScope = { uid, accountKey: `synthetic-compat-${shape}`, namespace: compatibilityNamespace, category: "workouts" };
  const respond = createSyntheticTransport(() => Buffer.from(archive),
    { distance: distanceM, duration: timer, elapsedDuration: elapsed }, { requireFixtureBearer: true });
  const transport: Config["transport"] = request => {
    const url = new URL(request.url);
    if (url.origin !== "https://personal.connectapi.garmin.com" || url.username || url.password || url.hash) {
      throw new GarminFailure("policy");
    }
    return respond(request);
  };
  let busy = false;
  const decode: Decoder = async ({ original, detail, associated, signal }) => {
    if (original.activityId !== target.activityId || original.contentType !== "application/x-zip-compressed" ||
        detail.activityId !== target.activityId || detail.typeKey !== "running" || detail.timeZone !== sourceTimeZone ||
        detail.isOriginal !== true || detail.manualActivity !== false || associated.length !== 0 ||
        detail.startTimeLocal !== target.startsLocal.replace(" ", "T") + ".000" ||
        detail.startTimeGMT !== target.startsUtc.replace(" ", "T") + ".000" ||
        original.bytes.byteLength !== archive.byteLength || sha256(original.bytes) !== archiveDigest) {
      throw new GarminFailure("response");
    }
    if (signal.aborted) return { verifiedOutdoor: false, result: { status: "rejected", code: "cancelled" } };
    if (busy) return { verifiedOutdoor: false, result: { status: "rejected", code: "busy" } };
    busy = true;
    try {
      const result = await decodeFixtureArchive(original.bytes, signal);
      return { verifiedOutdoor: result.status === "normalized", result };
    } catch {
      return { verifiedOutdoor: false, result: { status: "rejected", code: "worker" } };
    } finally {
      busy = false;
    }
  };
  const credentials: Config["credentials"] = {
    async read(candidate, version) {
      if (!sameScope(candidate, scope) || version !== credentialVersion) throw new GarminFailure("continuity");
      return { version, apiKey: fixtureCredential };
    },
  };
  return { scope, target, expectedBinding: { ...scope, credentialVersion, claimKeyVersion },
    credentials, transport, decode, keys: new Map([[claimKeyVersion, Buffer.alloc(32, 91)]]) };
}
