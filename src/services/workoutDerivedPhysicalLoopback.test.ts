// @vitest-environment node
import { it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { Firestore } from "@google-cloud/firestore";
import { derivedStorage } from "./workoutDerivedFirestore.server";
import { calculateCache } from "./workoutDerivedCalculations.server";
import { derivedService, type DerivedIntent } from "./workoutDerived.server";

it.skipIf(process.env.TW_GARMIN_LOOPBACK_E2E !== "1")(
  "derived emulator persists once, rechecks settings and never recreates a missing workout",
  async () => {
    const host = process.env.FIRESTORE_EMULATOR_HOST;
    expect(host).toBe("127.0.0.1:18743");
    const db = new Firestore({ projectId: "demo-garmin-retirement", databaseId: "(default)", host, ssl: false });
    try {
      const storage = derivedStorage(db, () => true),
        uid = "fixture-derived",
        id = "native";
      const ref = db.doc("users/" + uid + "/healthWorkouts/" + id);
      await ref.create({ durationSeconds: 1200, avgHeartRate: 150, activityType: "running", preserved: true });
      const load = (requestId: string, expected: string | null) =>
        derivedService(storage)(
          uid,
          { requestId, expected, workoutId: id, action: "trainingLoad", data: {} },
          new AbortController().signal,
        );
      const key = randomUUID();
      const stale = (await load(key, null)).revision!;
      await db.doc("users/" + uid + "/settings/prefs").create({ maxHeartRate: 180 });
      await expect(load(key, stale)).rejects.toThrow();
      const revision = (await load(key, null)).revision!;
      const result = await load(key, revision);
      const saved = await ref.get();
      expect(saved.get("trainingLoadV2")).toBeGreaterThan(0);
      expect(saved.get("preserved")).toBe(true);
      expect(await load(key, revision)).toEqual(result);
      expect((await ref.get()).updateTime!.isEqual(saved.updateTime!)).toBe(true);
      const start = new Date(Date.UTC(2026, 2, 2, 15));
      const batch = db.batch();
      batch.update(ref, {
        distanceMiles: 1,
        durationSeconds: 600,
        avgPaceSecPerMile: 600,
        startDate: start,
        endDate: new Date(+start + 600000),
        syncedAt: start,
        isRunLike: true,
        hasRoute: true,
        routePointCount: 61,
        routeComplete: true,
      });
      for (let i = 0; i <= 60; i++)
        batch.create(ref.collection("route").doc(String(i)), {
          index: i,
          lat: 38 + (i * 0.01448) / 60,
          lng: -77,
          altitude: 12,
          hr: 145,
          speed: 2.68,
          timestamp: new Date(+start + i * 10000),
        });
      batch.create(ref.collection("mileSplits").doc("ios"), { mile: 1, avgBpm: 145 });
      await batch.commit();
      for (const action of [
        "cluster",
        "overlay",
        "detail",
        "splits",
        "bestEfforts",
        "badges",
        "weather",
        "weatherIfAbsent",
      ] as DerivedIntent[]) {
        const current = (await storage.read(uid, id, action))!;
        const computed = action.startsWith("weather")
          ? {
              weather: {
                tempF: 65,
                feelsLikeF: 62,
                humidity: 42,
                windMph: 9,
                dewPointF: 37,
                conditionText: "clear",
                conditionCode: 0,
                fetchedAt: start.toISOString(),
              },
            }
          : action === "bestEfforts"
            ? {}
            : calculateCache(current, id, action);
        const data = action === "overlay" ? { overlayChartCache: computed.overlayChartCache } : computed;
        const command = { requestId: randomUUID(), workoutId: id, action, data };
        const submit = (expected: string | null) =>
          derivedService(derivedStorage(db, () => true))(
            uid,
            { ...command, expected },
            new AbortController().signal,
          );
        const rev = (await submit(null)).revision!;
        const saved = await submit(rev);
        expect(await submit(rev)).toEqual(saved);
        const row = (await ref.get()).data()!;
        for (const [k, v] of Object.entries(saved.patch!)) if (k !== "splits") expect(row[k]).toEqual(v);
        if (action === "splits")
          expect((await ref.collection("mileSplits").doc("ios").get()).data()).toMatchObject({
            mile: 1,
            avgBpm: 145,
            basisRoutePointCount: 61,
          });
      }
      const replay = randomUUID();
      const captured = await load(replay, null);
      await load(replay, captured.revision!);
      const old = await load(randomUUID(), null);
      await ref.collection("route").doc("5").update({ hr: 138 });
      await expect(load(replay, captured.revision!)).rejects.toThrow();
      await expect(load(randomUUID(), old.revision!)).rejects.toThrow();
      const next = randomUUID(),
        last = await load(next, null);
      await ref.delete();
      await expect(load(next, last.revision!)).rejects.toThrow();
      expect((await ref.get()).exists).toBe(false);
    } finally {
      await db.terminate();
    }
  },
  15000,
);
