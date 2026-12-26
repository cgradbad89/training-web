// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { Firestore } from "@google-cloud/firestore";
import { storeDailyHealth } from "../dailyHealthPublication.server";
import { ownerDatabase, ownerProject } from "../routineOwnerAuthority.server";
import { ownerRoot } from "../routineStore.server";
import { initialSyncState } from "../scheduledSync.server";
import { scheduledSyncStore } from "../scheduledSyncStore.server";

const now = Date.parse("2026-12-24T14:07:00Z");
const day = { date: "2026-12-23", steps: 5000, source: "garmin", fetchedAt: "2026-12-24T14:07:00.000Z" };

type Ref = { path: string; collection(name: string): { doc(id: string): Ref }; get(): Promise<{ data(): unknown }> };
function memory() {
  const docs = new Map<string, unknown>();
  const read = (path: string) => ({ data: () => structuredClone(docs.get(path)) });
  const ref = (path: string): Ref => ({ path, get: async () => read(path),
    collection: name => ({ doc: id => ref(path + "/" + name + "/" + id) }) });
  const set = (target: Ref, value: unknown) => { docs.set(target.path, structuredClone(value)); };
  const commit = vi.fn(async (writes: [Ref, unknown][]) => writes.forEach(([target, value]) => set(target, value)));
  const db = {
    databaseId: ownerDatabase, projectId: ownerProject, doc: ref,
    batch: () => {
      const writes: [Ref, unknown][] = [];
      return { set: (target: Ref, value: unknown) => { writes.push([target, value]); }, commit: () => commit(writes) };
    },
    runTransaction: async (work: (tx: unknown) => unknown) => work({ set, create: set, get: async (item: Ref) => read(item.path), getAll: async (...refs: Ref[]) => refs.map(item => read(item.path)) }),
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
