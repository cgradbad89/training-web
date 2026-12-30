import { beforeEach, describe, expect, it, vi } from "vitest";
import { type WorkoutOverride } from "@/types/workoutOverride";

const store = vi.hoisted(() => ({
  data: null as (WorkoutOverride & { ownerNote?: string }) | null,
  revision: 0,
  holdRead: null as Promise<void> | null,
  failure: null as Error | null,
  getDocsFromServer: vi.fn(),
  getDocs: vi.fn(),
}));

vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  doc: (_db: unknown, path: string) => path,
  collection: (_db: unknown, path: string) => path,
  getDocs: store.getDocs,
  getDocsFromServer: store.getDocsFromServer,
  runTransaction: async (_db: unknown, apply: (tx: unknown) => Promise<WorkoutOverride | null>) => {
    for (;;) {
      const revision = store.revision;
      let change = store.data;
      const result = await apply({
        get: async () => {
          const observed = store.data;
          const pending = store.holdRead;
          store.holdRead = null;
          if (pending) await pending;
          return { exists: () => !!observed, data: () => observed };
        },
        set: (_path: string, next: WorkoutOverride) => { change = next; },
        delete: () => { change = null; },
      });
      if (store.failure) throw store.failure;
      if (revision !== store.revision) continue;
      store.data = change;
      store.revision++;
      return result;
    }
  },
}));

import {
  excludeWorkout, fetchAllOverrides, resetOverrideFields, restoreWorkout, saveOverrideFields,
} from "@/services/workoutOverrides";

const uid = "synthetic-owner";
const id = "synthetic-run";

function holdNextRead() {
  let resume!: () => void;
  store.holdRead = new Promise<void>((resolve) => { resume = resolve; });
  return resume;
}

beforeEach(() => {
  store.data = null;
  store.revision = 0;
  store.holdRead = null;
  store.failure = null;
  vi.clearAllMocks();
});

describe("workout override intent transactions", () => {
  it("preserves an edit committed while exclusion holds an earlier read", async () => {
    const resume = holdNextRead();
    const exclusion = excludeWorkout(uid, id);
    await saveOverrideFields(uid, id, { distanceMilesOverride: 6 });
    resume();
    await expect(exclusion).resolves.toMatchObject({ isExcluded: true, distanceMilesOverride: 6 });
  });

  it("preserves an exclusion and other field edits when the held edit retries", async () => {
    await saveOverrideFields(uid, id, { distanceMilesOverride: 6, runTypeOverride: "Treadmill Run" });
    const resume = holdNextRead();
    const edit = saveOverrideFields(uid, id, { durationSecondsOverride: 1300 });
    await excludeWorkout(uid, id);
    await saveOverrideFields(uid, id, { distanceMilesOverride: null });
    resume();
    await expect(edit).resolves.toMatchObject({
      isExcluded: true, durationSecondsOverride: 1300, distanceMilesOverride: null, runTypeOverride: "Treadmill Run",
    });
  });

  it("restores an exclusion without deleting a concurrent owner edit or unknown owner fields", async () => {
    store.data = { ...await excludeWorkout(uid, id), ownerNote: "Synthetic note" };
    const resume = holdNextRead();
    const restoration = restoreWorkout(uid, id);
    await saveOverrideFields(uid, id, { distanceMilesOverride: 5 });
    resume();
    await expect(restoration).resolves.toMatchObject({
      isExcluded: false, distanceMilesOverride: 5, ownerNote: "Synthetic note",
    });
  });

  it("keeps the committed exclusion when a reset write fails", async () => {
    const before = await excludeWorkout(uid, id);
    store.failure = new Error("Synthetic rejection");
    await expect(resetOverrideFields(uid, id)).rejects.toThrow("Synthetic rejection");
    expect(store.data).toEqual(before);
  });

  it("never replaces a failed authoritative read with a cache-only empty result", async () => {
    store.getDocs.mockResolvedValue({ docs: [] });
    store.getDocsFromServer.mockRejectedValue(new Error("Synthetic offline read"));
    await expect(fetchAllOverrides(uid)).rejects.toThrow("Synthetic offline read");
    expect(store.getDocs).not.toHaveBeenCalled();
  });
  it.each(["fromCache", "hasPendingWrites"])("rejects %s results from the authoritative reader", async flag => {
    store.getDocsFromServer.mockResolvedValue({ docs: [], metadata: { [flag]: true } });
    await expect(fetchAllOverrides(uid)).rejects.toThrow("not confirmed");
  });

});
