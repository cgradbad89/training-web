/** Detached adapter for a single approved claim, not a route or activation. */
import type { DirectExecutionPin } from "./directCutoverGuard.server";
import { directPrivateStageTarget } from "./directPrivateExecution.server";
import { decodeCompactWorkout } from "../../../tools/garmin-private-worker/compactWorkoutEnvelope.mts";
import { createProductionPersistence } from "../../../tools/garmin-private-worker/productionPersistence.mts";
import { createPrivateObjectWitness } from "../../../tools/garmin-private-worker/privateObjectWitness.mts";

type Config = Parameters<typeof createProductionPersistence>[0];
type ObjectPin = Readonly<{ bucket: string; key: string; generation: string; digest: string; created?: {seconds:number;nanoseconds:number} }>;
const digest = /^[a-f0-9]{64}$/;
const eligible = (stamp: { seconds: number; nanoseconds: number }, cutoff: number, now: number) => {
  if (!Number.isSafeInteger(stamp.seconds) || stamp.seconds < 0 ||
      !Number.isInteger(stamp.nanoseconds) || stamp.nanoseconds < 0 || stamp.nanoseconds >= 1_000_000_000 ||
      !Number.isSafeInteger(now) || now < 0) return false;
  const finalizedNs = BigInt(stamp.seconds) * BigInt(1_000_000_000) + BigInt(stamp.nanoseconds);
  return finalizedNs > BigInt(0) && finalizedNs < BigInt(cutoff) * BigInt(1_000_000) &&
    finalizedNs <= BigInt(now) * BigInt(1_000_000);
};

export function createDirectStageObject(approved: DirectExecutionPin, config: Config) {
  const target = directPrivateStageTarget(approved);
  const cutoff = approved.deadline;
  const startMs = approved.start;
  const workoutId = approved.command.activityId;
  if (!Number.isSafeInteger(cutoff) || cutoff < 1 || cutoff !== config.cutoff) throw Error("Unapproved object cutoff");
  const { gcs } = createProductionPersistence(config);
  const { now = Date.now, shutdown } = config;
  let attempted = false;
  let expired = false;
  function open(pin: DirectExecutionPin, signal: AbortSignal) {
    const t = now();
    if (!Number.isSafeInteger(t) || t < 0 || t >= cutoff) expired = true;
    return !expired && !signal.aborted && !shutdown?.aborted &&
      directPrivateStageTarget(pin).binding === target.binding;
  }
  const witness = (signal: AbortSignal) => createPrivateObjectWitness({ ...gcs, key: target.key,
    cutoff, reconcileUntil: cutoff + 1, maxNormalizedBytes: 512, now: () => {
      const t = now();
      if (!Number.isSafeInteger(t) || t < 0 || t >= cutoff) expired = true;
      return expired ? cutoff + 1 : t;
    }, signal });
  return Object.freeze({
    // The upstream durable meter provides the independently acknowledged seal.
    // This is not authority to reserve, spend, publish or reconcile a claim.
    async stageSealed(pin: DirectExecutionPin, bytes: Uint8Array, seal: string, signal: AbortSignal) {
      try {
        if (attempted || typeof seal !== "string" || !digest.test(seal) || !(bytes instanceof Uint8Array) ||
            bytes.byteLength < 1 || bytes.byteLength > 512 || !open(pin, signal)) return;
        const snapshot = Buffer.from(bytes);
        decodeCompactWorkout({ workoutId, startMs }, snapshot);
        if (!open(pin, signal)) return;
        attempted = true;
        const result = await witness(signal).create(target.key, snapshot);
        if (!open(pin, signal) || !eligible(result.created, cutoff, now())) return;
        return Object.freeze({ bucket: target.bucket, key: target.key, generation: result.generation, digest: result.digest, created: result.created });
      } catch { return; }
    },
    async readStage(object: ObjectPin, signal: AbortSignal, pin: DirectExecutionPin) {
      try {
        if (!open(pin, signal) || object.bucket !== target.bucket || object.key !== target.key ||
            !digest.test(object.digest) || !/^[1-9][0-9]{0,29}$/.test(object.generation)) return;
        if (!object.created || !eligible(object.created,cutoff,now())) return;
        const bytes = await witness(signal).readExact({ ...object, created:object.created },512,signal);
        if (!bytes || !open(pin, signal)) return;
        decodeCompactWorkout({workoutId,startMs},bytes);
        return Object.freeze({...object,bytes});
      } catch { return; }
    },
  });
}
