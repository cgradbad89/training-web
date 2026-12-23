// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentReference, Firestore, Query } from "@google-cloud/firestore";
import nextConfig from "../../next.config";
import { digest } from "@/lib/garmin/routineContracts.server";
import type { ManualActivityInput } from "@/utils/manualActivity";
import { createManualActivityFirestoreMediation } from "./manualActivityMediation.server";
import { standingOwnerInventory } from "./ownerWorkoutInventory.server";
import { standingOverride } from "./ownerWorkoutOverride.server";
import { historicalRow } from "./ownerWorkoutParent.server";
import { standingWorkoutWrite } from "./workoutWriteBarrier.server";

// Next loads external server packages from node_modules and compiles every other
// package into the route. Firestore rejects a FieldValue that came from a second
// copy of its own package, so a client and its sentinels must share one copy.
const load = createRequire(import.meta.url);
const nextDefaults = readFileSync(load.resolve("next/dist/lib/server-external-packages.jsonc"), "utf8");
const external = (name: string) =>
  nextDefaults.includes(JSON.stringify(name)) || !!nextConfig.serverExternalPackages?.includes(name);
type Package = typeof import("@google-cloud/firestore");
function deployedFirestore(): Package {
  const name = "@google-cloud/firestore";
  const installed = load(name) as Package;
  if (external(name)) return installed;
  const held = Object.entries(load.cache).filter(([file]) => file.includes("/" + name + "/"));
  for (const [file] of held) delete load.cache[file];
  try {
    return load(name) as Package;
  } finally {
    for (const [file, copy] of held) load.cache[file] = copy;
  }
}

it("loads the client and its sentinels from one copy", () => {
  expect(external("firebase-admin")).toBe(true);
  expect(external("@google-cloud/firestore")).toBe(true);
});

const uid = "owner";
const user = "users/" + uid;
const workoutId = "manual_f4137838-6438-49da-84ba-90c7de96838a";
const input: ManualActivityInput = {
  kind: "pilates", localDate: "2026-11-01", localTime: "09:00", durationSeconds: 3600,
  distanceMiles: null, avgHeartRate: 115, calories: 250, title: "Pilates", notes: null,
};
const stored = {
  workoutId, source: "manual", entrySource: "manual", sourceName: "Manual Entry", activityType: "pilates",
  displayType: "Pilates", isRunLike: false, durationSeconds: 3600, avgHeartRate: 115, calories: 250,
  startDate: new Date("2026-11-01T14:00:00Z"), endDate: new Date("2026-11-01T15:00:00Z"),
};

