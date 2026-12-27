// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { Firestore } from "@google-cloud/firestore";
import { storeDailyHealth } from "../dailyHealthPublication.server";
import { ownerDatabase, ownerProject } from "../routineOwnerAuthority.server";
import { ownerRoot } from "../routineStore.server";
import { createGarminSync, initialSyncState, ineligible, SyncFailure, type Candidate } from "../scheduledSync.server";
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
  it("retries an unverified historical recording and keeps the final refusal visible", async () => {
    const { store, ports } = setup();
    const activity = { ...row, type: "pilates", backfillDate: "2026-12-24" };
    await stageRun(store, key, activity);
    const retry = () => settleRun(key, activity, signal, { ...ports,
      acquire: async () => ({ state: "skipped", reason: "recording_unverified" }) });
    for (let i = 0; i < 2; i++) {
      expect(await retry()).toMatchObject({ state: "deferred" });
      expect(await store.unfinishedClaims(80)).toEqual([activity]);
    }
    expect(await retry()).toEqual({ state: "skipped", reason: "recording_unverified" });
    expect(await store.waitingCount()).toBe(0);
    expect(ports.publish).not.toHaveBeenCalled();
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

describe("armed strength and Pilates claims", () => {
  const fromDate = "2026-11-30", throughDate = "2026-12-06";
  const floor = Date.parse(fromDate + "T05:00:00Z");
  const strength = { type: "strength_training", id: "101", startMs: floor };
  const pilates = { type: "pilates", id: "102", startMs: Date.parse("2026-12-07T04:59:59Z") };
  const key = (row: Candidate) => row.id.padStart(64, "0");

  async function setup(first: Candidate[], options: {
    last?: string; recent?: Candidate[]; second?: Candidate[]; used?: number; added?: boolean;
  } = {}) {
    const { db } = memory();
    const store = scheduledSyncStore(db, "owner");
    await store.initialize({ ...initialSyncState(now), paused: false, hourly: true, firstSettled: true,
      routineFromMs: now - 1000, dayAcquisitions: options.used ?? 0 });
    await store.armBackfill({ schema: "garmin-d27-backfill/v1", fromDate, throughDate: options.last ?? throughDate,
      nextDate: fromDate, armedMs: now });
    let clock = now;
    const acquired: Candidate[] = [];
    const broken = new Set<string>(), covered = new Set<number>();
    const run = createGarminSync({
      store, now: () => clock, addedKindsFrom: async () => options.added === false ? undefined : now,
      runQueue: { ...store, stage: rows => Promise.all(rows.map(row => stageRun(store, key(row), row))) },
      discover: async from => from === fromDate ? first : from === "2026-12-07" ? options.second ?? [] : options.recent ?? [],
      pullHealth: async () => [],
      settle: async (row, reserve, signal, check, queued) => {
        if (!queued || ineligible(row, { allRuns: true, addedFromMs: now })) throw Error("ineligible");
        return settleRun(key(row), row, signal, {
          store, reserve, check, recorded: async ms => covered.has(ms),
          objects: { create: async () => ({ key: key(row), sha256: key(row), bytes: 1, generation: "1" }),
            find: async () => undefined },
          acquire: async () => {
            acquired.push(row);
            if (broken.has(row.id)) throw new SyncFailure("decoder_unavailable");
            return { state: "normalized", bytes: Buffer.alloc(1), sha256: key(row) };
          },
          publish: async () => "published",
        });
      },
    });
    return { store, acquired, broken, covered, check: async () => {
      const result = await run("scheduled", new AbortController().signal);
      clock += 86_400_000;
      return result;
    } };
  }

  it("admits both Eastern endpoints before cutoff and activation, excluding other dates and sports", async () => {
    const h = await setup([strength, pilates, { ...strength, id: "103", startMs: floor - 1 },
      { ...pilates, id: "104", startMs: pilates.startMs + 1000 },
      ...["motorcycling", "hiking", "walking"].map((type, i) => ({ ...strength, id: String(200 + i), type }))]);
    expect((await h.check()).importedActivityIds).toEqual(["101", "102"]);
    expect(h.acquired).toEqual([{ ...strength, backfillDate: fromDate }, { ...pilates, backfillDate: throughDate }]);
    expect(await h.store.waitingCount()).toBe(0);
  });
  it.each(["cycling", "hiit"])("stages %s once on a historical date even if observed recently", async type => {
    const row = { ...strength, type };
    const h = await setup([row], { recent: [row] });
    expect((await h.check()).importedActivityIds).toEqual([row.id]);
    expect(h.acquired).toEqual([{ ...row, backfillDate: fromDate }]);
    expect(await h.store.waitingCount()).toBe(0);
    const off = await setup([row], { added: false });
    expect((await off.check()).importedActivityIds).toEqual([]);
    expect(off.acquired).toEqual([]);
  });

  it("keeps the date and switch gates at acquisition even on a retry", async () => {
    const marked = { ...strength, backfillDate: fromDate };
    expect(ineligible(marked, { allRuns: false, addedFromMs: now })).toBe("before_cutoff");
    expect(ineligible(marked, { allRuns: true })).toBe("before_cutoff");
    expect(ineligible({ ...marked, backfillDate: throughDate }, { allRuns: true, addedFromMs: now })).toBe("before_cutoff");
    const h = await setup([strength, pilates], { added: false });
    expect((await h.check()).importedActivityIds).toEqual([]);
    expect(await h.store.waitingCount()).toBe(0);
  });
  it("keeps ordinary activation rules outside an armed range and stages an overlapping listing once", async () => {
    const current = { ...strength, startMs: now - 86_400_000 };
    const h = await setup([strength], { recent: [strength, { ...current, id: "200" }] });
    expect(await h.check()).toMatchObject({ importedActivityIds: ["101"], issues: [{ id: "200", reason: "before_activation" }] });
  });
  it("resumes capped imports after the cursor is null, even after the owner arms other dates", async () => {
    const h = await setup([strength, pilates], { used: 6 });
    expect((await h.check()).issues.map(i => i.reason)).toEqual(["acquisition_limit", "acquisition_limit"]);
    expect((await h.store.readBackfill())?.nextDate).toBeNull();
    expect(await h.store.waitingCount()).toBe(2);
    await h.store.armBackfill({ schema: "garmin-d27-backfill/v1", fromDate: "2026-12-07", throughDate: "2026-12-08",
      nextDate: "2026-12-07", armedMs: now + 100 });
    expect((await h.check()).importedActivityIds).toEqual(["101", "102"]);
    expect(await h.store.waitingCount()).toBe(0);
  });
  it("leaves all six slots for runs even when other activities are listed first", async () => {
    const runs = Array.from({ length: 6 }, (_, i) => ({ type: "running", id: String(200 + i), startMs: floor + 3600_000 * (i + 1) }));
    const h = await setup([strength, ...runs.slice(1)], { recent: [runs[0]] });
    expect((await h.check()).importedActivityIds).toEqual(runs.map(r => r.id));
    expect(await h.store.unfinishedClaims(80)).toEqual([{ ...strength, backfillDate: fromDate }]);
    expect((await h.check()).importedActivityIds).toEqual(["101"]);
  });
  it("continues into the next window and records an exhausted acquisition permanently", async () => {
    const run = { type: "running", id: "333", startMs: pilates.startMs + 3600_000 };
    const h = await setup([strength], { last: "2026-12-11", second: [run, { ...pilates, startMs: run.startMs + 3600_000 }] });
    h.broken.add(strength.id);
    expect((await h.check()).issues[0].reason).toBe("decoder_unavailable");
    expect((await h.store.readBackfill())?.nextDate).toBe("2026-12-07");
    expect((await h.check()).importedActivityIds).toEqual(["333", "102"]);
    expect((await h.store.readBackfill())?.nextDate).toBeNull();
    expect((await h.check()).issues[0].reason).toBe("attempts_exhausted");
    expect(await h.store.claim(key(strength), strength)).toMatchObject({ state: "skipped", attempts: 3, reason: "attempts_exhausted" });
    expect(await h.store.waitingCount()).toBe(0);
  });
  it("refuses an Apple-covered start before spending a slot and preserves the authorized date on an owner retry", async () => {
    const h = await setup([pilates]);
    h.covered.add(pilates.startMs);
    expect((await h.check()).issues[0].reason).toBe("already_recorded");
    expect(h.acquired).toEqual([]);
    expect((await h.store.read()).dayAcquisitions).toBe(0);
    await h.store.retryRecorded(pilates.id);
    expect(await h.store.unfinishedClaims(80)).toEqual([{ ...pilates, backfillDate: throughDate }]);
  });
  it("retains prepared objects when an ordinary claim becomes eligible for historical retry", async () => {
    const h = await setup([strength]);
    const object = { key: key(strength), sha256: key(strength), generation: "1", bytes: 1 };
    await h.store.changeClaim(key(strength), strength, undefined, { type: strength.type, state: "prepared", object });
    expect((await h.check()).importedActivityIds).toEqual(["101"]);
    expect(h.acquired).toEqual([]);
  });
  it("caps status at 80 unfinished claims, including ordinary claims outside the historical queue", async () => {
    const { db, docs } = memory();
    for (let i = 0; i < 81; i++) docs.set(ownerRoot("owner") + "/d27Claims/" + i, {
      ...pilates, id: String(400 + i), state: "retryable",
    });
    expect(await scheduledSyncStore(db, "owner").waitingCount()).toBe(80);
  });
});

it("accepts original and extended checkpoints while rejecting malformed and unknown keys", async () => {
  const {db,docs} = memory();
  const store = scheduledSyncStore(db,"owner");
  const path = ownerRoot("owner") + "/d27/daily";
  const prior = {...await store.readDaily(),day:"2026-12-24"};
  docs.set(path,prior);
  expect(await store.readDaily()).toEqual(prior);
  const current = {...prior,fieldsVersion:2,backfilledThrough:"2026-12-23"};
  docs.set(path,current);
  expect(await store.readDaily()).toEqual(current);
  for (const update of [{extra:1},{fieldsVersion:3},{backfilledThrough:"2026-12-35"},{backfilledThrough:"2026-11-29"}]) {
    docs.set(path,{...current,...update});
    await expect(store.readDaily()).rejects.toThrow();
  }
});
