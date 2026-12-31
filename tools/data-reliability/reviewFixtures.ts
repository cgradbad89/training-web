import { randomBytes, generateKeyPairSync } from "node:crypto";
import { digest as hash } from "@/lib/garmin/routineContracts.server";
import { account, digest, owner } from "./synthetic";
import { pointFixtures } from "./pointFixtures";
import type { Selection } from "./pointAdapter";
import type { Review, Trust } from "./reviewAuthority";

const source = { owner, account, accountDigest: digest(account), namespace: "test",
  bindingRevision: "test-v1", claimVersion: "v2", provider: "garmin" as const };
const cancel = () => new AbortController();
export const signal = () => cancel().signal;
const project = "demo-d18-000000000001";
const stamp = "2026-12-22T15:00:00.123456Z";
export const fixtures = pointFixtures();

export function selection(name = project, slots = [0]) {
  const issued = Date.now();
  const s: Selection = {
    version: 1, project: name, bucket: name + ".invalid", source: { ...source },
    nonce: randomBytes(32).toString("hex"), issued, expires: issued + 60000,
    caps: { documents: 132, objects: 22, bytes: 33554432, micros: 50000 },
    rates: { document: 2, object: 5, startedKiB: 1 },
    targets: slots.map(i => {
      const { pin, context } = fixtures.selected[i];
      const { id, claim, workoutId, sourceRevision, startMs, publicationRevision, object } = pin;
      return { id, claim, workoutId, sourceRevision, type: "running", startMs, publicationRevision, object: { ...object },
        parentStamp: stamp, receiptStamp: stamp, claimStamp: stamp, membershipRevision: stamp,
        settlement: context.settlement, fingerprint: pin.receiptFingerprint };
    }),
  };
  return s;
}

export function envelope(s = selection(), body = "head"): Review {
  const settings = fixtures.selected[0].context.settings;
  return {
    approval: hash(["trial", s.nonce]), audience: hash("diagnostic"), revision: "a".repeat(40), selection: s,
    controls: { head: stamp, settings: stamp, checksum: hash(body),
      anchors: hash([owner, settings.maxHeartRate, settings.restingHeartRate]),
      members: s.targets.map(t => ({ workoutId: t.workoutId, unique: true, withdrawn: false, override: null })) },
  };
}

export function authority(g: Review, revoked = signal()): Trust {
  return { mode: "isolated-emulator", project: g.selection.project, source, revoked, approval: g.approval,
    revision: g.revision, approvedDigest: hash(g), audience: g.audience };
}
export const keys = generateKeyPairSync("ed25519");