// Holds documents in memory, but validates and serializes every write with the
// deployed client's own WriteBatch, as its transactions do.
function store() {
  const { Firestore: Client } = deployedFirestore();
  const db = new Client({ projectId: "malignant-metro" }) as Firestore;
  const docs = new Map<string, Record<string, unknown>>();
  const snapshot = (path: string) => {
    const data = docs.get(path);
    return { id: path.split("/").at(-1)!, exists: !!data, data: () => data, get: (key: string) => data?.[key],
      updateTime: data && { seconds: 1798000000, nanoseconds: 123456789 } };
  };
  const query = (path: string) => {
    const found = [...docs.keys()].filter(k => k.startsWith(path + "/") && !k.slice(path.length + 1).includes("/"))
      .sort().map(snapshot);
    return { docs: found, size: found.length, empty: !found.length };
  };
  const paths = new WeakMap<object, string>();
  const collection = db.collection.bind(db);
  vi.spyOn(db, "collection").mockImplementation(path => track(collection(path), path));
  const doc = db.doc.bind(db);
  vi.spyOn(db, "doc").mockImplementation(path => {
    const ref = doc(path), inner = ref.collection.bind(ref);
    ref.collection = name => track(inner(name), path + "/" + name);
    return ref;
  });
  function track<T extends { limit(n: number): Query }>(source: T, path: string) {
    const limit = source.limit.bind(source);
    source.limit = n => { const q = limit(n); paths.set(q, path); return q; };
    return source;
  }
  vi.spyOn(db, "runTransaction").mockImplementation(async run => {
    const batch = db.batch();
    const apply: (() => void)[] = [];
    const write = (method: "set" | "update" | "create") => (ref: DocumentReference, ...args: unknown[]) => {
      (batch[method] as (...all: unknown[]) => unknown)(ref, ...args);
      apply.push(() => {
        const fields = Object.entries(args[0] as object).filter(([, v]) => !/Transform$/.test(v?.constructor?.name ?? ""));
        docs.set(ref.path, { ...(method === "create" || !args[1] && method === "set" ? {} : docs.get(ref.path)),
          ...Object.fromEntries(fields) });
      });
    };
    const result = await run({
      get: async (target: DocumentReference | Query) =>
        paths.has(target) ? query(paths.get(target)!) : snapshot((target as DocumentReference).path),
      getAll: async (...refs: DocumentReference[]) => refs.map(ref => snapshot(ref.path)),
      set: write("set"), update: write("update"), create: write("create"),
    } as never);
    apply.forEach(commit => commit());
    return result;
  });
  docs.set(user + "/healthWorkouts/" + workoutId, stored);
  const page = JSON.stringify([historicalRow(uid, workoutId, stored, 1)]);
  const body = JSON.stringify({ ownerID: uid, epoch: "garmin-d27", policyRevision: 3, version: 2, history: 1,
    lease: 0, draining: 0, decisions: [], count: 1, chunks: [digest(page)] });
  docs.set(user + "/ownerWorkoutInventoryD27/00", { body: page });
  docs.set(user + "/ownerWorkoutControl/d27", { body, checksum: digest(body) });
  return { docs, inventory: standingOwnerInventory(db, uid, () => true) };
}

const garminWorker = vi.fn(async () => { throw Error("Garmin worker unavailable"); });
beforeEach(() => { vi.stubGlobal("fetch", garminWorker); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); garminWorker.mockClear(); });

it("saves a manual edit with the deployed Firestore packages while the Garmin worker is down", async () => {
  const { docs, inventory } = store();
  const command = { action: "edit" as const, workoutId, input,
    expectedRevision: new Date(1798000000 * 1000).toISOString().slice(0, 19) + ".123456789Z" };
  const request = new Request("https://app.invalid");
  const result = await standingWorkoutWrite(uid, command, request.signal,
    async key => docs.get(user + "/workoutWriteReceipts/" + key) as { key: string; result: string } | undefined,
    async key => {
      const save = await createManualActivityFirestoreMediation(inventory.db, "America/New_York", key,
        async () => ({ ok: true, uid }), undefined, inventory);
      await save(request, command);
    });
  expect(result).toBe("updated");
  expect(docs.get(user + "/healthWorkouts/" + workoutId)).toMatchObject({ customTitle: "Pilates", durationSeconds: 3600 });
  expect(garminWorker).not.toHaveBeenCalled();
});

it("excludes and restores a workout while the Garmin worker is down", async () => {
  const { docs, inventory } = store();
  async function exclude(isExcluded: boolean) {
    const command = { action: "override", workoutId, requestId: crypto.randomUUID(), expected: null,
      data: { isExcluded, excludedAt: isExcluded ? "2026-12-23T16:10:00Z" : null, excludedReason: null },
    } as unknown as Parameters<typeof standingOverride>[2];
    const { revision } = await standingOverride(inventory, uid, command, () => true);
    return standingOverride(inventory, uid, { ...command, expected: revision! }, () => true);
  }
  expect(await exclude(true)).toMatchObject({ patch: { override: { isExcluded: true } } });
  expect(docs.get(user + "/workoutOverrides/" + workoutId)).toMatchObject({ isExcluded: true });
  expect(await exclude(false)).toEqual({ patch: { override: null } });
  expect(docs.get(user + "/healthWorkouts/" + workoutId)).toEqual(stored);
  expect(garminWorker).not.toHaveBeenCalled();
});
