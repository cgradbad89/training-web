// @vitest-environment node
import { createHash, generateKeyPairSync } from "node:crypto";
import { expect, it } from "vitest";
import { planRoutineTerminalSettlement, type RoutineTerminalSnapshot } from "../routineTerminalSettlement.server";
import { createRoutineOperationalHold, type RoutineOperationalHoldStore } from "../routineOperationalHold.server";
import type { RoutineManualTicket } from "../routineManualAdmission.server";

const start = Date.UTC(2026, 11, 13, 15);
const deadline = start + 10_000;
const requestId = "30246e30-2310-4320-b9de-5ca1b24b62cc";
const dispatchId = "30b06e30-2310-4320-b9de-5ca1b24b6299";
const ownerUid = "synthetic-owner", accountLineage = "synthetic-account", epoch = "synthetic-epoch", executionTarget = "synthetic-worker";
const activityId = "9223372036854775807";
const h = (...p: unknown[]) => createHash("sha256").update(JSON.stringify(p)).digest("hex");
const derive = (...p: string[]) => h("training-web-routine-manual-v1", ...p);
const commandKey = derive("command", ownerUid, requestId);
const claimKey = derive("canonical-claim", ownerUid, accountLineage, activityId);
const objectWitnessDigest = h("synthetic exact object generation");
const ticket: RoutineManualTicket = { ownerUid, requestId, dispatchId, activityId, workoutStartMs: start - 10_000, epoch,
  day: "2026-12-13", epochKey: derive("epoch", ownerUid, epoch), dayKey: derive("date", ownerUid, "2026-12-13"),
  ownerKey: derive("owner-slot", ownerUid), commandKey, claimKey, acceptedAt: start + 1000, cutoff: start + 31_000,
  fence: 19, maxRequests: 4, maxBytes: 8 * 1024 * 1024 };
const pending = { state: "pending", ownerUid, sequence: 9, accountLineage, epoch,
  commandKey, claimKey, dispatchId, executionTarget, workoutStartMs: ticket.workoutStartMs, issuedAt: start, reserveBefore: deadline, validUntil: start + 40_000 };
const pendingFingerprint = h("training-web/routine-pending-hold/v1", ownerUid, 9, accountLineage, epoch,
  commandKey, claimKey, dispatchId, executionTarget, ticket.workoutStartMs, start, deadline, start + 40_000);
const witness = { state: "accepted", executionTarget, epoch, commandKey, claimKey, fence: 19,
  acceptedAt: start + 2000, pendingDigest: pendingFingerprint, objectWitnessDigest };
function row(value: unknown, revision: string) { return { value: structuredClone(value), revision }; }
const initial = () => ({
  guard: row(pending, "a1"), active: row({ active: commandKey, fence: 19 }, "b1"), command: row(ticket, "c1"),
  claim: row(ticket, "d1"), publication: row(witness, "e1"),
  epochCounters: { imports: 1, requests: 4, bytes: 8 * 1024 * 1024 }, dayCount: 1,
});
const plan = (snapshot: RoutineTerminalSnapshot, now = start + 3000, proof = objectWitnessDigest) =>
  planRoutineTerminalSettlement({ snapshot: { guard: snapshot.guard, active: snapshot.active, command: snapshot.command,
    claim: snapshot.claim, publication: snapshot.publication }, expected: ticket, verifiedObjectWitnessDigest: proof, now });
const exactKeys = ["guard", "active", "command", "claim", "publication"] as const;

it("targets both hold and active fence in one all-input CAS, keeps history/counters, and can start the next owner command without an operator proof", async () => {
  const rows = initial(), original = structuredClone(rows);
  const transition = plan(rows)!;
  expect(transition.compares).toEqual({ guard: "a1", active: "b1", command: "c1", claim: "d1", publication: "e1" });
  expect(Object.keys(transition.writes)).toEqual(["guard", "active"]);
  expect(transition.writes.active).toEqual({ active: null, fence: 19 });
  // Synthetic one-commit transaction exactly models all compared versions,
  // no partial guard/slot update. No network/provider availability is involved.
  const apply = () => {
    if (!exactKeys.every(key => rows[key].revision === transition.compares[key])) return false;
    Object.assign(rows, { guard: row(transition.writes.guard, "a2"), active: row(transition.writes.active, "b2") });
    return true;
  };
  expect(apply()).toBe(true);
  expect(apply()).toBe(false);
  for (const key of ["command", "claim", "publication", "epochCounters", "dayCount"] as const) expect(rows[key]).toEqual(original[key]);
  const store: RoutineOperationalHoldStore = {
    read: async () => rows.guard,
    compareAndSet: async (_uid, expected, next) => {
      if (rows.guard.revision !== expected) return false;
      rows.guard = row(next, "a3");
      return true;
    },
  };
  // Deliberately a new process instance, no operator signing, and a new
  // ordinary owner command. Existing day/epoch caps still apply at reservation.
  const hold = createRoutineOperationalHold({ ownerUid, accountLineage, epoch, executionTarget, store,
    independentKey: generateKeyPairSync("ed25519").publicKey, now: () => start + 4000 });
  await expect(hold.runForExactIntent({ ownerUid, accountLineage, epoch, executionTarget, deadline, activityId: "123456",
    requestId: "cf4875f2-a0c1-4b42-b292-8d4046154f4b", dispatchId: "073f8c32-b919-411c-beed-466477750f80",
    workoutStartMs: start - 3000 }, start + 30_000, new AbortController().signal, async () => "next owner intent")).resolves.toBe("next owner intent");
  expect(rows.guard.value).toMatchObject({ state: "pending", sequence: 10 });
  expect(rows.active).toEqual(row({ active: null, fence: 19 }, "b2"));
});

