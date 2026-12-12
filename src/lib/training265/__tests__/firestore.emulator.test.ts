// @vitest-environment node
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Firestore } from "@google-cloud/firestore";
import { initializeApp, deleteApp } from "firebase/app";
import {
  collection, collectionGroup, connectFirestoreEmulator, deleteDoc, doc,
  getDocFromServer, getDocsFromServer, getFirestore, setDoc, terminate, updateDoc,
} from "firebase/firestore";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchPlanToActual } from "@/utils/planMatching";
import { normalizePlanDocument } from "@/utils/planDocument";
import { selectActiveRunningPlan } from "@/utils/activePlans";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { workoutModelSummary } from "@/utils/workoutModelSummary";
import { firestoreTraining265Reader } from "../firestoreReader";
import { FirestoreTraining265Store, firestoreRateLimiter } from "../firestoreStore";
import { PRIVATE_COLLECTION, PRIVATE_DATABASE } from "../privateSchema";
import { handleTraining265 } from "../http";
import { INSTALLATION_RETENTION_MS, PAIRING_LIFETIME_MS, Training265Pairing } from "../pairing";
import { readTraining265Summary } from "../summary";

const projectId = "demo-training-265";
const host = "127.0.0.1";
const port = 8574;
const now = Date.parse("2026-12-10T16:00:00Z");
const day = 86_400_000;
const secretKeys = new Map([["a", Buffer.alloc(32, 17)], ["b", Buffer.alloc(32, 29)]]);
const owner = "synthetic-watch-owner";
const origin = "https://watch-summary.example.test";

