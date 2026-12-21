import { ownerV2, verifyDecision } from "./routineOutdoor.server";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { GuardedEffect, Prepared } from "../../../tools/garmin-private-worker/directProductionRuntime.mts";
import type { Invocation } from "../../../tools/garmin-private-worker/routineCommand.mts";
import { digest, requireR1, type Context, type Ledger } from "./routineContracts.server";
import { completeManifest, prepareStaging, verifiedGarminEvidence } from "./stagingCodec";
import {
  contentType,
  scope,
  witnessObjects,
  proofOf,
  type Reader,
  type Writer,
} from "./routineObjectWitness.server";
import { routineEasternDay } from "./routineManualAdmission.server";
import { resolveGarminClaim, allocateGarminClaim } from "./canonicalClaims";
import { activityId } from "./providerResponses";
import { routineTicketFingerprint } from "./routineTerminalSettlement.server";
import { pendingFingerprint } from "./routineOperationalHold.server";
import { firestoreRevisionInstant, millisecondInstant } from "./routineFirestoreTime.server";
import { directPrivateStageTarget } from "./directPrivateExecution.server";
import type { GarminClaimKeys } from "./canonicalState";

export function timely(revision: string | undefined, start: number, end: number, now: number) {
  const ns = firestoreRevisionInstant(revision);
  requireR1(
    ns !== undefined &&
      ns >= millisecondInstant(start) &&
      ns < millisecondInstant(end) &&
      ns <= millisecondInstant(now),
  );
  return ns;
}
export type Catalog = {
  keys: GarminClaimKeys;
  current: string;
  historical: (id: string) => HealthWorkout | undefined;
  suppressed: (id: string) => string | undefined;
  currentFence: (revision: string, snapshot: string) => boolean;
};

