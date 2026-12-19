import type { KeyObject } from "node:crypto";
import { composeRoutine } from "../../src/lib/garmin/routineComposition.server.ts";
import {
  digest,
  requireR1,
  type Context,
} from "../../src/lib/garmin/routineContracts.server.ts";
import {
  keySetHash,
  verifyDeployment,
} from "../../src/lib/garmin/routineDeployment.server.ts";
import { mileageScope } from "../../src/lib/garmin/routineMileage.server.ts";
import { isolationBasis } from "../../src/lib/garmin/routineRecovery.server.ts";
import { routineStore } from "../../src/lib/garmin/routineStore.server.ts";
import { verifySeal } from "../../src/lib/garmin/routineIssuer.server.ts";
import { visible } from "../../src/lib/garmin/routineVisibility.server.ts";
import { withdrawExactHead } from "../../src/lib/garmin/routineWithdrawal.server.ts";
import { workoutWriteBarrier } from "../../src/services/workoutWriteBarrier.server.ts";
import { routineFirestore } from "../garmin-private-worker/routineFirestore.mts";
import type { routineClient } from "../garmin-private-worker/routineStartup.mts";
import {
  routineObjects,
  singleAttempt,
} from "../garmin-private-worker/routineTransport.mts";
import type { issueCommand } from "../garmin-private-worker/routineCommand.mts";
import { completedRun } from "./binding.mts";

type Target = ReturnType<typeof completedRun>;
type Compose = Parameters<typeof composeRoutine>[0];
type Token = Parameters<typeof singleAttempt>[1];
type Snapshot = ReturnType<Target["legacySnapshot"]>;

const project = "malignant-metro";
const bucket = "malignant-metro-training-garmin-private";
const database = "training-garmin-private";

function namedStore(policy: Context["policy"], access: Token) {
  requireR1(policy.bucket === bucket && policy.database === database);
  return routineStore(
    policy,
    routineFirestore(
      policy.ownerUid,
      project,
      database,
      singleAttempt("firestore.googleapis.com", access),
    ),
  );
}
// This port calls an independent evidence issuer. Neither workload receives
// the coverage signing key or credentials for the default workout partition.
type Coverage = Parameters<typeof issueCommand>[4];

type Web = Omit<Compose, "context" | "dispatch" | "reader"> & {
  target: Target;
  context: Omit<Context, "store">;
  intent: string;
  firestoreAccess: Token;
  objectReadAccess: Token;
  coverage: Coverage;
  dispatcherKey: KeyObject;
  snapshot: Snapshot;
  grants: Parameters<typeof issueCommand>[5];
  identityToken: Parameters<typeof routineClient>[1];
  sendOnce: Parameters<typeof routineClient>[2];
  manual: Parameters<Target["supervisedManual"]> extends [
    unknown,
    unknown,
    ...infer T,
  ]
    ? T
    : never;
};

// Release assembly with explicitly supplied capabilities. No ambient lookup,
// route registration or automatic start.
export function assembleWeb(input: Web) {
  const { target, authority, intent, snapshot } = input;
  target.pinned(input.context.policy);
  const context = {
    ...input.context,
    store: namedStore(input.context.policy, input.firestoreAccess),
  };
  const read = singleAttempt("storage.googleapis.com", input.objectReadAccess);
  // This role has no object create capability.
  const { reader } = routineObjects(context.policy, read, async () => {
    throw Error("Object create unavailable");
  });
  const running = {
    ...context,
    enabled: () => {
      const f = input.flags();
      return (
        context.enabled() &&
        input.current() &&
        f.GARMIN_R1_WEB &&
        f.GARMIN_R1_READ &&
        f.GARMIN_R1_DISPATCH &&
        f.GARMIN_R1_PUBLISH &&
        f.GARMIN_R1_WORKER &&
        f.GARMIN_GUARDED_WORKOUT_WRITES
      );
    },
  };
  const dispatch = target.supervisedDispatch(
    { context: running, ...authority },
    intent,
    input.dispatcherKey,
    input.coverage,
    input.grants,
    input.identityToken,
    input.sendOnce,
    snapshot,
  );
  const core = composeRoutine({ ...input, context, dispatch, reader });
  const registry = target.supervise(core, snapshot, intent);
  return {
    registry,
    mediate: target.supervisedManual(
      context.policy.ownerUid,
      workoutWriteBarrier(registry.context),
      ...input.manual,
    ),
    mileage: mileageScope(registry),
    inspectRecovery: recoveryInspector(context, authority),
  };
}

