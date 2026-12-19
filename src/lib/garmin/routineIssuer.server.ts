import { sign, verify, type KeyObject, randomUUID } from "node:crypto";
import type { RoutineRouteCommand } from "@/app/api/garmin/workouts/manual/routeComposition";
import { exact, requireR1, opaqueRef, type Policy, type Signed } from "./routineContracts.server";
import { routineAdmissionCutoff } from "./routineManualAdmission.server";

export function sealTuple(data: unknown[], key: KeyObject) {
  requireR1(key.type === "private" && key.asymmetricKeyType === "ed25519");
  const body = Buffer.from(JSON.stringify(data));
  return body.toString("base64url") + "." + sign(null, body, key).toString("base64url");
}
export function seal<T>(kid: string, payload: T, key: KeyObject): Signed<T> {
  return { kid, payload, signature: sealTuple(["training-web/r1", kid, payload], key).split(".")[1] };
}
export function verifySeal<T>(proof: Signed<T>, kid: string, key: KeyObject) {
  exact(proof, "kid payload signature");
  const sig = Buffer.from(proof.signature, "base64url");
  requireR1(
    proof.kid === kid &&
      key.type === "public" &&
      key.asymmetricKeyType === "ed25519" &&
      sig.length === 64 &&
      sig.toString("base64url") === proof.signature &&
      verify(null, Buffer.from(JSON.stringify(["training-web/r1", kid, proof.payload])), key, sig),
  );
  return proof.payload;
}
export function issueSelection(p: Policy, key: KeyObject, id: string, start: number, at: number, expires: number) {
  const ref = opaqueRef();
  const deadline = routineAdmissionCutoff(at, Math.min(at + 30000, p.endsAt, p.grantExpiry, expires));
  requireR1(deadline > at);
  const selected: RoutineRouteCommand = {
    ownerUid: p.ownerUid,
    accountLineage: p.accountLineage,
    epoch: p.epoch,
    activityId: id,
    workoutStartMs: start,
    requestId: randomUUID(),
    dispatchId: randomUUID(),
    executionTarget: p.target,
    deadline,
  };
  const envelope = sealTuple(
    [
      "training-web/routine-manual-selection/v1",
      ref,
      p.ownerUid,
      p.accountLineage,
      p.epoch,
      id,
      start,
      selected.requestId,
      selected.dispatchId,
      p.target,
      p.opensAt,
      deadline,
      at,
    ],
    key,
  );
  return { ref, selected, envelope };
}
