// @vitest-environment node
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createRoutineManualPersistence, type RoutinePrivateDocuments } from "../routineManualPersistence.server";
import { createRoutineManualAdmission } from "../routineManualAdmission.server";

const at = Date.UTC(2026, 11, 13, 15);
const policy = { ownerUid: "synthetic-owner", accountLineage: "synthetic-account", epoch: "synthetic-epoch", opensAt: at - 1000, endsAt: at + 86_400_000 };
const command = { ownerUid: policy.ownerUid, requestId: "30246e30-2310-4320-b9de-5ca1b24b62cc",
  dispatchId: "30b06e30-2310-4320-b9de-5ca1b24b6299", activityId: "9223372036854775807", workoutStartMs: at - 10_000 };
const coreHash = (...values: string[]) => createHash("sha256").update(JSON.stringify(["training-web-routine-manual-v1", ...values])).digest("hex");
const exactPermit = {
  commandKey: coreHash("command", policy.ownerUid, command.requestId),
  claimKey: coreHash("canonical-claim", policy.ownerUid, policy.accountLineage, command.activityId),
  reserveBefore: at + 30_000,
};
const signal = () => new AbortController().signal;
type Row = { name: string; version: string; value: unknown };

function fixture() {
  const rows = new Map<string, Row>();
  let guard = true;
  let late = false;
  let race = false;
  let lost = false;
  let lateAck = false;
  let starts = 0;
  let commits = 0;
  let version = 0;
  let time = at;
  const paths = new Set<string>();
  const documents: RoutinePrivateDocuments = {
    async runOnce(options, run) {
      starts++;
      const before = new Map(rows);
      const seen = new Map<string, Row | null>();
      let finished = false;
      return run({
        async get(name) {
          expect(finished).toBe(false);
          expect(seen.size).toBeLessThan(7);
          paths.add(name);
          const value = name.endsWith("/authority/operationalGuard") ?
            { name, version: "approved", value: guard ? "synthetic-controlled-interlock" : "blocked" } : before.get(name) ?? null;
          seen.set(name, value);
          return value;
        },
        async finish(writes) {
          expect(finished).toBe(false);
          finished = true;
          if (!writes.length) return;
          expect(options.mode).toBe("reserve");
          expect(writes).toHaveLength(5);
          if (race) {
            const claim = writes.find(w => w.name.includes("/claims/"))!;
            rows.set(claim.name, { name: claim.name, value: claim.value, version: "competing" });
          }
          if (late) time = options.commitBefore;
          if (time >= options.commitBefore || options.signal.aborted) throw Error("physical cutoff");
          for (const w of writes) {
            expect(seen.has(w.name)).toBe(true);
            expect(w.expectedVersion).toBe(seen.get(w.name)?.version ?? null);
            if (w.expectedVersion !== (rows.get(w.name)?.version ?? null)) throw Error("snapshot conflict");
          }
          for (const w of writes) rows.set(w.name, { name: w.name, value: w.value, version: String(++version) });
          commits++;
          if (lateAck) time = options.commitBefore;
          if (lost) throw Error("acknowledgment lost");
        },
      });
    },
  };
  const store = createRoutineManualPersistence({ ownerUid: policy.ownerUid, epoch: policy.epoch, documents, now: () => time,
    verifyOperationalGuard: (value, expected) => value === "synthetic-controlled-interlock" ?
      { ...exactPermit, uid: expected.uid, epoch: expected.epoch, validUntil: at + 60_000 } : undefined });
  const admission = () => createRoutineManualAdmission({ policy, store, now: () => time });
  return { rows, paths, admission, store, counts: () => [starts, commits],
    block: () => { guard = false; }, late: () => { late = true; }, race: () => { race = true; }, lose: () => { lost = true; }, ackLate: () => { lateAck = true; } };
}