// Read the durable journal even after the admission deadline. Mutations use the
// independent stopped-work proof or exact withdrawal already in the runtime.
export function recoveryInspector(c: Context, authority: Compose["authority"]) {
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    const release = verifySeal(
      authority.deployment,
      "deployment",
      authority.keys.root,
    );
    requireR1(
      release.mode === "production" &&
        release.project === project &&
        release.service === "r1-supervised" &&
        c.trust &&
        Object.isFrozen(c.trust) &&
        digest(release) === c.trust.releaseHash &&
        digest(release) === c.policy.deploymentHash &&
        release.keySetHash === c.trust.keysHash &&
        release.keySetHash === keySetHash(authority.keys) &&
        c.store.database === database,
    );
    const s = await c.store.read();
    signal.throwIfAborted();
    requireR1(s.policyHash === digest(c.policy) && !s.barrier);
    const key = s.active ?? s.unreserved;
    if (key)
      return { state: "held" as const, basis: isolationBasis(s, key), key };
    const command = s.latest && s.searches[s.latest]?.key;
    if (!command) return { state: "no-command" as const };
    const attempt = s.commands[command];
    requireR1(attempt);
    if (attempt.withdrawn || attempt.quarantine)
      return { state: "retired" as const, command };
    const p = visible(s, command, c, authority.keys.witness).publication!;
    return {
      state: "settled" as const,
      exact: {
        workoutId: p.workoutId,
        claim: p.canonicalKey,
        revision: p.headRevision,
        generation: p.detailGeneration,
      },
    };
  };
}

// Runs only from a separately authorized offline operator. The receipt
// identifies one head in a stopped, paused ledger at the approved version.
export async function withdrawStopped(
  context: Context,
  authority: Compose["authority"],
  stopped: import("../../src/lib/garmin/routineContracts.server.ts").Signed<{
    policyHash: string;
    version: number;
    stoppedAt: number;
    expires: number;
    exact: Parameters<typeof withdrawExactHead>[1];
  }>,
  permit: import("../../src/lib/garmin/routineContracts.server.ts").Signed<{
    evidence: string;
    expires: number;
  }>,
  signal: AbortSignal,
) {
  const evidence = verifySeal(
    stopped,
    "supervised-stopped-withdrawal",
    authority.keys.recovery,
  );
  const approval = verifySeal(
    permit,
    "supervised-approve-withdrawal",
    authority.keys.root,
  );
  const initial = await recoveryInspector(context, authority)(signal);
  requireR1(
    initial.state === "settled" &&
      digest(initial.exact) === digest(evidence.exact),
  );
  const begin = context.now();
  const guard = () => {
    signal.throwIfAborted();
    const now = context.now();
    requireR1(
      now >= begin &&
        now < Math.min(begin + 5000, evidence.expires, approval.expires) &&
        Number.isSafeInteger(evidence.stoppedAt) &&
        Number.isSafeInteger(evidence.version) &&
        Number.isSafeInteger(evidence.expires) &&
        Number.isSafeInteger(approval.expires) &&
        evidence.stoppedAt >= context.policy.endsAt &&
        evidence.stoppedAt <= now &&
        evidence.expires - evidence.stoppedAt <= 30000 &&
        approval.expires <= evidence.expires &&
        approval.evidence === digest(stopped) &&
        evidence.policyHash === digest(context.policy),
    );
    return now;
  };
  return context.store.once(
    guard,
    (ledger) => {
      const now = guard();
      requireR1(
        ledger.paused &&
          !ledger.active &&
          !ledger.unreserved &&
          !ledger.barrier &&
          ledger.version === evidence.version &&
          ledger.policyHash === evidence.policyHash &&
          now >= ledger.lastMs,
      );
      ledger.lastMs = now;
      return withdrawExactHead(ledger, evidence.exact, now);
    },
    { workout: evidence.exact.workoutId },
  );
}
