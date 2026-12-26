import { beforeEach, describe, expect, it, vi } from "vitest";
import { zonedWeekFor } from "@/lib/hubWeek";
import { addedKinds, addedWires, kindStart, outdoorWire, storedParent, virtualWire } from "@/lib/garmin/__tests__/addedKindFixtures";
import { firestoreTraining265Reader } from "@/lib/training265/firestoreReader";
import { deriveTrainingWeek } from "@/lib/hubTrainingWeek";

/**
 * A recording fake of the Admin Firestore surface the reader may touch. Any
 * write-shaped method (set/update/delete/create/batch/runTransaction/
 * bulkWriter) throws, so the test also proves the adapter is read-only.
 */
const h = vi.hoisted(() => {
  const calls: string[] = [];
  const state = {
    workoutDocs: [] as { id: string; data: Record<string, unknown> }[],
    planDocs: [] as { id: string; data: Record<string, unknown> }[],
    raceDocs: [] as { id: string; data: Record<string, unknown> }[],
    raceSelect: [] as unknown[],
    workoutSelect: [] as unknown[],
    overrideDocs: {} as Record<string, Record<string, unknown>>,
    failWith: null as unknown,
    workoutWhere: [] as unknown[][],
    uidPaths: [] as string[],
    getAllIds: [] as string[],
  };
  const forbidden = (name: string) => () => {
    throw new Error(`write-shaped call: ${name}`);
  };
  const writeGuards = Object.fromEntries(
    ["set", "update", "delete", "create", "batch", "runTransaction", "bulkWriter"].map((n) => [n, forbidden(n)])
  );
  function snapshot(docs: { id: string; data: Record<string, unknown> }[]) {
    return { docs: docs.map((d) => ({ id: d.id, data: () => d.data })) };
  }
  function query(kind: "workouts" | "plans" | "races") {
    const q: Record<string, unknown> = {
      ...writeGuards,
      where: (...args: unknown[]) => { calls.push(`${kind}.where`); if (kind === "workouts") state.workoutWhere.push(args); return q; },
      orderBy: () => { calls.push(`${kind}.orderBy`); return q; },
      select: (...fields: unknown[]) => { calls.push(`${kind}.select`); if (kind === "races") state.raceSelect = fields; if (kind === "workouts") state.workoutSelect = fields; return q; },
      limit: () => { calls.push(`${kind}.limit`); return q; },
      get: async () => {
        calls.push(`${kind}.get`);
        if (state.failWith) throw state.failWith;
        return snapshot(kind === "workouts" ? state.workoutDocs : kind === "plans" ? state.planDocs : state.raceDocs);
      },
    };
    return q;
  }
  const db = {
    ...writeGuards,
    collection: (name: string) => {
      calls.push(`db.collection(${name})`);
      return {
        doc: (uid: string) => {
          state.uidPaths.push(uid);
          return {
            ...writeGuards,
            collection: (sub: string) => {
              if (sub === "healthWorkouts") return query("workouts");
              if (sub === "plans") return query("plans");
              if (sub === "halfMarathonRaces") return query("races");
              return { doc: (id: string) => ({ __override: id }) };
            },
          };
        },
      };
    },
    getAll: async (...refs: { __override: string }[]) => {
      calls.push("db.getAll");
      state.getAllIds = refs.map((r) => r.__override);
      return refs.map((r) => ({
        id: r.__override,
        exists: r.__override in state.overrideDocs,
        data: () => state.overrideDocs[r.__override],
      }));
    },
  };
  return { calls, state, db };
});

vi.mock("@/lib/firebaseAdmin", () => ({ getFirestore: () => h.db }));

import { HUB_WORKOUT_LIMIT, HubReadError, readHubWeek } from "@/lib/hubAdminReader";

const week = zonedWeekFor(new Date("2026-11-11T17:00:00.000Z"));

function workoutDoc(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    data: {
      workoutId: id,
      startDate: new Date("2026-11-10T15:00:00.000Z"),
      endDate: new Date("2026-11-10T15:30:00.000Z"),
      durationSeconds: 1800,
      isRunLike: true,
      distanceMiles: 3,
      displayType: "Run",
      activityType: "running",
      ...extra,
    },
  };
}

beforeEach(() => {
  h.calls.length = 0;
  h.state.workoutDocs = [];
  h.state.planDocs = [];
  h.state.raceDocs = [];
  h.state.raceSelect = [];
  h.state.overrideDocs = {};
  h.state.failWith = null;
  h.state.workoutWhere = [];
  h.state.uidPaths = [];
  h.state.getAllIds = [];
});

