// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ownerEmulator } from "@/lib/garmin/__tests__/ownerEmulator";
import { digest } from "@/lib/garmin/routineContracts.server";
import { fixtureStandingOwnerInventory, ownerWorkoutInventory } from "./ownerWorkoutInventory.server";
import { standingOverride } from "./ownerWorkoutOverride.server";
import { createManualActivityFirestoreMediation } from "./manualActivityMediation.server";
import { localStart } from "./manualActivityMediation.server";
import { composeManualStandaloneFirestoreCreate } from "./manualStandaloneCreate.server";
import type { ManualActivityInput } from "@/utils/manualActivity";

const now = Date.parse("2026-12-23T16:00:00Z");
const input: ManualActivityInput = {
  kind: "pilates", localDate: "2026-12-22", localTime: "10:00", durationSeconds: 600,
  distanceMiles: null, avgHeartRate: null, calories: null, title: null, notes: null,
};
const zone = "America/New_York";
const request = () => new Request("https://app.invalid");
describe.skipIf(process.env.D19_EMULATOR !== "isolated")("D27 shared workout authority", () => {
  let fixture: Awaited<ReturnType<typeof ownerEmulator>>;
  beforeAll(async () => { fixture = await ownerEmulator(); });
  afterAll(async () => { await fixture?.db.terminate(); await fixture?.rpc.close(); });

  async function prepare() {
    const uid = "owner-" + randomUUID();
    const user = fixture.db.doc("users/" + uid);
    const legacy = ownerWorkoutInventory(fixture.db, {
      ownerID: uid, epoch: "gen-two", policyRevision: 2,
      project: fixture.project, now: () => now, current: () => true, exclusiveThrough: () => now + 60000,
    });
    await legacy.initialize({ complete: true, expectedParents: 0, authorized: () => true });
    const head = await user.collection("ownerWorkoutControl").doc("current").get();
    const standing = fixtureStandingOwnerInventory(fixture.db, uid, () => true);
    await standing.migrateStanding({ epoch: "gen-two", checksum: head.get("checksum"), version: 1 });
    const auth = async () => ({ ok: true as const, uid });
    return { uid, user, standing, auth, head };
  }

  it("creates, edits, excludes, restores and withdraws a row with no Garmin worker or private ledger", async () => {
    const { uid, user, standing, auth, head } = await prepare();
    const workoutId = "manual_" + randomUUID();
    const create = composeManualStandaloneFirestoreCreate(fixture.db, zone, "create", auth, undefined, standing);
    const ref = user.collection("healthWorkouts").doc(workoutId);
    expect(await create(request(), { workoutId, input })).toBe("created");
    expect(await create(request(), { workoutId, input })).toBe("created");
    async function revision() {
      const time = (await ref.get()).updateTime!;
      return new Date(time.seconds * 1000).toISOString().slice(0, 19) + "." +
        String(time.nanoseconds).padStart(9, "0") + "Z";
    }
    const edit = await createManualActivityFirestoreMediation(fixture.db, zone, "edit", auth, undefined, standing);
    const expectedRevision = await revision();
    const command = { action: "edit" as const, workoutId, expectedRevision, input: { ...input, durationSeconds: 660 } };
    expect(await edit(request(), command)).toBe("updated");
    expect(await edit(request(), command)).toBe("updated");
    expect((await ref.get()).get("durationSeconds")).toBe(660);

    async function override(isExcluded: boolean) {
      const command = {
        action: "override", workoutId, requestId: randomUUID(), expected: null,
        data: { isExcluded, excludedAt: isExcluded ? "2026-12-23T16:10:00Z" : null, excludedReason: null },
      } as unknown as Parameters<typeof standingOverride>[2];
      const { revision: expected } = await standingOverride(standing, uid, command, () => true);
      return standingOverride(standing, uid, { ...command, expected: expected! }, () => true);
    }
    expect(await override(true)).toMatchObject({ patch: { override: { isExcluded: true } } });
    expect(await override(false)).toEqual({ patch: { override: null } });
    const remove = await createManualActivityFirestoreMediation(fixture.db, zone, "remove", auth, undefined, standing);
    expect(await remove(request(), { action: "delete", workoutId, expectedRevision: await revision() })).toBe("deleted");
    expect((await ref.get()).get("publicationStatus")).toBe("withdrawn");
    expect((await standing.view()).rows).toHaveLength(0);
    expect((await head.ref.get()).data()).toEqual(head.data());
  });

  it("atomically publishes one canonical parent and refuses an overlapping candidate", async () => {
    const { user, standing } = await prepare();
    const startMs = +localStart(input, zone);
    function data(id: string) {
      const claim = digest(id);
      const object = { key: "r1/owner/d27/" + claim + ".json", sha256: digest([id]), generation: "123", bytes: 302 };
      return { claim, id, startMs, object, summary: {
        workoutId: randomUUID(), startMs, importedMs: now, activeGeneration: object.sha256,
        publicationRevision: 1, elapsedSeconds: 302.714, timerSeconds: 302.714, distanceMeters: 859.36,
      } };
    }
    const first = data("25474794651");
    expect(await standing.publishGarmin(first, () => true)).toBe("published");
    expect(await standing.publishGarmin(first, () => true)).toBe("published");
    expect(await standing.publishGarmin(data("25474794653"), () => true)).toBe("overlap");
    const [parents, inventory] = await Promise.all([user.collection("healthWorkouts").get(), standing.view()]);
    expect(parents.size).toBe(1);
    expect(parents.docs[0].get("distanceMeters")).toBe(859.36);
    expect(inventory.rows).toHaveLength(1);
    expect(inventory.rows[0]).toMatchObject({ kind: "publication", key: first.claim });
  });
});
