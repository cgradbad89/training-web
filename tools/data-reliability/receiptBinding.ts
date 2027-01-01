import { digest, exact, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { duration, validSlot, type Slot } from "./executionReceipts";
import { durableReceipts, type ReceiptPort, type ReceiptScope } from "./receiptStore";
import type { Binding } from "./receiptGate";
import { admit, type Controls, type Lease, type Permit } from "./operationPermit";
import { settlementWitness, witnessCap, workerSource, type WitnessService } from "./settlementWitness";

// Injected by the authenticated service, never decoded from a request.
export type Invocation = {
  scope: ReceiptScope; slot: Slot; revision: string; instance: string;
};
type Service = {
  controls: Controls; port: ReceiptPort; stop: AbortSignal;
  retain(untilDone: Promise<void>): boolean;
  witness?: WitnessService;
};
const keyFor = (s: ReceiptScope) => digest(["synthetic-receipts/v1", s.ownerDigest, s.sourceDigest, s.service]);
export function receiptTerms(input: Invocation, delivery?: "acknowledged" | "rejected") {
  const { scope, slot, revision, instance } = input;
  exact(input, "scope slot revision instance");
  exact(scope, "mode service ownerDigest sourceDigest");
  exact(slot, "job scheduledAt attempt");
  check(scope.mode === "isolated-emulator" && validSlot(slot) &&
    scope.service === (slot.job === "d27" ? "d27-worker" : "half-marathon-capture") &&
    [scope.ownerDigest, scope.sourceDigest, instance].every(h => typeof h === "string" && /^[a-f0-9]{64}$/.test(h)) &&
    typeof revision === "string" && /^[a-f0-9]{40}$/.test(revision));
  const execution = digest([scope.ownerDigest, scope.sourceDigest, scope.service, slot.scheduledAt, slot.attempt, revision, instance]);
  const phase = delivery === undefined ? "observe" : "delivery";
  const cell = delivery === undefined ? 2 : 1;
  const witness = !delivery && slot.job === "d27" ? witnessCap : { documents: 0, bytes: 0 };
  const documents = cell + witness.documents;
  // Logical point reads and exchanges, including max prior and next bodies.
  // Reserve a 64 KiB attestor envelope separately within the byte ceiling.
  const bytes = cell * 3 * 65536 + witness.bytes + (witness.documents ? 65536 : 0);
  return {
    operation: digest(["receipt-attempt/v1", phase, keyFor(scope), slot.scheduledAt, slot.attempt]),
    scope: digest(["receipt/v1", execution, delivery ?? null]), execution,
    budget: { documents, objects: 0, bytes, writes: cell, micros: 2 * documents + 5 * cell + Math.ceil(bytes / 1024) },
  };
}

function limit(port: ReceiptPort, scope: ReceiptScope, lease: Lease, max: number): ReceiptPort {
  const key = keyFor(scope);
  const load = port.load.bind(port), exchange = port.exchange.bind(port);
  const valid = (v: string | null) => v === null || (typeof v === "string" && Buffer.byteLength(v) <= 65536);
  let loads = 0, swaps = 0;
  return Object.freeze({
    async load(id: string) {
      lease.current();
      check(id === key && ++loads <= max);
      const value = await load(key);
      lease.current();
      check(valid(value));
      return value;
    },
    async exchange(id: string, prior: string | null, next: string) {
      lease.current();
      check(id === key && ++swaps <= loads && valid(prior) && next !== null && valid(next));
      const won = await exchange(key, prior, next);
      lease.current();
      return won;
    },
  });
}

// The service must retain the entire lifetime before exposing a binding.
// A missing durable lifetime yields no start, proof or finish operation.
export async function prepareObserver(service: Service | undefined, request: object, invocation: Invocation, permit: Permit) {
  try {
    check(service && request && typeof request === "object");
    const { controls, port, stop, witness } = service;
    const pin = structuredClone(invocation);
    const { slot, scope, revision } = pin;
    const terms = receiptTerms(pin);
    const now = Date.now();
    check(slot.scheduledAt <= now && now - slot.scheduledAt < (slot.job === "d27" ? 4 : 1) * 3600000 &&
      permit.decision.expires - now <= duration(slot.job) + 5000);
    if (slot.job === "d27") {
      check(witness && digest(witness.source.owner) === scope.ownerDigest &&
        digest(workerSource(witness.source)) === scope.sourceDigest &&
        !Object.values(controls.verification).some(k => k.equals(witness.key)));
    } else check(!witness);
    const release = new AbortController();
    const lease = await admit(controls, permit, "observe", terms.scope, terms.operation, revision, terms.budget,
      AbortSignal.any([stop, release.signal]));
    check(lease);
    const proof = witness && settlementWitness(witness, terms.execution, lease);
    const scoped = limit(port, scope, lease, 2);
    let count = 0, resolved = false;
    const finish = () => release.abort();
    const held = new Promise<void>(resolve => {
      if (lease.stop.aborted) resolve();
      else lease.stop.addEventListener("abort", () => resolve(), { once: true });
    });
    const track = (work: Promise<void>) => {
      if (++count > 2) { finish(); return; }
      if (count === 2) void work.then(finish, finish);
    };
    try { check(service.retain(held) === true); } catch { finish(); return null; }
    lease.current();
    return Object.freeze({
      resolve(actual: object): Binding | null {
        try {
          lease.current();
          check(actual === request && !resolved);
          resolved = true;
          return { ...pin, port: scoped, stop: lease.stop, track, witness: proof };
        } catch { return null; }
      },
    });
  } catch { return null; }
}

// Only an independent delivery attestation may set this bit. The execution
// resolver has no delivery method and the delivery role cannot finish a job.
export async function recordDelivery(service: Pick<Service,"controls"|"port"|"stop"> | undefined,
  invocation: Invocation, observed: "acknowledged" | "rejected", permit: Permit) {
  try {
    check(service && (observed === "acknowledged" || observed === "rejected"));
    const pin = structuredClone(invocation);
    const { scope, operation, budget } = receiptTerms(pin, observed);
    const lease = await admit(service.controls, permit, "delivery", scope, operation, pin.revision, budget, service.stop);
    check(lease);
    const book = durableReceipts(pin.scope, limit(service.port, pin.scope, lease, 1));
    check(book);
    const result = await book.delivery(pin.slot, observed);
    lease.current();
    return result;
  } catch { return "unconfirmed" as const; }
}
