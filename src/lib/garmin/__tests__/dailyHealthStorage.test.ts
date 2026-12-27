// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { Firestore } from "@google-cloud/firestore";
import { storeDailyHealth } from "../dailyHealthPublication.server";
import { ownerDatabase, ownerProject } from "../routineOwnerAuthority.server";
import { ownerRoot } from "../routineStore.server";
import { initialSyncState, SyncFailure, type Candidate } from "../scheduledSync.server";
import { settleRun, stageRun } from "../../../../tools/garmin-private-worker/d27RunClaims.mts";
import { scheduledSyncStore, type Claim } from "../scheduledSyncStore.server";

const now = Date.parse("2026-12-24T14:07:00Z");
const day = { date: "2026-12-23", steps: 5000, source: "garmin", fetchedAt: "2026-12-24T14:07:00.000Z" };

type Ref = { path: string; create(value: unknown): void; collection(name: string): { doc(id: string): Ref }; get(): Promise<{ data(): unknown }> };
function memory() {
  const docs = new Map<string, unknown>();
  const read = (path: string) => ({ data: () => structuredClone(docs.get(path)) });
  const where = (path: string, name: string, operator: string, value: string | string[]) => ({
    limit: (n: number) => ({ get: async () => {
      const results = [...docs].filter(([key, row]) => {
        const field = (row as Record<string, string>)[name];
        return key.startsWith(path + "/") && (operator === "==" ? field === value : value.includes(field));
      }).slice(0, n).map(([key]) => ({ ref: ref(key), ...read(key) }));
      return { size: results.length, docs: results };
    } }),
  });
  const ref = (path: string): Ref => ({ path, create: (value: unknown) => set(ref(path), value), get: async () => read(path),
    collection: name => ({ doc: id => ref(path + "/" + name + "/" + id),
      where: (field: string, op: string, value: string[]) => where(path + "/" + name, field, op, value) }) });
  const set = (target: Ref, value: unknown) => { docs.set(target.path, structuredClone(value)); };
  const commit = vi.fn(async (writes: [Ref, unknown][]) => writes.forEach(([target, value]) => set(target, value)));
  const db = {
    databaseId: ownerDatabase, projectId: ownerProject, doc: ref,
    batch: () => {
      const writes: [Ref, unknown][] = [];
      return { set: (target: Ref, value: unknown) => { writes.push([target, value]); }, commit: () => commit(writes) };
    },
    runTransaction: async (work: (tx: unknown) => unknown) => work({ set, create: set, get: async (item: Ref) => item.get(), getAll: async (...refs: Ref[]) => refs.map(item => read(item.path)) }),
  } as unknown as Firestore;
  return { db, docs, commit };
}

describe("daily health storage", () => {
  it("writes only garminDailyHealth, one document per calendarDate, with no undefined field", async () => {
    const { db, docs } = memory();
    expect(await storeDailyHealth(db, "owner", [day, { ...day, date: "2026-12-24" }], () => true)).toBe(2);
    expect([...docs]).toEqual([
      ["users/owner/garminDailyHealth/2026-12-23", day], ["users/owner/garminDailyHealth/2026-12-24", { ...day, date: "2026-12-24" }],
    ]);
  });

  it("writes nothing for an invalid batch or an expired request", async () => {
    const { db, commit } = memory();
    await expect(storeDailyHealth(db, "owner", [day, { ...day, date: "2026-11-01" }], () => true)).rejects.toThrow();
    await expect(storeDailyHealth(db, "owner", [day], () => false)).rejects.toThrow();
    expect(commit).not.toHaveBeenCalled();
  });

  it("keeps daily counters out of the control document the previous worker reads", async () => {
    const { db, docs } = memory();
    const store = scheduledSyncStore(db, "owner");
    const control = initialSyncState(now);
    docs.set(ownerRoot("owner") + "/d27/control", control);
    await store.update((state, daily) => { daily.monthPulls = 3; state.manualChecks = 1; });
    expect(docs.get(ownerRoot("owner") + "/d27/control")).toEqual({ ...control, manualChecks: 1 });
    expect(await store.readDaily()).toMatchObject({ schema: "garmin-d27-daily/v1", monthPulls: 3 });
  });

  it("stores the added-kinds start once, in its own document, and never moves it", async () => {
    const { db, docs } = memory();
    const store = scheduledSyncStore(db, "owner");
    expect(await store.addedKindsFrom(now)).toBe(now);
    expect(await store.addedKindsFrom(now + 86_400_000)).toBe(now);
    expect([...docs]).toEqual([[ownerRoot("owner") + "/d27/added-kinds",
      { schema: "garmin-d27-added-kinds/v1", fromMs: now }]]);
    docs.set(ownerRoot("owner") + "/d27/added-kinds", { schema: "garmin-d27-added-kinds/v1", fromMs: "soon" });
    await expect(store.addedKindsFrom(now)).rejects.toThrow();
  });
});

