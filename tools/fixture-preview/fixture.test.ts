import { describe, expect, it } from "vitest";
import {
  collection, db, doc, fixtureWriteAttempts, getDoc, getDocs, limit,
  orderBy, query, runTransaction, setDoc, snapshotEqual, startRecords, stopRecords, Timestamp, where, writeBatch,
} from "./src/fixture/firestore";
import { appleRunIds, fixtureUid, generateRecords, manualActivityId } from "./src/fixture/records";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";

describe("isolated generated data", () => {
  it("contains distinct Apple and manual records and finite sparse sleep", () => {
    const records = generateRecords(new Date(2026, 11, 13, 12));
    const root = `users/${fixtureUid}`;
    expect(records.size).toBeLessThanOrEqual(50);
    expect(records.get(`${root}/halfMarathonRaces/fixture-park-race`)).toMatchObject({
      raceDate: "2026-11-24", isActive: false,
    });
    expect(records.get(`${root}/halfMarathonRaces/fixture-park-race`)).not.toHaveProperty("result");
    expect(records.get(`${root}/halfMarathonRaces/fixture-harbor-race`)).toMatchObject({ isActive: true });
    expect(records.get(`${root}/healthWorkouts/${appleRunIds[0]}`)).toMatchObject({ sourceProvider: "apple" });
    expect(records.get(`${root}/healthWorkouts/${manualActivityId}`)).toMatchObject({ entrySource: "manual" });
    expect(records.get(`${root}/healthMetrics/2026-12-11`)).toMatchObject({ sleep_total_hours: 0 });
    expect(records.get(`${root}/healthMetrics/2026-12-10`)?.sleep_total_hours).toBeUndefined();
  });

  it("gates all database reads on the generated session and its exact namespace", async () => {
    const workouts = collection(db, "users", fixtureUid, "healthWorkouts");
    stopRecords();
    await expect(getDocs(workouts)).rejects.toThrow("unavailable");
    startRecords();
    try {
      await expect(getDocs(collection(db, "users", "some-other-identity", "healthWorkouts"))).rejects.toThrow("unavailable");
      const result = await getDocs(query(workouts, where("isRunLike", "==", true), orderBy("startDate", "desc"), limit(2)));
      expect(result.docs.map((row) => row.id)).toEqual(appleRunIds.slice(0, 2));
      expect((await getDoc(doc(db, "users", fixtureUid, "healthWorkouts", "unknown"))).exists()).toBe(false);
    } finally { stopRecords(); }
    await expect(getDocs(workouts)).rejects.toThrow("unavailable");
  });

  it("returns the same run in a bounded plan window and the full workout list", async () => {
    startRecords();
    try {
      const workouts = collection(db, "users", fixtureUid, "healthWorkouts");
      const all = await getDocs(query(workouts, where("isRunLike", "==", true), orderBy("startDate", "desc")));
      const monday = new Date(String(all.docs[0].data()?.startDate));
      const window = await getDocs(query(workouts, where("isRunLike", "==", true),
        where("startDate", ">=", monday), where("startDate", "<=", Timestamp.fromMillis(+monday + 86400000))));
      expect(window.docs.map(row => row.id)).toEqual([appleRunIds[0]]);
    } finally { stopRecords(); }
  });

  it("compares readback snapshots only within one immutable session and path", async () => {
    const ref = doc(db, "users", fixtureUid, "healthWorkouts", manualActivityId);
    startRecords();
    try {
      const original = await getDoc(ref);
      expect(snapshotEqual(original, await getDoc(ref))).toBe(true);
      expect(snapshotEqual(original, await getDoc(doc(db, "users", fixtureUid, "overrides", manualActivityId)))).toBe(false);
      startRecords();
      expect(snapshotEqual(original, await getDoc(ref))).toBe(false);
    } finally { stopRecords(); }
  });

  it("rejects single, transaction and batch writes and generates fresh state", async () => {
    startRecords();
    const ref = doc(db, "users", fixtureUid, "healthWorkouts", appleRunIds[0]);
    expect((await getDoc(ref)).data()?.distanceMiles).toBe(4);
    await expect(setDoc()).rejects.toThrow("unavailable");
    await expect(runTransaction()).rejects.toThrow("unavailable");
    expect(() => writeBatch().set()).toThrow("unavailable");
    expect(fixtureWriteAttempts()).toBe(3);
    startRecords();
    expect(fixtureWriteAttempts()).toBe(0);
    expect((await getDoc(ref)).data()?.distanceMiles).toBe(4);
    stopRecords();
  });

  it("the synthetic identity fails the real owner verifier even if declared verified", () => {
    expect(isAuthorizedTrainingUser("reviewer@training-web-fixture.invalid", false)).toBe(false);
    expect(isAuthorizedTrainingUser("reviewer@training-web-fixture.invalid", true)).toBe(false);
  });
});
