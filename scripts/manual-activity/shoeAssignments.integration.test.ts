/** @vitest-environment node */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import {
  connectFirestoreEmulator, doc, getDocFromServer, initializeFirestore,
  setDoc, terminate, Timestamp, type Firestore,
} from "firebase/firestore";
import type { ShoeAutoAssignRule } from "@/types/shoe";

const uid = "shoe-rule-owner";
const h = vi.hoisted(() => ({ db: null as Firestore | null }));
vi.mock("@/lib/firebase", () => ({ get db() { return h.db; } }));

import { fetchHealthWorkouts } from "@/services/healthWorkouts";
import {
  changeShoeRule, persistNewShoeAssignments, saveManualAssignments, saveShoeRule,
  subscribeShoes, type ShoeAssignmentData,
} from "@/services/shoes";
import { resolvePersistedShoeAssignments } from "@/utils/shoeAutoAssign";
import { totalShoeMileage } from "@/utils/shoeMileage";

const path = `users/${uid}`;
const key = { shoeId: "brooks", ruleId: "ghost-16" };
const draft: ShoeAutoAssignRule = {
  id: key.ruleId, shoeId: key.shoeId, scope: "any", isEnabled: true,
  minDistance: 0, maxDistance: 9.9, startDate: "2026-03-06", endDate: "2026-11-27",
  timeZone: "America/New_York",
};
const shoe = { id: key.shoeId, name: "Ghost 16", brand: "Brooks", model: "Ghost 16", isRetired: false, startMileageOffset: 0, addedAt: "2026-03-06" };
const projectId = "demo-training-manual-activity";
let app: FirebaseApp;
let db: Firestore;

function ref(relativePath: string) { return doc(db, `${path}/${relativePath}`); }
async function raw(relativePath: string) { return (await getDocFromServer(ref(relativePath))).data(); }
function workout(id: string, instant: string, miles: number, running = true, syncedAt = "2026-11-27T18:00:00Z") {
  return setDoc(ref(`healthWorkouts/${id}`), {
    workoutId: id, startDate: Timestamp.fromDate(new Date(instant)),
    syncedAt: Timestamp.fromDate(new Date(syncedAt)), isRunLike: running,
    displayType: running ? "Run" : "Walk", durationSeconds: 1800, distanceMiles: miles,
  });
}
async function processWorkouts() {
  return persistNewShoeAssignments(uid, [key.shoeId], { workouts: await fetchHealthWorkouts(uid), overrides: {} });
}