describe("private D27 run claims", () => {
  const row: Candidate = { id: "123", type: "trail_running", startMs: now - 50_000 };
  const key = "a".repeat(64);
  const signal = new AbortController().signal;
  function setup(prior?: Partial<Claim>) {
    const { db, docs } = memory();
    const store = scheduledSyncStore(db, "owner");
    if (prior) docs.set(ownerRoot("owner") + "/d27Claims/" + key, { id: row.id, startMs: row.startMs, ...prior });
    const object = { key, sha256: key, generation: "1", bytes: 1 };
    const ports = {
      store, check: vi.fn(async () => {}), reserve: vi.fn(async () => undefined), recorded: vi.fn(async () => false),
      objects: { create: vi.fn(async () => object), find: vi.fn(async () => undefined) },
      acquire: vi.fn(async () => ({ state: "normalized" as const, bytes: Buffer.alloc(1), sha256: key })),
      publish: vi.fn(async () => "published" as const),
    };
    return { docs, store, ports, settle: () => settleRun(key, row, signal, ports) };
  }
  it("retries only eligible old skips once and preserves replacement fields", async () => {
    for (const reason of ["identity_changed", "manual_or_structured", "outdoor_unverified"] as const) {
      const { store } = setup({ state: "skipped", reason });
      expect(await store.retryableSkips(2, 80)).toEqual([{ ...row, type: "" }]);
      await stageRun(store, key, row);
      expect(await store.unfinishedClaims(80)).toEqual([row]);
      await store.changeClaim(key, row, "retryable", { state: "skipped", reason });
      expect(await store.claim(key, row)).toMatchObject({ type: row.type, policy: 2, attempts: 0 });
      expect(await store.retryableSkips(2, 80)).toEqual([]);
      expect(await stageRun(store, key, row)).toEqual({ state: "skipped", reason });
    }
  });
  it.each([{ state: "imported" }, { state: "skipped", reason: "overlaps_workout" }] as const)(
    "does not reset %j", async prior => {
      const { store } = setup(prior);
      await stageRun(store, key, row);
      expect(await store.claim(key, row)).toEqual({ ...prior, id: row.id, startMs: row.startMs });
      await expect(store.retryRecorded(row.id)).rejects.toThrow();
    });
  it("stops decoder retries after three attempts", async () => {
    const { store, ports, settle } = setup();
    await stageRun(store, key, row);
    ports.acquire.mockRejectedValue(new SyncFailure("decoder_unavailable"));
    for (let i = 0; i < 2; i++) await expect(settle()).rejects.toMatchObject({ reason: "decoder_unavailable" });
    expect(await settle()).toMatchObject({ state: "skipped", reason: "attempts_exhausted" });
    expect(await settle()).toMatchObject({ state: "skipped" });
    expect(ports.acquire).toHaveBeenCalledTimes(3);
    expect(await store.claim(key, row)).toMatchObject({ policy: 2, attempts: 3, type: row.type });
  });
  it.each([{ state: "acquiring" }, { state: "awaiting_object", sha256: key }] as const)(
    "recovers interrupted %j under the check lock", async prior => {
      const { store, settle } = setup(prior);
      expect(await settle()).toEqual({ state: "imported" });
      expect(await store.claim(key, row)).toMatchObject({ state: "imported", attempts: 2, policy: 2 });
    });
  it("replays a prepared object after a lost publish reply without another reservation or recorded check", async () => {
    const { store, ports, settle } = setup();
    await stageRun(store, key, row);
    ports.publish.mockRejectedValueOnce(new SyncFailure("pending_settlement"));
    await expect(settle()).rejects.toMatchObject({ reason: "pending_settlement" });
    expect(await store.claim(key, row)).toMatchObject({ state: "prepared", attempts: 1, policy: 2 });
    expect(await settle()).toEqual({ state: "imported" });
    expect(ports.publish).toHaveBeenCalledTimes(2);
    expect(ports.publish.mock.calls[0]).toEqual(ports.publish.mock.calls[1]);
    expect(ports.objects.create).toHaveBeenCalledOnce();
    expect(ports.reserve).toHaveBeenCalledOnce();
    expect(ports.recorded).toHaveBeenCalledOnce();
  });
  it("spends nothing and writes no receipt for already recorded starts, allowing an owner retry", async () => {
    const { store, ports, settle, docs } = setup();
    await stageRun(store, key, row);
    ports.recorded.mockResolvedValueOnce(true);
    expect(await settle()).toEqual({ state: "skipped", reason: "already_recorded" });
    expect(ports.reserve).not.toHaveBeenCalled();
    expect(ports.publish).not.toHaveBeenCalled();
    expect(docs.size).toBe(1);
    await store.retryRecorded(row.id);
    expect(await settle()).toEqual({ state: "imported" });
  });
  it("settles an edited start without changing the claim identity", async () => {
    const { store } = setup({ state: "acquiring" });
    expect(await stageRun(store, key, { ...row, startMs: row.startMs + 1000 })).toMatchObject({ reason: "identity_changed" });
    expect(await store.claim(key, row)).toMatchObject({ state: "skipped", reason: "identity_changed" });
  });
  it("keeps the cursor separate and permits rearming only after completion", async () => {
    const { store, docs } = setup();
    const state = { schema: "garmin-d27-backfill/v1" as const, fromDate: "2026-11-30", throughDate: "2026-12-22",
      nextDate: "2026-11-30", armedMs: now };
    await store.initialize(initialSyncState(now));
    await store.armBackfill(state);
    await expect(store.armBackfill(state)).rejects.toThrow();
    await store.updateBackfill(s => { s.nextDate = null; });
    expect(await store.readBackfill()).toEqual({ ...state, nextDate: null });
    await store.armBackfill(state);
    expect(docs.get(ownerRoot("owner") + "/d27/control")).toEqual(initialSyncState(now));
  });
});
