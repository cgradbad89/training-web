// @vitest-environment node
import { expect, it } from "vitest";
import { ownerEmulator } from "@/lib/garmin/__tests__/ownerEmulator";
import { digest } from "@/lib/garmin/routineContracts.server";
import { durableReceipts, type ReceiptPort, type ReceiptScope } from "./receiptStore";
import type { Slot } from "./executionReceipts";

// A one-cell compare-and-swap on an isolated demo database. This test alone
// owns the fixture client. Never register it with either scheduled handler.
it.skipIf(process.env.D19_EMULATOR !== "isolated")("reopens persisted ACKs and completions under separate identities", async () => {
  const scope: ReceiptScope = { mode: "isolated-emulator", service: "d27-worker",
    ownerDigest: digest("demo-owner"), sourceDigest: digest("demo-source") };
  const first = await ownerEmulator();
  const second = await ownerEmulator();
  const rev = "a".repeat(40);
  let reads = 0, changes = 0;
  const port = ({ db }: typeof first): ReceiptPort => {
    const cell = (key: string) => {
      if (!/^[0-9a-f]{64}$/.test(key)) throw Error();
      return db.collection("syntheticReceiptFixture").doc(key);
    };
    return {
      async load(key) {
        reads++;
        const snap = await cell(key).get();
        return snap.exists ? snap.get("encoded") : null;
      },
      async exchange(key, old, next) {
        const ref = cell(key);
        return db.runTransaction(async tx => {
          const snap = await tx.get(ref);
          if ((snap.exists ? snap.get("encoded") : null) !== old) return false;
          tx.set(ref, { encoded: next });
          changes++;
          return true;
        }, { maxAttempts: 1 });
      },
    };
  };
  // Fixed observation clock. Do not alter the emulator's server timestamps.
  let instant = 0;
  const clock = () => instant;
  const begin = Date.parse("2027-01-03T14:07:00Z");
  const slots: Slot[] = [{ job: "d27", scheduledAt: begin, attempt: 1 },
    { job: "half-marathon", scheduledAt: Date.parse("2027-01-03T17:00:00Z"), attempt: 1 }];
  try {
    for (const slot of slots) {
      const race = slot.job === "half-marathon";
      const identity = race ? { ...scope, service: "half-marathon-capture" as const } : scope;
      const instance = digest(slot);
      instant = slot.scheduledAt;
      const one = durableReceipts(identity, port(first), clock)!;
      expect(await one.delivery(slot, "acknowledged")).toBe("recorded");
      const two = durableReceipts(identity, port(second), clock)!;
      expect(await two.read(slot)).toMatchObject({ delivery: "acknowledged", status: "missing" });
      expect(await one.start(slot, rev, instance)).toBe("recorded");
      instant += 1400;
      const at = new Date(instant).toISOString();
      expect(await two.finish(slot, rev, instance, race ?
        { job: "half-marathon", checkpoints: [{ status: "captured", generation: "42", createdAt: at }], validation: { status: "idle" } } :
        { job: "d27", result: { ranAt: at, status: "imported", issues: [], importedActivityIds: ["123"] },
          verifiedImports: [], workoutCheckpoint: true, daily: "not-due", daysStored: 0 }, 200)).toBe("recorded");
      expect(await durableReceipts(identity, port(first), clock)!.read(slot)).toMatchObject({
        durationMs: 1400, delivery: "acknowledged", status: race ? "succeeded" : "failed",
        lastSuccessAt: race ? instant : null, totals: { processed: 1, updated: race ? 1 : 0 } });
    }
    expect(changes).toBe(6);
    expect(reads).toBe(10);
  } finally {
    for (const service of [first,second]) { await service.db.terminate(); await service.rpc.close(); }
  }
}, 30000);
