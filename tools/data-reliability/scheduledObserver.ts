import { isDeepStrictEqual } from "node:util";
import { d27Prefix, matchesPublication, type StoredDetail } from "@/lib/garmin/d27Detail.server";
import { routineEasternDay } from "@/lib/garmin/routineManualAdmission.server";
import type { DailySyncState, SyncResult } from "@/lib/garmin/scheduledSync.server";
import type { Outcome } from "./executionReceipts.ts";
import { workerBinding, type Binding } from "./receiptGate.ts";
import { observe, type Window } from "./receiptObserver.ts";

// Projected by an independent verifier after checking the private claim,
// immutable receipt, current published parent and persisted daily batch.
// A status cache, reply code or count alone cannot establish publication.
export type Settlement = {
  execution: string;
  imports: {
    id: string; startMs: number; claim: string; fingerprint: string; object: StoredDetail;
    settlement: string; claimedAt: number; state: "imported"; outcome: "published";
    activeGeneration: string; publicationRevision: number; withdrawn: false;
  }[];
  days: { date: string; storedAt: number; checksum: string }[];
};
const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
type Worker = Extract<Outcome, { result: SyncResult }>;

async function project(frame: Window, result: SyncResult, last: SyncResult | null, state: DailySyncState,
  witness: Binding["witness"]): Promise<Worker> {
  const { start, end, slot, stop, execution } = frame;
  const within = (t: number) => Number.isSafeInteger(t) && start <= t && t <= end;
  const same = state.day === routineEasternDay(start) && state.scheduledAttempts === slot.attempt &&
    within(Date.parse(result.ranAt));
  const workoutCheckpoint = same && state.workoutsDone && isDeepStrictEqual(result, last);
  const health = state.last;
  let daily: Worker["daily"] = "unknown";
  let daysStored = 0, verifiedImports: string[] = [];
  const recent = same && health && within(Date.parse(health.ranAt));
  if (recent && health.status === "failed") daily = "failed";
  else if (recent && state.healthDone && health.status === "nothing_new" && health.days === 0) daily = "nothing-new";
  if (same && witness && (result.importedActivityIds.length || (recent && health.status === "stored"))) {
    try {
      const proof = await witness(execution, stop);
      if (proof && proof.execution === execution && proof.imports.length <= 80 && proof.days.length <= 124 &&
          new Set(proof.imports.map(i => i.id)).size === proof.imports.length &&
          new Set(proof.imports.map(i => i.claim)).size === proof.imports.length &&
          proof.imports.every(i => result.importedActivityIds.includes(i.id))) {
        verifiedImports = proof.imports.filter(p => p.outcome === "published" && p.state === "imported" &&
          p.withdrawn === false && within(p.claimedAt) && hash(p.claim) && hash(p.settlement) && hash(p.fingerprint) &&
          Number.isSafeInteger(p.startMs) && p.startMs > 0 && p.startMs <= p.claimedAt &&
          Number.isSafeInteger(p.publicationRevision) && p.publicationRevision > 0 &&
          p.object.key === d27Prefix + p.claim + ".json" && /^[1-9]\d{0,29}$/.test(p.object.generation) &&
          Number.isSafeInteger(p.object.bytes) && p.object.bytes > 0 && p.object.bytes <= 8388608 &&
          hash(p.activeGeneration) && p.object.sha256 === p.activeGeneration &&
          matchesPublication(p, p.fingerprint, p.settlement)).map(p => p.id);
        if (recent && state.healthDone && health.status === "stored" && health.days > 0 &&
            health.days === proof.days.length && new Set(proof.days.map(d => d.date)).size === health.days &&
            proof.days.every(d => within(d.storedAt) && hash(d.checksum) && /^\d{4}-\d\d-\d\d$/.test(d.date) &&
              new Date(d.date).toISOString().slice(0, 10) === d.date && d.date <= state.day)) {
          daily = "verified";
          daysStored = health.days;
        }
      }
    } catch { /* stay unverified */ }
  }
  return { job: "d27", result, verifiedImports, workoutCheckpoint, daily, daysStored };
}

export function scheduledObserver(request: object, owner: string, source: unknown) {
  try {
    const binding = workerBinding(request);
    const observation = observe(binding, "d27", owner, source);
    if (!observation) return null;
    const witness = binding?.witness?.bind(binding);
    return {
      interrupt: observation.interrupt,
      end(code: number, result: SyncResult, last: SyncResult | null, daily: DailySyncState) {
        try {
          const snapshot = structuredClone({ result, last, daily });
          observation.finish(code, frame => project(frame, snapshot.result, snapshot.last, snapshot.daily, witness));
        } catch { observation.interrupt(); }
      },
    };
  } catch { return null; }
}