it("leaves both interlocks held if any compared version changes during settlement", () => {
  for (const key of exactKeys) {
    const rows = initial(), p = plan(rows)!;
    rows[key] = row(rows[key].value, "another-revision");
    const first = structuredClone(rows);
    const mayCommit = exactKeys.every(which => rows[which].revision === p.compares[which]);
    expect(mayCommit).toBe(false);
    expect(rows.guard.value).toEqual(first.guard.value);
    expect(rows.active.value).toEqual(first.active.value);
  }
});

it("refuses late, missing, stale, different-job, otherwise unwitnessed or mutable evidence", () => {
  const r = initial();
  expect(plan(r, deadline)).toBeUndefined();
  expect(plan(r, witness.acceptedAt - 1)).toBeUndefined();
  expect(plan(r, start + 3000, h("different immutable bytes"))).toBeUndefined();
  for (const altered of [
    { ...r, active: row({ active: commandKey, fence: 20 }, "b1") },
    { ...r, active: row({ active: null, fence: 19 }, "b1") },
    { ...r, claim: row(null, "d1") },
    { ...r, command: row({ ...ticket, maxRequests: 3 }, "c1") },
    { ...r, publication: row({ ...witness, acceptedAt: deadline }, "e1") },
    { ...r, publication: row({ status: "completed" }, "e1") },
    { ...r, publication: row({ ...witness, pendingDigest: h("different pending hold") }, "e1") },
    { ...r, publication: row(null, "e1") },
    { ...r, guard: row({ ...pending, accountLineage: "other-account" }, "a1") },
    { ...r, guard: row({ ...pending, ownerUid: "different-owner" }, "a1") },
    { ...r, guard: row({ ...pending, epoch: "restart-epoch" }, "a1") },
  ]) expect(plan(altered)).toBeUndefined();
});

it("rejects a coherent ticket and immutable receipts with a forged Eastern day or daily key", () => {
  const rows = initial();
  for (const forged of [
    { ...ticket, day: "2026-12-14", dayKey: derive("date", ownerUid, "2026-12-14") },
    { ...ticket, dayKey: derive("date", ownerUid, "2026-12-14") },
  ]) {
    const { guard, active, publication } = rows;
    const snapshot = { guard, active, publication, command: row(forged, "c1"), claim: row(forged, "d1") };
    expect(planRoutineTerminalSettlement({ expected: forged, snapshot, now: start + 3000,
      verifiedObjectWitnessDigest: objectWitnessDigest })).toBeUndefined();
  }
});

it.each([
  ["2026-03-09T04:00:00.000Z", "2026-03-08"], // spring-forward Sunday
  ["2026-11-02T05:00:00.000Z", "2026-11-01"], // fall-back Sunday
])("admits the instant before Eastern midnight, never midnight or a cutoff extending past it (%s)", (midnightUtc, day) => {
  const midnight = Date.parse(midnightUtc), issuedAt = midnight - 3000;
  const localPending = { ...pending, issuedAt, workoutStartMs: issuedAt - 1000, reserveBefore: midnight, validUntil: midnight + 1000 };
  const localFingerprint = h("training-web/routine-pending-hold/v1", ownerUid, 9, accountLineage, epoch,
    commandKey, claimKey, dispatchId, executionTarget, localPending.workoutStartMs, issuedAt, midnight, midnight + 1000);
  const localTicket = { ...ticket, workoutStartMs: localPending.workoutStartMs, acceptedAt: midnight - 2000,
    cutoff: midnight, day, dayKey: derive("date", ownerUid, day) };
  const localWitness = { ...witness, pendingDigest: localFingerprint, acceptedAt: midnight - 1000 };
  const settle = (t: typeof localTicket, now: number) => planRoutineTerminalSettlement({
    expected: t, now, verifiedObjectWitnessDigest: objectWitnessDigest,
    snapshot: { guard: row(localPending, "a1"), active: row({ active: commandKey, fence: 19 }, "b1"),
      command: row(t, "c1"), claim: row(t, "d1"), publication: row(localWitness, "e1") },
  });
  expect(settle(localTicket, midnight - 1)).toBeDefined();
  expect(settle(localTicket, midnight)).toBeUndefined();
  expect(settle({ ...localTicket, cutoff: midnight + 1 }, midnight - 1)).toBeUndefined();
});
