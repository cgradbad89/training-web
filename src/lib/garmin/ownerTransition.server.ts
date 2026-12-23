import type { Firestore } from "@google-cloud/firestore";
import { productionOwnerInventory } from "@/services/ownerWorkoutInventory.server";
import { digest, exact, requireR1, type Policy, type Signed, type Release } from "./routineContracts.server";
import { verifySeal } from "./routineIssuer.server";
import { rearm, type Permit } from "./routineRearm.server";
import { keySetHash, policyRoot } from "./routineDeployment.server";
import {
  ownerConfigHash,
  ownerProject,
  requireOwnerAuthority,
  type OwnerAuthority,
} from "./routineOwnerAuthority.server";
import { routineStore } from "./routineStore.server";
import { routineFirestore } from "../../../tools/garmin-private-worker/routineFirestore.mts";
import type { Transport } from "../../../tools/garmin-private-worker/routineTransport.mts";

type Handoff = {
  previous: string;
  next: string;
  approval: string;
  head: string;
  expires: number;
};
// Explicit administrative operation only. Read the private transition receipt
// before advancing the shared session. A lost ACK requires a separate finish call.
export async function transitionOwner(
  stage: "begin" | "finish",
  db: Firestore,
  transport: Transport,
  next: OwnerAuthority,
  previous: Policy,
  prior: Signed<Release>,
  permit: Signed<Permit>,
  handoff: Signed<Handoff>,
  signal: AbortSignal,
  previousWebSha = next.pins.webSha,
) {
  const {
    pins,
    context: c,
    authority: { keys, deployment, identify },
  } = next;
  requireOwnerAuthority(next);
  const old = verifySeal(prior, "deployment", keys.root);
  const approval = verifySeal(permit, "rearm", keys.recovery);
  const proof = verifySeal(handoff, "r1-owner-handoff/v1", keys.root);
  exact(proof, "previous next approval head expires");
  requireR1(
    (stage === "begin" || stage === "finish") &&
      pins.generation > 1 &&
      previous.ownerUid === pins.ownerUid &&
      // The two root-signed releases may pin different Web commits. Only
      // generation and SHA may differ in the configuration preimage.
      /^[a-f0-9]{40}$/.test(previousWebSha) &&
      old.configHash === ownerConfigHash({ ...pins, webSha: previousWebSha, generation: pins.generation - 1 }) &&
      old.policyRoot === policyRoot(previous) &&
      old.keySetHash === keySetHash(keys) &&
      previous.endsAt <= c.policy.opensAt &&
      previous.deploymentHash === digest(old) &&
      proof.previous === approval.previous &&
      approval.previous === digest(previous) &&
      proof.next === approval.next &&
      approval.next === digest(c.policy) &&
      proof.approval === digest(permit) &&
      db.databaseId === "(default)" &&
      "projectId" in db &&
      db.projectId === ownerProject,
  );
  const guard = () => {
    signal.throwIfAborted();
    requireOwnerAuthority(next);
    requireR1(
      Number.isSafeInteger(proof.expires) &&
        c.now() < proof.expires &&
        (stage === "finish" || c.now() < approval.expires),
    );
    return c.now();
  };
  const control = db.doc("users/" + pins.ownerUid + "/ownerWorkoutControl/current");
  const expected = (head: { get(field: string): unknown }) => {
    const body = head.get("body");
    requireR1(typeof body === "string" && digest(body) === proof.head && head.get("checksum") === proof.head);
    const value = JSON.parse(body);
    requireR1(
      value.ownerID === pins.ownerUid &&
        value.policyRevision === pins.generation - 1 &&
        value.epoch === previous.epoch &&
        value.lease <= guard() &&
        value.draining <= guard() &&
        Number.isSafeInteger(value.version + 1) &&
        Number.isSafeInteger(value.history + 1),
    );
    return value;
  };
  guard();
  expected(await control.get());
  const inventory = productionOwnerInventory(db, next);
  await inventory.checkHandoff(previous.epoch, proof.head);
  if (stage === "begin") {
    // The expired policy has no executable context outside this transition.
    const store = routineStore(
      previous,
      routineFirestore(pins.ownerUid, ownerProject, previous.database, transport),
    );
    const state = await store.read();
    requireR1(
      !state.active &&
        !state.current &&
        !state.held &&
        !state.barrier &&
        !state.unreserved &&
        !state.unsettled?.size &&
        state.controlRevisions,
    );
    await rearm(
      { policy: previous, store, now: c.now, enabled: () => !!guard() },
      c,
      keys,
      prior,
      deployment,
      identify,
      permit,
      signal,
    );
  }
  const state = await c.store.read({ controlOnly: true, transitionApproval: proof.approval });
  requireR1(
    !state.active &&
      !state.held &&
      !state.barrier &&
      state.fence === approval.fence + 1 &&
      state.version === approval.version + 1 &&
      state.policyHash === proof.next,
  );
  await db.runTransaction(
    async (tx) => {
      const value = expected(await tx.get(control));
      const body = JSON.stringify({
        ...value,
        policyRevision: pins.generation,
        epoch: c.policy.epoch,
        version: value.version + 1,
        history: value.history + 1,
      });
      guard();
      tx.set(control, { body, checksum: digest(body) });
    },
    { maxAttempts: 1 },
  );
  const result = await inventory.view();
  requireR1(!result.reviews);
  return result.version;
}