describe.runIf(process.env.FIRESTORE_EMULATOR_HOST === `${host}:${port}` &&
  process.env.TW265_EMULATOR_TESTS === "true")("Training 265 Firestore adapters", () => {
  let first: Firestore;
  let second: Firestore;
  let data: Firestore;
  let instant: number;
  const clock = () => instant;
  const instance = (db: Firestore, active = "a") =>
    new Training265Pairing(new FirestoreTraining265Store(db), { active, keys: secretKeys }, clock);

  beforeAll(() => {
    first = new Firestore({ projectId, databaseId: PRIVATE_DATABASE, ssl: false });
    second = new Firestore({ projectId, databaseId: PRIVATE_DATABASE, ssl: false });
    data = new Firestore({ projectId, ssl: false });
    instant = now;
  });
  afterAll(async () => {
    await Promise.all([first?.terminate(), second?.terminate(), data?.terminate()]);
  });

  it("atomically issues, recovers a lost response after a restart/key rotation, replaces once, and revokes", async () => {
    const a = instance(first);
    const b = instance(second, "b");
    const attempt = await a.createAttempt();
    await expect(b.claim(attempt.attemptId, attempt.claimSecret)).rejects.toMatchObject({ code: "pending_approval" });
    const approvals = await Promise.allSettled([a.approve(owner, attempt.code), b.approve(owner, attempt.code)]);
    expect(approvals.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(approvals.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "already_approved" } });
    const initial = await Promise.all([a.claim(attempt.attemptId, attempt.claimSecret), b.claim(attempt.attemptId, attempt.claimSecret)]);
    expect(initial[0]).toEqual(initial[1]);
    // A fresh SDK client has never seen either the attempt or the response.
    const rebooted = new Firestore({ projectId, databaseId: PRIVATE_DATABASE, ssl: false });
    try {
      expect(await instance(rebooted, "b").claim(attempt.attemptId, attempt.claimSecret)).toEqual(initial[0]);
    } finally {
      await rebooted.terminate();
    }
    const oldBearer = initial[0].credential;
    const [x, y] = await Promise.all([b.createAttempt(), a.createAttempt()]);
    for (const row of [x, y]) await b.approve(owner, row.code, attempt.attemptId);
    const replacements = await Promise.allSettled([
      a.claim(x.attemptId, x.claimSecret), b.claim(y.attemptId, y.claimSecret),
    ]);
    const accepted = replacements.filter((r) => r.status === "fulfilled");
    expect(accepted).toHaveLength(1);
    expect(replacements.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "replacement_conflict" } });
    expect(accepted[0].value.installationLabel).toBe(initial[0].installationLabel);
    expect(await a.authorize(oldBearer)).toBeNull();
    await expect(a.claim(attempt.attemptId, attempt.claimSecret)).rejects.toMatchObject({ code: "replacement_conflict" });
    const nextBearer = accepted[0].value.credential;
    expect(await a.authorize(nextBearer)).toEqual({ uid: owner, installationId: attempt.attemptId });
    await expect(b.revoke("another-synthetic-uid", attempt.attemptId)).rejects.toMatchObject({
      code: "installation_not_found",
    });
    await b.revoke(owner, attempt.attemptId);
    expect(await instance(first).authorize(nextBearer)).toBeNull();
    await expect(a.claim(x.attemptId, x.claimSecret)).rejects.toMatchObject({ code: "replacement_conflict" });
    await expect(a.claim(y.attemptId, y.claimSecret)).rejects.toMatchObject({ code: "replacement_conflict" });

    const state = first.collection(PRIVATE_COLLECTION);
    const stored = JSON.stringify((await state.get()).docs.map((row) => row.data()));
    for (const forbidden of [attempt.code, attempt.claimSecret, oldBearer, nextBearer]) {
      expect(stored).not.toContain(forbidden);
    }

    instant += PAIRING_LIFETIME_MS;
    await expect(b.claim(attempt.attemptId, attempt.claimSecret)).rejects.toMatchObject({ code: "expired_attempt" });
    await expect(b.approve(owner, attempt.code)).rejects.toMatchObject({ code: "expired_code" });
    instant += INSTALLATION_RETENTION_MS;
    expect(await b.list(owner)).toEqual({ installations: [] });
    expect((await state.doc("pairings").get()).get("attempts")).toEqual({});
    expect((await state.doc("installations").get()).get("devices")).toEqual({});
  }, 45_000);

  it("enforces a shared admission window across clients and resets at its deadline", async () => {
    const a = firestoreRateLimiter(first, clock);
    const b = firestoreRateLimiter(second, clock);
    const invoke = () => Promise.all([a("approval", owner), b("approval", owner)]);
    for (let i = 0; i < 3; i++) expect(await invoke()).toEqual([undefined, undefined]);
    expect(await invoke()).toEqual([900, 900]);
    expect(await a("approval", "other-owner")).toBeUndefined();
    instant += 900_000;
    expect(await b("approval", owner)).toBeUndefined();
    const boundaryClock = () => Math.floor(instant / day) * day + 12 * 60 * 60_000;
    const privateRef = first.collection(PRIVATE_COLLECTION).doc("rate-pairing-work");
    await privateRef.set({ windows: {}, day: Math.floor(boundaryClock() / day), dailyCount: 48 });
    expect(await firestoreRateLimiter(second, boundaryClock)("pairing-work")).toBe(12 * 60 * 60);
    expect(await firestoreRateLimiter(second, () => boundaryClock() + day)("pairing-work")).toBeUndefined();
  }, 45_000);

  it.each(["ordinary", owner, "anonymous"])("denies all private operations to the %s client", async (uid) => {
    const app = initializeApp({ projectId, apiKey: "synthetic" }, `tw265-${uid}`);
    const client = getFirestore(app, PRIVATE_DATABASE);
    connectFirestoreEmulator(client, host, port, uid === "anonymous" ? {} : {
      mockUserToken: { sub: uid, email: `${uid}@example.test`, email_verified: true },
    });
    const ref = doc(client, PRIVATE_COLLECTION, "installations");
    try {
      const actions = [
        () => getDocFromServer(ref),
        () => getDocsFromServer(collection(client, PRIVATE_COLLECTION)),
        () => getDocsFromServer(collectionGroup(client, PRIVATE_COLLECTION)),
        () => setDoc(doc(client, PRIVATE_COLLECTION, "synthetic-created"), {}),
        () => updateDoc(ref, { "devices.example": 1 }),
        () => deleteDoc(ref),
      ];
      for (const action of actions) await expect(action()).rejects.toMatchObject({ code: "permission-denied" });
    } finally {
      await terminate(client);
      await deleteApp(app);
    }
  }, 30_000);

  it("matches the full dashboard input with ordered workouts, legacy/override/withdrawal handling and Eastern adjacency", async () => {
    const user = data.collection("users").doc(owner);
    const plan = {
      isActive: true, startDate: "2026-12-07", createdAt: "2026-12-01",
      weeks: [{ weekNumber: 1, entries: [
        { id: "thursday-first", weekIndex: 0, weekday: 4, distanceMiles: 5, workoutType: "easy" },
        { id: "thursday-second", weekIndex: 0, weekday: 4, distanceMiles: 10, workoutType: "tempo" },
        { id: "friday-adjacent", weekIndex: 0, weekday: 5, distanceMiles: 6, workoutType: "easy" },
        { id: "saturday-next", weekIndex: 0, weekday: 6, distanceMiles: 9, workoutType: "long" },
      ] }],
    };
    const workouts = [
      { id: "excluded", time: "2026-12-11T03:00Z", miles: 7 },
      { id: "withdrawn", time: "2026-12-11T02:00Z", miles: 7, publicationStatus: "withdrawn", sourceProvider: "garmin" },
      { id: "manual", time: "2026-12-11T01:00Z", miles: 1, entrySource: "manual" },
      { id: "legacy", time: "2026-12-10T23:00Z", miles: 3 },
      { id: "adjacent", time: "2026-12-10T21:00Z", miles: 6 },
      { id: "ride", time: "2026-12-10T20:00Z", miles: 50, isRunLike: false },
    ];
    const workoutData = workouts.map(({ id, time, miles, ...raw }) => ({ id, data: {
      workoutId: id, startDate: new Date(time), distanceMiles: miles, isRunLike: true, ...raw,
    } }));
    await Promise.all([
      user.collection("plans").doc("a-legacy").set(plan),
      user.collection("plans").doc("z-shadow").set({ ...plan, status: "active", weeks: [] }),
      ...workoutData.map((row) => user.collection("healthWorkouts").doc(row.id).set(row.data)),
      user.collection("workoutOverrides").doc("manual").set({ distanceMilesOverride: 5 }),
      user.collection("workoutOverrides").doc("excluded").set({ isExcluded: true }),
      user.collection("halfMarathonRaces").doc("a-inactive").set({ name: "Not selected", isActive: false, raceDate: "2026-12-13" }),
      user.collection("halfMarathonRaces").doc("b-active").set({ name: "Synthetic race", isActive: true, raceDate: "2027-01-23" }),
      data.collection("users").doc("other").collection("healthWorkouts").doc("other")
        .set({ startDate: new Date("2026-12-11T04:00Z"), isRunLike: true, distanceMiles: 30 }),
    ]);
    const reader = firestoreTraining265Reader(data);
    const signal = new AbortController().signal;
    const canonical = selectActiveRunningPlan([normalizePlanDocument("a-legacy", plan)])!;
    const dashboardWorkouts = selectEffectiveWorkouts(workoutData.filter(({ id }) => id !== "withdrawn")
      .map(({ id, data: row }) => workoutModelSummary(id, row)), {
      excluded: { isExcluded: true }, manual: { distanceMilesOverride: 5 },
    } as Parameters<typeof selectEffectiveWorkouts>[1]);
    const expected = matchPlanToActual(canonical, dashboardWorkouts);
    expect([...expected.values()].map((match) => match?.quality ?? null)).toEqual(["full", "partial", "full", null]);

    const paired = instance(first, "b");
    const attempt = await paired.createAttempt();
    await paired.approve(owner, attempt.code);
    const issued = await paired.claim(attempt.attemptId, attempt.claimSecret);
    const response = await handleTraining265("summary", new Request(origin + "/api/training-265/summary", {
      headers: { Authorization: `Bearer ${issued.credential}` },
    }), {
      pairing: paired, reader, ownerOrigin: origin, verifyOwner: async () => ({ ok: true, uid: owner }),
      rateLimit: firestoreRateLimiter(second, clock), clock: () => now,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      weeklyPlannedMeters: Math.round(30 * 1609.344),
      today: [{ status: "completed" }, { status: "completed_partial" }],
      nextRun: { date: "2026-12-12" }, race: { name: "Synthetic race", date: "2027-01-23" },
    });
    await user.collection("healthWorkouts").doc("direct-garmin").set({
      startDate: new Date("2026-12-10T20:01Z"), sourceProvider: "garmin", isRunLike: true,
    });
    await expect(readTraining265Summary(reader, owner, new Date(now), signal)).rejects.toThrow(/provider-aware/);
  }, 45_000);
  it("applies a shared kill switch and sweeps or revokes safely while disabled", async () => {
    const collection = first.collection(PRIVATE_COLLECTION);
    const control = collection.doc("control");
    const store = new FirestoreTraining265Store(first, true);
    const api = new Training265Pairing(store, { active: "a", keys: secretKeys }, () => Date.now() - 2 * 60 * 60_000);
    expect(await store.isAvailable()).toBe(false);
    await expect(api.createAttempt()).rejects.toThrow(/disabled/);
    await control.set({ enabled: true });
    const attempt = await api.createAttempt();
    await api.approve(owner, attempt.code);
    const issued = await api.claim(attempt.attemptId, attempt.claimSecret);
    expect(await api.authorize(issued.credential)).toEqual({ uid: owner, installationId: attempt.attemptId });
    await second.collection(PRIVATE_COLLECTION).doc("control").set({ enabled: false });
    await expect(api.authorize(issued.credential)).rejects.toThrow(/disabled/);
    await expect(api.claim(attempt.attemptId, attempt.claimSecret)).rejects.toThrow(/disabled/);

    const maintenance = async (action: string) => {
      const command = await promisify(execFile)(process.execPath, [
        "--experimental-transform-types", "tools/training265/maintain.mjs", action, projectId,
      ]);
      expect(JSON.parse(command.stdout)).toMatchObject({ status: "ok" });
    };
    const stale = collection.doc("rate-installations");
    const fresh = collection.doc("rate-approval");
    await Promise.all([
      stale.set({ windows: { global: { count: 1, until: 0 } } }),
      fresh.set({ windows: { global: { count: 1, until: Date.now() + 900_000 } } }),
    ]);
    await maintenance("--sweep");
    expect((await collection.doc("pairings").get()).get("attempts")).not.toHaveProperty(attempt.attemptId);
    expect((await stale.get()).exists).toBe(false);
    expect((await fresh.get()).exists).toBe(true);
    await maintenance("--disable-and-revoke-all");
    expect((await control.get()).get("enabled")).toBe(false);
    expect((await collection.doc("installations").get()).exists).toBe(false);
    expect((await collection.doc("pairings").get()).exists).toBe(false);
    await control.set({ enabled: true });
    await expect(api.claim(attempt.attemptId, attempt.claimSecret)).rejects.toMatchObject({ code: "invalid_claim" });
    expect(await api.authorize(issued.credential)).toBeNull();
    await control.set({ enabled: false });
  }, 45_000);

  it("preserves the top 1,000 cutoff and document ID tie order before filtering", async () => {
    const uid = "synthetic-coverage-owner";
    const work = data.collection("users").doc(uid).collection("healthWorkouts");
    const fillers = Array.from({ length: 998 }, (_, index) => ({
      id: `filler-${index}`, startDate: new Date("2026-12-12T12:00Z"), isRunLike: false,
      ...(index === 0 ? { publicationStatus: "withdrawn" } : {}),
    }));
    const tieTime = new Date("2026-12-10T18:00Z");
    const rows = [...fillers,
      { id: "z-first", startDate: tieTime, isRunLike: true, distanceMiles: 5 },
      { id: "y-second", startDate: tieTime, isRunLike: true, distanceMiles: 1 },
      { id: "a-outside-window", startDate: tieTime, isRunLike: true, distanceMiles: 20 },
    ];
    for (let i = 0; i < rows.length; i += 400) {
      const batch = data.batch();
      for (const { id, ...row } of rows.slice(i, i + 400)) batch.set(work.doc(id), row);
      await batch.commit();
    }
    const adapter = firestoreTraining265Reader(data);
    const { workouts } = await adapter.readMatchingInputs(uid, new AbortController().signal);
    expect(workouts.map((workout) => workout.workoutId)).toEqual(["z-first", "y-second"]);
    const plan = normalizePlanDocument("cutoff", {
      isActive: true, startDate: "2026-12-07", createdAt: "2026-12-01", weeks: [{ weekNumber: 1, entries: [
        { id: "first", weekIndex: 0, weekday: 4, distanceMiles: 5 },
        { id: "second", weekIndex: 0, weekday: 4, distanceMiles: 5 },
        { id: "third", weekIndex: 0, weekday: 4, distanceMiles: 5 },
      ] }],
    });
    const running = selectActiveRunningPlan([plan])!;
    expect([...matchPlanToActual(running, workouts).values()].map((m) => m?.quality ?? null))
      .toEqual(["full", "partial", null]);
  }, 45_000);

});