function allocate(c: Context, s: Ledger, key: string, catalog: Catalog, now: number) {
  const a = s.commands[key],
    t = a.ticket,
    id = activityId(t.activityId),
    owner = scope(c.policy);
  const tx = {
    claimKeyVersions: () => [...catalog.keys.keys()],
    resolveAlias: (k: string) => s.aliases[k],
    getClaim: (k: string) => s.mappings[k],
    workoutClaim: (k: string) => s.reverse[k],
    getHistoricalWorkout: catalog.historical,
    suppressedBy: catalog.suppressed,
  };
  const found = resolveGarminClaim(
    tx,
    {
      scope: owner,
      binding: { ...owner, claimKeyVersion: catalog.current, credentialVersion: c.policy.bindingRevision },
    },
    id,
    catalog.keys,
  );
  requireR1(found && !found.existing && !s.heads[a.workoutId]);
  const claim = allocateGarminClaim(tx, owner, id, found.currentAlias, now, a.workoutId);
  requireR1(claim && claim.kind === "direct");
  for (const alias of found.aliases) s.aliases[alias] = claim.canonicalKey;
  s.mappings[claim.canonicalKey] = claim;
  s.reverse[claim.workoutId] = claim.canonicalKey;
  s.heads[claim.workoutId] = key;
  return claim.canonicalKey;
}
export function createRoutinePublication(c: Context, writer: Writer, reader: Reader, catalog: Catalog) {
  return async (input: Invocation, result: Prepared, signal: AbortSignal, effect: GuardedEffect) => {
    const { fit, binding, compact, pin, exact } = result;
    const p = c.policy,
      cmd = input.command.payload,
      t = cmd.admission.ticket;
    function eligible(a: import("./routineContracts.server").Attempt) {
      if (!ownerV2(c)) return;
      requireR1(c.eligibilityKeys && a.decision && !a.rejected);
      const d=verifyDecision(c,a,c.eligibilityKeys,a.decision);
      requireR1(d.state==="eligible" && d.end===pin.end && d.start===pin.start &&
        d.normalized===fit.evidence.normalizedSha256 && d.archive===fit.evidence.archiveSha256 &&
        a.meterSeal===digest([cmd,binding,d.archive,a.steps,a.bytes,d.normalized,digest(a.decision)]));
    }
    const { header, parts } = prepareStaging(
      scope(p),
      { activityKey: t.claimKey, sourceDate: routineEasternDay(pin.start), sourceTimeZone: "America/New_York" },
      verifiedGarminEvidence(fit.evidence),
      fit,
    );
    const guard = async () => {
      await effect((a) => {
        eligible(a);
        requireR1(
          a.meterSeal &&
            digest(a.exact) === digest(exact) &&
            catalog.currentFence(exact.payload.fenceRevision, exact.payload.snapshot),
        );
      });
    };
    async function create(path: string, bytes: Buffer) {
      const key = p.prefix + path;
      await guard();
      signal.throwIfAborted();
      requireR1(c.now() < t.cutoff);
      const metadata = await writer.create(
        { key, bucket: p.bucket, ifGenerationMatch: "0", contentType: contentType(key) },
        bytes,
        signal,
        async () => {
          await guard();
          signal.throwIfAborted();
          requireR1(c.now() < t.cutoff);
        },
      );
      const proof = proofOf(metadata, p, key, bytes, t.acceptedAt, t.cutoff, c.now());
      await effect((a) => {
        requireR1(!a.proofs.some((x) => x.key === key));
        a.proofs.push(proof);
      });
      return proof;
    }
    const object = await create("private-import/" + binding, compact);
    const directory = [];
    for (const part of parts) {
      const proof = await create("parts/" + part.descriptor.objectKey, part.bytes);
      directory.push({ ...part.descriptor, objectGeneration: proof.generation });
    }
    const manifest = completeManifest(header, directory);
    await create("manifest/" + binding, Buffer.from(JSON.stringify(manifest)));
    const prepared = await effect((a) => structuredClone(a));
    const read = await witnessObjects(reader, p, prepared, binding, signal, c.now, guard);
    requireR1(digest(read.manifest) === digest(manifest));
    await effect((a) => {
      requireR1(!a.prepared && digest(a.proofs) === digest(prepared.proofs));
      a.prepared = true;
    });
    // The broker returns the actual server updateTime only on the next snapshot.
    const { commandKey } = t;
    const accepted = (await c.store.read()).commands[commandKey].accepted;
    timely(accepted, t.acceptedAt, t.cutoff, c.now());
    await effect((a, now, s) => {
      requireR1(
        a.prepared &&
          accepted &&
          a.accepted === accepted &&
          a.meterSeal &&
          !a.published &&
          catalog.currentFence(exact.payload.fenceRevision, exact.payload.snapshot) &&
          digest(a.proofs) === digest(prepared.proofs),
      );
      eligible(a);
      const canonicalKey = allocate(c, s, commandKey, catalog, now);
      const pendingDigest = pendingFingerprint(a.pending);
      const terminal = {
        state: "accepted" as const,
        executionTarget: p.target,
        epoch: p.epoch,
        commandKey,
        claimKey: t.claimKey,
        fence: t.fence,
        acceptedAt: now,
        pendingDigest,
        objectWitnessDigest: digest([
          "training-web/routine-object/v1",
          object.bucket,
          object.key,
          object.generation,
          object.sha256,
          object.finalizedNs,
        ]),
      };
      a.publication = {
        v: "r1-publication-1",
        ...(a.decision ? {outdoor:a.decision} : {}),
        commandHash: digest(input.command),
        ticketHash: routineTicketFingerprint(t),
        claimKey: t.claimKey,
        directClaim: directPrivateStageTarget(pin).claim,
        binding,
        canonicalKey,
        workoutId: a.workoutId,
        fence: t.fence,
        pendingDigest,
        policyHash: digest(p),
        epoch: p.epoch,
        startMs: pin.start,
        endMs: pin.end,
        evidenceHash: digest(exact),
        meterSeal: a.meterSeal,
        compact: object,
        manifestHash: digest(manifest),
        detailGeneration: manifest.generation,
        acceptanceRevision: accepted,
        headRevision: 1,
        authorizedMs: now,
        target: p.target,
        terminal,
      };
      a.published = true;
    });
  };
}
