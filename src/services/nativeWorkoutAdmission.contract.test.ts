// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createNativeWorkoutAdmission, type AdmissionPorts, type Change, type Snapshot } from "./nativeWorkoutAdmission.server";
import { parseSummaryOperation, type SummaryOperation } from "./nativeWorkoutReceipt.server";

// Foundation JSONEncoder with .sortedKeys and .withoutEscapingSlashes.
const abc = {
  category: "workouts", operationID: "v1.YQ==.aGs=.00000000-0000-0000-0000-000000000001.1",
  ownerID: "a", payload: "YWJj", payloadDigest: "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=",
  payloadRevision: 1, policyRevision: 1, source: "hk", workoutID: "00000000-0000-0000-0000-000000000001",
};
const accepted = '{"historyRevision":1,"operationID":"v1.YQ==.aGs=.00000000-0000-0000-0000-000000000001.1",' +
  '"outcome":{"accepted":{"generation":7}},"ownerID":"a","payloadDigest":"ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=",' +
  '"payloadRevision":1,"policyRevision":1,"workoutID":"00000000-0000-0000-0000-000000000001"}';
const binary = {
  category: "workouts", operationID: "v1.Pz8/w6k=.5ris6Kmm8J+Sqg==.abcdef12-abcd-4def-abcd-abcdef123456.12",
  ownerID: "???é", payload: "AP+AAQ==", payloadDigest: "ZQlCP9naXCJdL4YZ/645S0D592hv7lWjjFSxQkrGX0Y=",
  payloadRevision: 12, policyRevision: 2, source: "測試💪", workoutID: "ABCDEF12-ABCD-4DEF-ABCD-ABCDEF123456",
};
const email = "fixture@example.invalid";
const unknown = { kind: "unknown" };

function fixture(op: SummaryOperation = abc, patch: Partial<Snapshot> = {}) {
  const session = { ownerID: op.ownerID, epoch: "current", policyRevision: op.policyRevision };
  const principal = { ...session, email: " Fixture@example.invalid ", emailVerified: true };
  const read = vi.fn<AdmissionPorts<string>["store"]["read"]>(async scope => ({
    scope, session, version: 1, historyRevision: 0, generation: 7, authoritative: true, complete: true,
    prior: null, decisionKeys: [], parent: null, inventory: [], ...patch,
  }));
  const commit = vi.fn(async (_expected: Snapshot, _change: Change) => "committed" as const);
  const ports: AdmissionPorts<string> = {
    ownerID: op.ownerID, ownerEmail: email,
    authenticate: async token => token === "verified" ? principal : null,
    decode(bytes) {
      if (Buffer.from(bytes).equals(Buffer.from([0, 255, 128, 1]))) {
        return { startMs: 100, endMs: 200, activity: "strength" };
      }
      if (Buffer.from(bytes).equals(Buffer.from("abc"))) return { startMs: 1, endMs: 2, activity: "run" };
      throw Error("unrecognized");
    },
    store: { read, commit },
  };
  return { ports, read, commit, principal, ...createNativeWorkoutAdmission(ports) };
}

it("matches the exact sorted D16 abc receipt and stages the HealthKit UUID parent", async () => {
  const f = fixture();
  const result = await f.submit("verified", abc);
  expect(result).toStrictEqual({ kind: "found", receipt: JSON.parse(accepted) });
  const [expected, change] = f.commit.mock.calls[0];
  expect(JSON.stringify(change.decision.receipt)).toBe(accepted);
  expect(change.decision.original).toEqual(abc);
  const parent = { key: expected.scope.key, ownerID: "a", workoutID: abc.workoutID, generation: 7 };
  expect(change.create).toStrictEqual({ historyRevision: 1, parent,
    membership: { ...parent, kind: "native", startMs: 1, endMs: 2, activity: "run" } });
  expect(f.commit).toHaveBeenCalledTimes(1);
});

it("preserves Foundation UUID case, binary bytes and opaque UTF-8 while keeping slash out of keys", async () => {
  const f = fixture(binary);
  expect(parseSummaryOperation(binary)).toStrictEqual(binary);
  expect(await f.submit("verified", binary)).toMatchObject({ kind: "found", receipt: {
    workoutID: binary.workoutID, ownerID: binary.ownerID, operationID: binary.operationID,
    payloadDigest: binary.payloadDigest, payloadRevision: 12, policyRevision: 2,
  } });
  expect(f.read.mock.calls[0][0].key).toMatch(/^[a-f0-9]{64}$/);
  expect(f.commit.mock.calls[0][1].create?.parent.workoutID).toBe(binary.workoutID);
  expect(() => parseSummaryOperation({ ...binary, ownerID: "???e\u0301" })).toThrow();
  expect(() => parseSummaryOperation({ ...binary, workoutID: binary.workoutID.toLowerCase() })).toThrow();
});