describe("readHubWeek", () => {
  it("reads only the verified uid's week window, overrides by id, and every plan — read calls only", async () => {
    h.state.workoutDocs = [workoutDoc("w1"), workoutDoc("w2", { isRunLike: false, displayType: "Strength" })];
    h.state.planDocs = [
      { id: "p1", data: { planType: "running", startDate: "2026-11-02", weeks: [], isActive: true } },
      { id: "p2", data: { planType: "workout", startDate: "2026-11-02", weeks: [], status: "active" } },
    ];
    h.state.overrideDocs = { w2: { workoutId: "w2", isExcluded: true } };

    const read = await readHubWeek("the-uid", week);

    expect(h.state.uidPaths).toEqual(["the-uid"]);
    expect(h.state.workoutWhere).toEqual([
      ["startDate", ">=", week.startInstant],
      ["startDate", "<", week.endExclusiveInstant],
    ]);
    expect(h.state.getAllIds.sort()).toEqual(["w1", "w2"]);
    expect(read.counts).toEqual({ workouts: 2, overrides: 1, plans: 2 });
    expect(read.workouts.map((w) => w.workoutId).sort()).toEqual(["w1", "w2"]);
    expect(Object.keys(read.overrides)).toEqual(["w2"]);
    // Legacy plan (no status, isActive true) is normalized exactly like fetchPlans.
    expect(read.plans.map((p) => [p.id, p.status])).toEqual([["p1", "active"], ["p2", "active"]]);
    expect(read.stagesMs.workouts).toBeGreaterThanOrEqual(0);
    // Only read-shaped calls were made (write methods throw in the fake).
    expect(h.calls.every((c) => /collection|where|orderBy|select|limit|get|getAll/.test(c))).toBe(true);
  });

  it("reads the uid's races with only the five countdown fields, normalized like fetchRaces", async () => {
    h.state.raceDocs = [
      { id: "r1", data: { name: "Half", raceDate: "2027-03-21", raceDistance: "halfMarathon", isActive: true } },
    ];
    const read = await readHubWeek("the-uid", week);
    expect(h.state.raceSelect).toEqual(["name", "raceDate", "raceDistance", "customDistanceMiles", "isActive"]);
    expect(read.races.map((r) => [r.id, r.name, r.raceDate, r.isActive])).toEqual([["r1", "Half", "2027-03-21", true]]);
    // Additive: the existing counts shape (and its timing log) is unchanged.
    expect(read.counts).toEqual({ workouts: 0, overrides: 0, plans: 0 });
    expect(h.calls.every((c) => /collection|where|orderBy|select|limit|get|getAll/.test(c))).toBe(true);
  });

  it("skips the override read when the week has no workouts", async () => {
    const read = await readHubWeek("u", week);
    expect(read.counts).toEqual({ workouts: 0, overrides: 0, plans: 0 });
    expect(h.calls).not.toContain("db.getAll");
  });

  it("maps permission-denied (gRPC 7 and string codes) to reason 'permission'", async () => {
    for (const code of [7, "permission-denied"]) {
      h.state.failWith = Object.assign(new Error("7 PERMISSION_DENIED: missing or insufficient permissions"), { code });
      await expect(readHubWeek("u", week)).rejects.toMatchObject({ name: "HubReadError", reason: "permission" });
    }
  });

  it("maps every other failure to reason 'upstream' without keeping the message", async () => {
    h.state.failWith = Object.assign(new Error("14 UNAVAILABLE users/the-uid/healthWorkouts"), { code: 14 });
    const error = await readHubWeek("u", week).catch((e) => e);
    expect(error).toBeInstanceOf(HubReadError);
    expect(error.reason).toBe("upstream");
    expect(error.message).toBe("upstream");
  });

  it("refuses to silently truncate: an over-limit week is 'upstream'", async () => {
    h.state.workoutDocs = Array.from({ length: HUB_WORKOUT_LIMIT + 1 }, (_, i) => workoutDoc(`w${i}`));
    await expect(readHubWeek("u", week)).rejects.toMatchObject({ reason: "upstream" });
  });
});

describe("published Garmin records", () => {
  const wires = [outdoorWire, virtualWire, ...addedKinds.map(kind => addedWires[kind])];
  // Firestore returns only the selected fields, so a field left out of the query is missing here too.
  const selected = (fields: readonly unknown[]) => wires.map(wire => ({
    id: wire.workoutId, data: Object.fromEntries(Object.entries(storedParent(wire)).filter(([key]) => fields.includes(key))),
  }));

  it("reads every kind into the Hub week and counts only runs as miles", async () => {
    await readHubWeek("the-uid", week);
    h.state.workoutDocs = selected(h.state.workoutSelect);
    const read = await readHubWeek("the-uid", zonedWeekFor(new Date(kindStart)));
    expect(read.workouts.map(row => [row.activityType, row.isRunLike])).toEqual([
      ["running", true], ["treadmill_running", true], ["treadmill_running", true], ["traditional_strength_training", false], ["pilates", false],
    ]);
    const { data } = deriveTrainingWeek({ ...read, now: new Date(kindStart), timeZone: "America/New_York" });
    expect(data.totals).toMatchObject({ miles: 9, workouts: 2 });
  });

  it("gives Training 265 the outdoor, virtual and treadmill runs only", async () => {
    let fields: unknown[] = [];
    const query = {
      orderBy: () => query, limit: () => query, select: (...names: unknown[]) => { fields = names; return query; },
    };
    const tx = {
      get: async () => ({ docs: selected(fields).map(({ id, data }) => ({ id, data: () => data })) }),
      getAll: async (...refs: unknown[]) => refs.slice(0, -1).map(() => ({ exists: false })),
    };
    const db = {
      collection: () => ({ doc: () => ({ collection: () => ({ ...query, doc: (id: string) => ({ id }) }) }) }),
      runTransaction: (run: (t: typeof tx) => unknown) => run(tx),
    };
    const reader = firestoreTraining265Reader(db as unknown as Parameters<typeof firestoreTraining265Reader>[0]);
    const { workouts } = await reader.readMatchingInputs("the-uid", new AbortController().signal);
    expect(workouts.map(row => row.workoutId)).toEqual([outdoorWire.workoutId, virtualWire.workoutId, addedWires.treadmill_run.workoutId]);
    for (const row of workouts) expect(row).toMatchObject({ distanceMiles: 3, durationSeconds: 1800, avgPaceSecPerMile: 600 });
  });
});
