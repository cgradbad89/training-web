// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import configureNext from "../../next.config";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
const nextConfig = configureNext(PHASE_PRODUCTION_BUILD);
import type { ManualActivityInput } from "@/utils/manualActivity";
import { createManualActivityFirestoreMediation } from "./manualActivityMediation.server";
import { standingOverride } from "./ownerWorkoutOverride.server";
import { memoryStore } from "./__tests__/memoryStore";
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

const store = () => memoryStore(deployedFirestore(), uid, [{ id: workoutId, data: stored }]);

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
