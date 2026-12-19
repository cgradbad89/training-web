import { expect, it, vi } from "vitest";
import { createManualStandaloneCreate } from "./manualStandaloneCreate.server";
const workoutId = "manual_f4137838-6438-49da-84ba-90c7de96838a";
const input = { kind: "outdoor_run", localDate: "2026-12-12", localTime: "11:00", durationSeconds: 1800,
  distanceMiles: 3, avgHeartRate: null, calories: null, notes: null, title: "Fixture" } as const;
const request = () => new Request("https://fixture.invalid");
function fixture(state: { exists: boolean; marker?: unknown } = { exists: false }) {
  const create = vi.fn();
  const transact = vi.fn<NonNullable<Parameters<typeof createManualStandaloneCreate>[0]>["transact"]>()
    .mockImplementation(async (_uid, _id, run) => run({ create, read: async () => ({ marker: state.marker, exists: state.exists }) }));
  return { create, transact, run: createManualStandaloneCreate({ timeZone: "America/New_York",
    now: () => Date.parse("2026-12-13T00:00:00Z"), owner: async () => ({ ok: true, uid: "fixture-owner" }), transact }) };
}
it("defaults disabled and materializes standalone manual fields only", async () => {
  expect(await createManualStandaloneCreate()(request(), { workoutId, input })).toBe("disabled");
  const f = fixture({ exists: false, marker: "enrolled-native" });
  expect(await f.run(request(), { workoutId, input })).toBe("created");
  expect(f.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ entrySource: "manual", source: "manual",
    workoutId, hasRoute: false, hasHRStream: false, startDate: new Date("2026-12-12T16:00:00Z"), avgPaceSecPerMile: 600 }));
});
it("holds collisions, selected IDs and malformed markers without overwrite", async () => {
  for (const f of [fixture({ exists: true }), fixture({ exists: false, marker: workoutId }), fixture({ exists: false, marker: null })]) {
    expect(await f.run(request(), { workoutId, input })).toBe("held");
    expect(f.create).not.toHaveBeenCalled();
  }
});
it("rejects native identifier and provider shape; unknown commit never retries", async () => {
  const f = fixture();
  expect(await f.run(request(), { workoutId: workoutId.slice(7), input })).toBe("held");
  expect(await f.run(request(), { workoutId, input: { ...input, source: "healthkit" } as typeof input })).toBe("held");
  expect(f.transact).not.toHaveBeenCalled();
  f.transact.mockRejectedValueOnce(Error("lost acknowledgment"));
  expect(await f.run(request(), { workoutId, input })).toBe("unavailable");
  expect(f.transact).toHaveBeenCalledOnce();
});