it("durably commits one exact named-database five-row reservation and reads its exact fence", async () => {
  const f = fixture();
  const admission = f.admission();
  const result = await admission.admit(command, signal());
  expect(result.status).toBe("admitted");
  if (result.status !== "admitted") throw Error(result.status);
  expect(f.rows.size).toBe(5);
  expect(await admission.claimDispatch(result.ticket, signal())).toBe(true);
  expect(await f.admission().admit(command, signal())).toMatchObject({ status: "replay", prior: { requestId: command.requestId } });
  expect(f.counts()).toEqual([3, 1]);
  for (const p of f.paths) expect(p).toMatch(/^projects\/malignant-metro\/databases\/training-garmin-private\/documents\/garminPrivateRoutineOwners\/[0-9a-f]{64}\/(authority|claims|commands|epochs|days|active)\//);
  const claim = [...f.rows.values()].find(w => w.name.includes("/claims/"))!;
  f.rows.set(claim.name, { ...claim, value: { ...result.ticket, fence: result.ticket.fence + 1 } });
  expect(await f.store.readCurrent(result.ticket, signal())).toBe(false);
});

it("requires the independent guard, including after a landed uncertainty; never clears a hold", async () => {
  const f = fixture();
  f.lose();
  expect(await f.admission().admit(command, signal())).toEqual({ status: "review" });
  f.block();
  expect(await f.admission().admit(command, signal())).toEqual({ status: "review" });
  expect(f.counts()).toEqual([2, 1]);
  const unapproved = fixture();
  unapproved.block();
  expect(await unapproved.admission().admit(command, signal())).toEqual({ status: "review" });
  expect(unapproved.rows.size).toBe(0);
  const alternate = fixture();
  expect(await alternate.admission().admit({ ...command, activityId: "123" }, signal())).toEqual({ status: "review" });
  expect(alternate.rows.size).toBe(0);
});

it("stages no successful Commit on absence race or physical precommit cutoff, and retries neither", async () => {
  const race = fixture();
  race.race();
  expect(await race.admission().admit(command, signal())).toEqual({ status: "review" });
  expect(race.counts()).toEqual([1, 0]);
  expect(race.rows.size).toBe(1); // the simulated independent claim only
  const late = fixture();
  late.late();
  expect(await late.admission().admit(command, signal())).toEqual({ status: "review" });
  expect(late.rows.size).toBe(0);
  expect(late.counts()).toEqual([1, 0]);
});

it("a late acknowledgement can retain durable rows but is never admitted or retried", async () => {
  const f = fixture();
  f.ackLate();
  const admission = f.admission();
  expect(await admission.admit(command, signal())).toEqual({ status: "review" });
  expect(f.rows.size).toBe(5);
  expect(await admission.admit(command, signal())).toEqual({ status: "review" });
  expect(f.counts()).toEqual([1, 1]);
});

it("rejects forged derived keys and non-exact counter deltas without another physical commit", async () => {
  const f = fixture();
  const result = await f.admission().admit(command, signal());
  if (result.status !== "admitted") throw Error(result.status);
  const t = result.ticket;
  const active = [...f.rows.values()].find(row => row.name.includes("/active/"))!;
  f.rows.set(active.name, { ...active, value: { fence: t.fence, active: null } });
  for (const claimed of [...f.rows.keys()].filter(name => /\/(commands|claims)\//.test(name))) f.rows.delete(claimed);
  for (const invalid of [
    { ticket: { ...t, fence: 2, dayKey: "a".repeat(64) }, imports: 2 },
    { ticket: { ...t, fence: 2, epochKey: "b".repeat(64) }, imports: 2 },
    { ticket: { ...t, fence: 2, commandKey: "c".repeat(64) }, imports: 2 },
    { ticket: { ...t, fence: 2 }, imports: 3 },
  ]) {
    await expect(f.store.transactionOnce(tx => tx.admit(invalid.ticket,
      { imports: invalid.imports, requests: t.maxRequests * 2, bytes: t.maxBytes * 2 }, 2), signal(), t.cutoff))
      .rejects.toThrow("unavailable");
  }
  expect(f.counts()).toEqual([5, 1]);
});
