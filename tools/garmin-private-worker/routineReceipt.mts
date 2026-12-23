import type { KeyObject } from "node:crypto";
import { digest, requireR1, type Context } from "../../src/lib/garmin/routineContracts.server";
import { witnessObjects, type Reader } from "../../src/lib/garmin/routineObjectWitness.server";
import { timely } from "../../src/lib/garmin/routinePublication.server";
import {
  createRoutineTerminalVerifier,
  routineTicketFingerprint,
} from "../../src/lib/garmin/routineTerminalSettlement.server";
import { seal, sealTuple } from "../../src/lib/garmin/routineIssuer.server";

import { publicationDecision } from "../../src/lib/garmin/routineOutdoor.server";
import { receiptPayload } from "../../src/lib/garmin/routineReceiptPayload.server";

export function createReceiptIssuer(c: Context, reader: Reader, key: KeyObject, publicKey: KeyObject) {
  return async (keyId: string, signal: AbortSignal, guard: () => Promise<void>) => {
    const a = (await c.store.read()).commands[keyId],
      payload = receiptPayload(a);
    const { publication: p, revision } = payload,
      t = a.ticket,
      object = p.compact;
    publicationDecision(c,a);
    const verified = await witnessObjects(reader, c.policy, a, p.binding, signal, c.now, guard);
    if (p.outdoor) requireR1(verified.manifest.evidence.normalizedSha256===p.outdoor.payload.normalized);
    const now = c.now(),
      w = p.terminal;
    const reservation = timely(a.reservationRevision, t.acceptedAt, t.cutoff, now);
    const accepted = timely(a.accepted, t.acceptedAt, t.cutoff, now);
    const published = timely(revision, w.acceptedAt, t.cutoff, now);
    requireR1(
      accepted <= published &&
        a.accepted === p.acceptanceRevision &&
        now < t.cutoff &&
        a.proofs.every((o) => {
          const at = timely(o.finalizedNs, t.acceptedAt, t.cutoff, now);
          return at > reservation && at <= accepted;
        }) &&
        digest(object) === digest(a.proofs[0]) &&
        digest(verified.manifest) === p.manifestHash &&
        p.detailGeneration === verified.manifest.generation &&
        p.ticketHash === routineTicketFingerprint(t) &&
        p.commandHash === digest(a.dispatched) &&
        p.meterSeal === a.meterSeal &&
        p.evidenceHash === digest(a.exact),
    );
    const envelope = sealTuple(
      [
        "training-web/routine-terminal-object/v1",
        p.ticketHash,
        revision,
        p.target,
        p.pendingDigest,
        w.acceptedAt,
        object.bucket,
        object.key,
        object.generation,
        object.sha256,
        object.finalizedNs,
        now,
        t.cutoff,
      ],
      key,
    );
    const verify = createRoutineTerminalVerifier(
      (_, bucket, name, generation) =>
        bucket === c.policy.bucket &&
        name === c.policy.prefix + "private-import/" + p.binding &&
        generation === object.generation,
    );
    requireR1(
      verify({
        ticket: t,
        publication: { revision, value: w },
        envelope,
        key: publicKey,
        now,
        reservationCommittedAt: reservation,
      }),
    );
    return seal("witness", payload, key);
  };
}
