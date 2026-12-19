// @vitest-environment node
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { derivedService, type Basis, type DerivedStorage } from "./workoutDerived.server";
import { workoutWriteBarrier } from "./workoutWriteBarrier.server";
import { emptyLedger } from "@/lib/garmin/routineStore.server";
import type { Policy } from "@/lib/garmin/routineContracts.server";

it("requires a current basis, persists once across sessions and refuses missing parents", async () => {
  let row: Basis | undefined = {
    revision: "1",
    settingsRevision: "2",
    routeRevision: "3",
    points: [],
    samples: [],
    settings: null,
    row: { durationSeconds: 1200, avgHeartRate: 150, activityType: "running" },
  };
  const receipts = new Map();
  let writes = 0;
  const storage: DerivedStorage = {
    async read() {
      return row;
    },
    async receipt(_, key) {
      return receipts.get(key);
    },
    async updateOnce(_, id, b, key, hash, patch) {
      expect(b).toBe(row);
      expect(id).toBe("native");
      row = { ...b, row: { ...b.row, ...patch }, revision: String(++writes + 1) };
      receipts.set(key, { hash, patch });
    },
  };
  const execute = (expected: string | null, requestId: string) =>
    derivedService(storage)(
      "fixture",
      { expected, action: "trainingLoad", requestId, workoutId: "native", data: {} },
      new AbortController().signal,
    );
  const id = randomUUID();
  const { revision } = await execute(null, id);
  const result = await execute(revision!, id);
  expect(result.patch?.trainingLoadV2).toBeGreaterThan(0);
  expect(await execute(revision!, id)).toEqual(result);
  await expect(execute(revision!, randomUUID())).rejects.toThrow();
  row = undefined;
  await expect(execute(null, randomUUID())).rejects.toThrow();
  expect(writes).toBe(1);
});
it("keeps an ambiguous default write fenced until the exact receipt is recovered", async () => {
  const policy: Policy = {
    database: "r1-fixture",
    ownerUid: "fixture",
    opensAt: 1,
    endsAt: 100,
    grantExpiry: 100,
    epoch: "e",
    target: "t",
    accountLineage: "a",
    bindingRevision: "1",
    deploymentHash: "h",
    bucket: "b",
    namespace: "n",
    prefix: "p",
    cutoverMs: 1,
  };
  const ledger = emptyLedger(policy);
  const mediate = workoutWriteBarrier({
    policy,
    enabled: () => true,
    now: () => 5,
    store: {
      database: policy.database,
      async read() {
        return ledger;
      },
      async once(before, run) {
        const value = run(ledger);
        before();
        return value;
      },
    },
  });
  let receipt: { key: string; result: string } | undefined,
    writes = 0;
  const run = (id: string) =>
    mediate(
      "fixture",
      { id },
      new AbortController().signal,
      async (key) => (key === receipt?.key ? receipt : undefined),
      async (key) => {
        writes++;
        receipt = { key, result: "created" };
        throw Error("lost");
      },
    );
  await expect(run("one")).rejects.toThrow();
  expect(ledger.barrier).toBeTruthy();
  await expect(run("other")).rejects.toThrow();
  expect(await run("one")).toBe("created");
  expect(ledger.barrier).toBeNull();
  expect(writes).toBe(1);
});
