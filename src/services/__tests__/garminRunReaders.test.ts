import { expect, it, vi } from "vitest";
import { addedWires, storedParent, virtualWire } from "@/lib/garmin/__tests__/addedKindFixtures";
import { fetchHealthWorkout, fetchHealthWorkouts } from "../healthWorkouts";

vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("../workoutAuthorityMode", () => ({ standingWorkoutWrites: () => true }));
vi.mock("firebase/firestore", () => {
  const docs = [virtualWire, addedWires.treadmill_run, addedWires.strength].map(wire => ({
    id: wire.workoutId, data: () => storedParent(wire), exists: () => true,
  }));
  return {
    collection: vi.fn(), query: vi.fn(), orderBy: vi.fn(), doc: vi.fn(),
    getDocs: async () => ({ docs }), getDoc: async () => docs[0],
  };
});

it("reads v3 alongside legacy treadmill and strength parents in browser history and detail", async () => {
  const workouts = await fetchHealthWorkouts("owner");
  expect(workouts).toMatchObject([
    { garminRunKind: "virtual_run", distanceSource: "corrected", distanceMiles: 3 },
    { activityType: "treadmill_running", isRunLike: true },
    { activityType: "traditional_strength_training", isRunLike: false },
  ]);
  expect(await fetchHealthWorkout("owner", virtualWire.workoutId)).toEqual(workouts[0]);
});