it("rejects noncanonical encodings, forged derivations, unsafe revisions and oversized fields before reads", async () => {
  const f = fixture(binary);
  for (const patch of [
    { payload: "AP-AAQ==" }, { payload: "AP+AAQ" }, { payload: "AP+AAR==" }, { payload: "AP+AAQ==\n" },
    { payload: "A".repeat(180000) }, { payloadDigest: abc.payloadDigest }, { source: "測試" },
    { category: "\ud800" }, { category: "é".repeat(129) }, { category: "" }, { ownerID: "" },
    { operationID: binary.operationID.replace("v1", "v2") }, { operationID: binary.operationID + "0" },
    { policyRevision: 0 }, { policyRevision: 1.2 }, { policyRevision: 2 ** 53 }, { payloadRevision: "12" },
    { payloadRevision: -1 }, { payloadRevision: Infinity },
  ]) {
    const input = { ...binary, ...patch };
    expect(() => parseSummaryOperation(input)).toThrow();
    expect(await f.submit("verified", input)).toEqual(unknown);
    expect(await f.lookup("verified", input)).toEqual(unknown);
  }
  expect(f.read).not.toHaveBeenCalled();
  expect(f.commit).not.toHaveBeenCalled();
});

it("rejects extra fields, caller authority, inherited properties and accessors", () => {
  for (const name of ["startMs", "endMs", "receipt", "generation", "clear", "historyRevision", "session"]) {
    expect(() => parseSummaryOperation({ ...abc, [name]: 1 })).toThrow();
  }
  for (const input of [null, [], {}, Object.create(abc), Object.defineProperty({ ...abc }, "category",
    { get: () => "workouts" }), { ...abc, [Symbol()]: 1 }]) {
    expect(() => parseSummaryOperation(input)).toThrow();
  }
});

it("requires authenticated verified email, pinned exact UID and matching policy before reading", async () => {
  const f = fixture();
  expect(await f.submit("invalid", abc)).toEqual(unknown);
  expect(await f.lookup("verified", binary)).toEqual(unknown);
  for (const patch of [{ emailVerified: false }, { email: "other@example.invalid" }, { ownerID: "b" },
    { policyRevision: 2 }, { epoch: "" }]) {
    const service = createNativeWorkoutAdmission({ ...f.ports, authenticate: async () => ({ ...f.principal, ...patch }) });
    expect(await service.submit("verified", abc)).toEqual(unknown);
    expect(await service.lookup("verified", abc)).toEqual(unknown);
  }
  expect(f.read).not.toHaveBeenCalled();
});

it("fails closed on incomplete, stale, wrong-scope or inconsistent inventory evidence", async () => {
  const session = { ownerID: "a", epoch: "current", policyRevision: 1 };
  const parent = { ownerID: "a", workoutID: abc.workoutID, generation: 8, key: "other" };
  const row = { ...parent, kind: "native" as const, startMs: 5, endMs: 7, activity: "run" };
  for (const patch of [
    { authoritative: false }, { complete: false }, { session: null }, { session: { ...session, epoch: "old" } },
    { session: { ...session, policyRevision: 2 } }, { session: { ...session, ownerID: "b" } },
    { historyRevision: -1 }, { historyRevision: Number.MAX_SAFE_INTEGER }, { generation: 0 },
    { scope: { ownerID: "a", workoutID: abc.workoutID, key: "wrong" } }, { inventory: undefined },
    { parent, historyRevision: 1, inventory: [row] }, { inventory: [row] }, { parent, generation: 8 },
    { inventory: [{ ...row, ownerID: "b", kind: "publication" as const }] },
    { inventory: [{ ...row, endMs: 5, kind: "reservation" as const }] },
  ]) {
    const f = fixture(abc, patch);
    expect(await f.lookup("verified", abc)).toEqual(unknown);
    expect(await f.submit("verified", abc)).toEqual(unknown);
    expect(f.commit).not.toHaveBeenCalled();
  }
});

it("does not acknowledge decoder uncertainty, invalid intervals or empty rejection reasons", async () => {
  const f = fixture();
  for (const decode of [
    () => { throw Error("unavailable"); }, () => ({ reason: " \n" }),
    () => ({ activity: "run", startMs: 2, endMs: 2 }), () => ({ activity: "run", startMs: 1.5, endMs: 2 }),
    () => ({ activity: "run", startMs: 1, endMs: 2 ** 53 }),
  ]) {
    const service = createNativeWorkoutAdmission({ ...f.ports, decode });
    expect(await service.submit("verified", abc)).toEqual(unknown);
    expect(await service.lookup("verified", abc)).toEqual(unknown);
  }
  expect(f.commit).not.toHaveBeenCalled();
});