describe.skipIf(process.env.MANUAL_ACTIVITY_EMULATOR !== "1")("shoe rules through Firestore", () => {
  beforeAll(() => {
    expect(process.env.FIRESTORE_EMULATOR_HOST).toBe("127.0.0.1:8188");
    app = initializeApp({ projectId, apiKey: "demo" }, "shoe-rule");
    db = initializeFirestore(app, {});
    connectFirestoreEmulator(db, "127.0.0.1", 8188, { mockUserToken: { sub: uid, user_id: uid } });
    h.db = db;
  });

  afterAll(async () => {
    if (db) await terminate(db);
    if (app) await deleteApp(app);
  });

  it("persists boundaries and mileage, keeps and removes with provenance, and supports both reactivation choices", async () => {
    await setDoc(ref(`shoes/${key.shoeId}`), { ...shoe, autoAssignRules: [] });
    await Promise.all([
      workout("march5", "2026-03-06T04:59:59Z", 5),
      workout("march6", "2026-03-06T05:00:00Z", 9.9),
      workout("nov27", "2026-11-28T04:59:59Z", 4),
      workout("nov28", "2026-11-28T05:00:00Z", 5),
      workout("ten", "2026-10-12T17:00:00Z", 10),
      workout("walk", "2026-10-13T17:00:00Z", 4, false),
      workout("manual", "2026-10-14T17:00:00Z", 5),
      workout("no-shoe", "2026-10-15T17:00:00Z", 3),
      workout("other-rule", "2026-09-23T19:00:00Z", 4),
    ]);
    await saveManualAssignments(uid, { manual: "other-shoe", "no-shoe": null });
    const other = { shoeId: key.shoeId, ruleId: "different" };
    await setDoc(ref("shoeAssignments/automatic"), { assignments: { "other-rule": other } });

    await expect(saveShoeRule(uid, { ...draft, endDate: "2026-03-05" }, false)).rejects.toThrow("on or before");
    expect((await raw(`shoes/${key.shoeId}`))?.autoAssignRules).toEqual([]);
    await saveShoeRule(uid, draft, false);
    expect((await raw(`shoes/${key.shoeId}`))?.autoAssignRules).toEqual([expect.objectContaining(draft)]);
    const applied = await changeShoeRule(uid, key, "apply");
    expect(applied.count).toBe(2);
    expect(applied.conflicts.map((conflict) => conflict.workoutId).sort()).toEqual(["manual", "no-shoe"]);
    expect(await changeShoeRule(uid, key, "apply")).toMatchObject({ count: 0 });

    const assigned = (await raw("shoeAssignments/automatic"))?.assignments;
    expect(assigned).toEqual({ "other-rule": other, march6: key, nov27: key });
    await changeShoeRule(uid, key, "keep");
    expect((await raw("shoeAssignments/automatic"))?.assignments).toEqual(assigned);
    const reprocessed = new Date(Date.now() - 1000).toISOString();
    await workout("while-disabled", "2026-10-21T18:00:00Z", 6, true, reprocessed);
    expect(await processWorkouts()).toMatchObject({ count: 0 });

    await changeShoeRule(uid, key, "future");
    expect((await raw("shoeAssignments/automatic"))?.assignments).toEqual(assigned);
    expect(await processWorkouts()).toMatchObject({ count: 0 });
    await workout("future-processed", "2026-11-20T18:00:00Z", 5, true, new Date(Date.now() + 1000).toISOString());
    expect(await processWorkouts()).toMatchObject({ count: 1 });
    await changeShoeRule(uid, key, "remove");
    expect((await raw("shoeAssignments/automatic"))?.assignments).toEqual({ "other-rule": other });
    expect(await raw("shoeAssignments/manual")).toEqual({ manual: "other-shoe", "no-shoe": null });
    expect(await processWorkouts()).toMatchObject({ count: 0 });

    await changeShoeRule(uid, key, "retroactive");
    expect(await changeShoeRule(uid, key, "apply")).toMatchObject({ count: 0 });
    const published = await new Promise<ShoeAssignmentData>((resolve, reject) => {
      const stop = subscribeShoes(uid, () => {}, (data) => { stop(); resolve(data); }, reject);
    });
    const merged = resolvePersistedShoeAssignments(published.automatic.assignments ?? {}, published.manual);
    expect(merged).toMatchObject({ "other-rule": key.shoeId, march6: key.shoeId, nov27: key.shoeId, manual: "other-shoe", "no-shoe": null });
    expect(totalShoeMileage(shoe, await fetchHealthWorkouts(uid), merged)).toBeCloseTo(28.9, 6);

    await saveShoeRule(uid, { ...draft, startDate: "2026-11-26", endDate: undefined }, true);
    const [edited] = (await raw(`shoes/${key.shoeId}`))?.autoAssignRules ?? [];
    expect(edited.startDate).toBe("2026-11-26");
    expect(edited).not.toHaveProperty("endDate");
    await workout("new-before-range", "2026-11-25T18:00:00Z", 4, true, new Date(Date.now() + 1000).toISOString());
    await workout("new-in-range", "2026-11-29T18:00:00Z", 4, true, new Date(Date.now() + 1000).toISOString());
    expect(await processWorkouts()).toMatchObject({ count: 1 });
    expect((await raw("shoeAssignments/automatic"))?.assignments).toMatchObject({ "new-in-range": key, march6: key });
    expect((await raw("shoeAssignments/automatic"))?.assignments).not.toHaveProperty("new-before-range");
  }, 20_000);
});
