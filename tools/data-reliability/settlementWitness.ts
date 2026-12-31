import { verify, type KeyObject } from "node:crypto";
import { digest, exact, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { readDailyHealthBatch } from "@/lib/garmin/dailyHealthSync";
import { firestoreRevisionInstant } from "@/lib/garmin/routineFirestoreTime.server";
import { checkParent, checkReceipt, document, points, validate, type Selection, type Source } from "./pointAdapter";
import { bounded } from "./reviewAuthority";
import type { Settlement } from "./scheduledObserver";
import type { Lease } from "./operationPermit";

export const witnessCap = { documents: 49, bytes: (6 * (8 + 64 + 32) + 31 * 16) * 1024 };
export type WitnessPlan = {
  execution: string; issued: number; expires: number;
  selection: Selection | null; days: { date: string; revision: string; checksum: string }[];
};
export type WitnessService = {
  project: string; source: Source; key: KeyObject;
  proof(execution: string, stop: AbortSignal): Promise<{ body: string; signature: string }>;
  // The attestor and the point broker are separate capabilities. The broker
  // must enforce the response cap at ingress before exposing the body.
  get(name: string, maxBytes: number, stop: AbortSignal): Promise<Uint8Array>;
};
export function witnessMessage(project: string, source: Source, body: string) {
  return Buffer.from(JSON.stringify(["d27-settlement/v1", project, source, body]));
}

// Field order is significant in the existing observer digest.
export function workerSource(s: Source) {
  return [{ accountLineage: s.account, bindingRevision: s.bindingRevision, accountDigest: s.accountDigest },
    s.namespace, s.claimVersion];
}

export function settlementWitness(service: WitnessService, execution: string, lease: Lease) {
  const { project, key } = service;
  const source = structuredClone(service.source);
  check(/^demo-d18-[a-f0-9]{12}$/.test(project) && source.provider === "garmin" &&
    /^[a-f0-9]{64}$/.test(source.accountDigest) && [source.account,source.namespace,source.bindingRevision,source.claimVersion]
      .every(v => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v)) &&
    /^[A-Za-z0-9_-]{1,128}$/.test(source.owner) && key.type === "public" && key.asymmetricKeyType === "ed25519");
  const proof = service.proof.bind(service), get = service.get.bind(service);
  let used = false;
  return async (id: string, stop: AbortSignal): Promise<Settlement | null> => {
    if (used || id !== execution) return null;
    used = true;
    try {
      const signal = AbortSignal.any([lease.stop, stop]);
      lease.current();
      signal.throwIfAborted();
      const { body, signature } = await bounded(proof(execution, signal), signal);
      check(typeof body === "string" && Buffer.byteLength(body) <= 65536 &&
        typeof signature === "string" && /^[A-Za-z0-9_-]{86}$/.test(signature));
      const bytes = Buffer.from(signature, "base64url");
      check(bytes.toString("base64url") === signature && verify(null, witnessMessage(project, source, body), key, bytes));
      const plan: WitnessPlan = JSON.parse(body);
      exact(plan, "execution issued expires selection days");
      const { issued, expires, selection, days } = plan;
      check(JSON.stringify(plan) === body && plan.execution === execution &&
        Number.isSafeInteger(issued) && Number.isSafeInteger(expires) && issued > 0 && expires > issued &&
        expires - issued <= 5000 && Array.isArray(days) && days.length <= 31 &&
        new Set(days.map(d => d.date)).size === days.length);
      const current = () => {
        lease.current(); signal.throwIfAborted();
        const now = Date.now();
        check(issued <= now && now < expires);
      };
      const timestamp = (stamp: string) => {
        const ns = firestoreRevisionInstant(stamp);
        check(ns !== undefined && ns > BigInt(0) && ns <= BigInt(issued) * BigInt(1000000));
        return Number(ns / BigInt(1000000));
      };
      if (selection !== null) {
        validate(selection, { mode: "isolated-emulator", project, source, revoked: signal,
          bucket: project + ".invalid", manifestHash: digest(plan) });
        check(selection.targets.length <= 6 && selection.issued === issued && selection.expires === expires);
      }
      for (const day of days) {
        exact(day, "date revision checksum");
        check(typeof day.date === "string" && /^\d{4}-\d\d-\d\d$/.test(day.date) &&
          new Date(day.date).toISOString().slice(0, 10) === day.date &&
          typeof day.checksum === "string" && /^[a-f0-9]{64}$/.test(day.checksum));
        timestamp(day.revision);
      }
      const result: Settlement = { execution, imports: [], days: [] };
      let count = 0, reserved = 0;
      async function read(name: string, limit: number, revision: string) {
        current();
        reserved += limit;
        check(++count <= witnessCap.documents && reserved <= witnessCap.bytes);
        const raw = await bounded(get(name, limit, signal), signal);
        current();
        check(raw instanceof Uint8Array && raw.byteLength > 0 && raw.byteLength <= limit);
        return document(new TextDecoder("utf-8", { fatal: true }).decode(raw), name, revision);
      }
      if (selection) for (const t of selection.targets) {
        const [a,b,c] = points(selection,t);
        const claim = await read(a.name,a.limit,t.claimStamp);
        check(claim.id === t.id && claim.state === "imported" && claim.startMs === t.startMs && claim.type === t.type);
        const parent = await read(b.name,b.limit,t.parentStamp);
        check(parent.publicationStatus === "published" && parent.sourceProvider === "garmin");
        checkParent(t,parent);
        checkReceipt(t,parent,await read(c.name,c.limit,t.receiptStamp));
        result.imports.push({ id: t.id, startMs: t.startMs, claim: t.claim, fingerprint: t.fingerprint,
          object: t.object, settlement: t.settlement, claimedAt: timestamp(t.claimStamp),
          state: "imported", outcome: "published", activeGeneration: t.object.sha256,
          publicationRevision: t.publicationRevision, withdrawn: false });
      }
      for (const day of days) {
        const path = "projects/" + project + "/databases/(default)/documents/users/" + source.owner + "/garminDailyHealth/" + day.date;
        const row = await read(path,16384,day.revision);
        check(readDailyHealthBatch([row])[0].date === day.date && digest(row) === day.checksum);
        result.days.push({ date: day.date, storedAt: timestamp(day.revision), checksum: day.checksum });
      }
      current();
      return result;
    } catch { return null; }
  };
}
