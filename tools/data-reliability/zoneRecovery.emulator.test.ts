// @vitest-environment node
import { FieldValue, type Timestamp } from "@google-cloud/firestore";
import { expect, it } from "vitest";
import { ownerEmulator } from "@/lib/garmin/__tests__/ownerEmulator";
import { prepareZoneRecovery, type RecoveryAction, type RecoveryState, type ZoneProposal } from "./zoneRecovery.ts";

// No exported writer. Only the isolated demo harness can create this client.
// Document stamps are distinct from the pinned logical publication revision.
const mode = "synthetic-only";
it.skipIf(process.env.D19_EMULATOR !== "isolated")("commits, reconciles and conditionally reverses the synthetic field alone", async () => {
  const { db, rpc } = await ownerEmulator();
  const signal = new AbortController().signal;
  const review = prepareZoneRecovery(mode)!;
  let root = db.collection("fixtureZoneRecovery").doc();
  const refs = (p: ZoneProposal) => {
    const cell = root.collection("cells").doc(p.workoutId);
    return [cell, cell.collection("controls").doc("publication"), cell.collection("journal").doc(p.operation)] as const;
  };
  const stamps = new Map<string, { parent: Timestamp; control: Timestamp }>();
  let writes = 0;

  async function step(p: ZoneProposal, action: RecoveryAction, failure?: "interrupt" | "lost-ack") {
    const [parent, control, journal] = refs(p);
    const initial = stamps.get(p.workoutId)!;
    const status = await db.runTransaction(async tx => {
      const [row, evidence, record] = await tx.getAll(parent, control, journal);
      if (!row.exists || !evidence.updateTime?.isEqual(initial.control) ||
          !row.updateTime?.isEqual(record.updateTime ?? initial.parent)) return "conflict";
      const state: RecoveryState = {
        snapshot: { ...evidence.data(), parent: { version: p.preimage().snapshot.parent.version, data: row.data() } } as RecoveryState["snapshot"],
        ...(record.exists ? { journal: record.data() as RecoveryState["journal"] } : {}),
      };
      const decision = p.compare(mode, action, state, signal);
      if (decision.status !== "insert" && decision.status !== "remove") return decision.status;
      const insert = decision.status === "insert";
      tx.update(parent, { d27HrZones: insert ? decision.journal.value : FieldValue.delete() },
        { lastUpdateTime: row.updateTime });
      if (insert) tx.create(journal, decision.journal);
      else tx.update(journal, { phase: "reversed" }, { lastUpdateTime: record.updateTime });
      if (failure === "interrupt") throw Error("Interrupted before commit");
      return decision.status;
    }, { maxAttempts: 1 });
    if (status === "insert" || status === "remove") writes += 2;
    if (failure === "lost-ack") throw Error("Outcome unknown");
    return status;
  }

  try {
    const result = await review.assess(review.manifest, signal);
    if (!result || result.proposals.length !== 14) throw Error("Fixture unavailable");
    // Separate immutable reference in the plan, not in the mutable emulator.
    const seed = db.batch();
    for (const p of result.proposals) {
      const [parent, control] = refs(p);
      const { parent: before, receipt, context } = p.preimage().snapshot;
      seed.create(parent, before.data);
      seed.create(control, { receipt, context });
    }
    const initial = await seed.commit();
    result.proposals.forEach((p, i) => stamps.set(p.workoutId,
      { parent: initial[2 * i].writeTime, control: initial[2 * i + 1].writeTime }));
    const [pilot, ...remaining] = result.proposals;
    await expect(step(pilot, "apply", "interrupt")).rejects.toThrow("Interrupted");
    expect(await step(pilot, "verify")).toBe("original");
    await expect(step(pilot, "apply", "lost-ack")).rejects.toThrow("Outcome unknown");
    // Reconcile the independently retained plan against the persistent
    // journal. Never reacquire the detail after losing an acknowledgement.
    const fresh = result.proposals[0];
    expect(await step(fresh, "verify")).toBe("applied");
    expect(await step(fresh, "apply")).toBe("applied");
    expect(writes).toBe(2);
    for (const p of remaining) {
      expect(await step(p, "apply")).toBe("insert");
      expect(await step(p, "verify")).toBe("applied");
    }
    expect(writes).toBe(28);
    for (const p of result.proposals) {
      expect(await step(p, "reverse")).toBe("remove");
      expect(await step(p, "verify")).toBe("reversed");
      expect(await step(p, "reverse")).toBe("reversed");
      expect(await step(p, "apply")).toBe("conflict");
      const [parent] = refs(p);
      expect((await parent.get()).data()).toStrictEqual(p.preimage().snapshot.parent.data);
    }
    expect(writes).toBe(56);
    // Same bytes, newer stamp. Never accept an unrelated intervening write.
    const [parent] = refs(pilot);
    await parent.update({ source: "intervening" });
    await parent.update({ source: "garmin" });
    expect(await step(pilot, "verify")).toBe("conflict");
    expect(writes).toBe(56);

    // Separate rehearsal. A withdrawal after the commit forbids reversal.
    root = db.collection("fixtureZoneRecovery").doc();
    const [second, control] = refs(pilot);
    const { parent: before, receipt, context } = pilot.preimage().snapshot;
    const init = await db.batch().create(second, before.data).create(control, { receipt, context }).commit();
    stamps.set(pilot.workoutId, { parent: init[0].writeTime, control: init[1].writeTime });
    expect(await step(pilot, "apply")).toBe("insert");
    await control.update({ "context.withdrawn": true });
    expect(await step(pilot, "reverse")).toBe("conflict");
    expect(await step(pilot, "verify")).toBe("conflict");
    expect((await second.get()).data()?.d27HrZones).toMatchObject({ coveredMs: 300000 });
    expect(writes).toBe(58);
  } finally {
    await db.terminate();
    await rpc.close();
  }
});
