import { describe, expect, it } from "vitest";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { activityId } from "../providerResponses";
import { createPrivateHealthKitLink, type PrivateHealthKitLinkTx } from "../privateHealthKitLink.server";


const uid = "fixture-owner";
const id = activityId("9223372036854775807");
const hk = "A10ECE00-A00B-40CE-8F01-270B0D3090BE";
const another = "A10ECE00-A00B-40CE-8F01-270B0D3090BF";
const pair = { healthKitId: hk, activityId: id };
const measures = { startMs: 1_700_000_000_000, endMs: 1_700_003_600_000, distanceM: 10000 };
type Journal = Parameters<PrivateHealthKitLinkTx["write"]>[4];
type Head = Parameters<PrivateHealthKitLinkTx["write"]>[3];

function fixture() {
  let heads = new Map<string, Head>();
  let reverse = new Map<string, string>();
  let journals = new Map<string, Journal>();
  let count = 0;
  let outage = false;
  const owner = { uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true };
  const scope = { uid, accountKey: "account-A", namespace: "namespace-A", category: "workouts" as const };
  const native = { ...measures, uid, healthKitId: hk, source: "healthkit" as const,
    sourceBundle: "com.garmin.connect.mobile", sport: "running" as const, revision: "source-r1" };
  const workout = { workoutId: hk, shoeId: null, anotherShoeId: "auto-verified", planId: "session-7",
    raceId: "race-5", titleOverride: "owner title", overrideDistance: 10080,
    route: ["fixture"], heartRate: [100], splits: [505], analytics: { mileage: 6.2 } };
  const service = createPrivateHealthKitLink({ owner: async () => owner, key: Buffer.alloc(32, 1), store: {
    async transact<T>(ownerUid: string, run: (tx: PrivateHealthKitLinkTx) => T) {
      if (ownerUid !== uid) throw new Error("owner mismatch");
      const h = new Map(heads);
      const r = new Map(reverse);
      const j = new Map(journals);
      const result = run({
        account: () => scope,
        native: workoutId => workoutId === hk || workoutId === another ? { ...native, healthKitId: workoutId } : undefined,
        direct: (s, activityId) => ({ ...measures, scope: s, activityId, sport: "running",
          source: "direct-garmin", revision: "direct-r1" }),
        head: k => h.get(k),
        healthKitId: k => r.get(k),
        journal: k => j.get(k),
        write(op, nativeKey, before, after, journal) {
          expect(h.get(nativeKey) ?? { revision: 0, claim: null }).toEqual(before);
          h.set(nativeKey, after);
          if (before.claim !== null) r.delete(before.claim);
          if (after.claim !== null) r.set(after.claim, nativeKey);
          j.set(op, journal);
          if (outage) throw new Error("synthetic atomic failure");
          count++;
        },
      });
      heads = h; reverse = r; journals = j;
      return result;
    },
  } });
  const reviewed = async (selected = pair) => {
    const p = await service.preview(selected);
    if (p.status !== "review") throw new Error(p.status);
    return p.review;
  };
  return { service, reviewed, owner, scope, native, workout, writes: () => count, fail: (on: boolean) => { outage = on; } };
}

describe("private HealthKit/Garmin link service", () => {
  it("links only explicit confirmation and preserves every source record and owner field through undo", async () => {
    const f = fixture();
    const before = structuredClone(f.workout);
    const review = await f.reviewed();
    expect(await f.service.preview(pair)).toEqual({ status: "review", review, healthKit: measures, garmin: measures });
    const job = { ...pair, review, operation: "link-a", confirmed: true as const };
    expect(await f.service.link({ ...job, confirmed: false as true })).toEqual({ status: "denied" });
    expect(await f.service.link(job)).toEqual({ status: "linked", revision: 1 });
    expect(await f.service.link(job)).toEqual({ status: "replayed", revision: 1 });
    expect(await f.service.link({ ...job, review: "a".repeat(64) })).toEqual({ status: "conflict" });
    const rollback = { operation: "undo-a", linkOperation: "link-a", expectedRevision: 1, confirmed: true as const };
    expect(await f.service.undo(rollback)).toEqual({ status: "undone", revision: 2 });
    expect(await f.service.undo(rollback)).toEqual({ status: "replayed", revision: 2 });
    expect(await f.service.link({ ...job, operation: "link-b" })).toEqual({ status: "stale" });
    expect(await f.service.link({ ...job, operation: "link-b", review: await f.reviewed() })).toEqual({ status: "linked", revision: 3 });
    expect(await f.service.undo({ ...rollback, operation: "undo-stale" })).toEqual({ status: "stale" });
    expect(f.workout).toEqual(before);
    expect(f.writes()).toBe(3);
  });

  it("wins one of two concurrent confirmed links, and bars another Garmin ID from its native UUID", async () => {
    const f = fixture();
    const other = { ...pair, healthKitId: another };
    const a = { ...pair, review: await f.reviewed(), operation: "link-a", confirmed: true as const };
    const b = { ...other, review: await f.reviewed(other), operation: "link-b", confirmed: true as const };
    expect((await Promise.all([f.service.link(a), f.service.link(b)])).map(x => x.status).sort()).toEqual(["conflict", "linked"]);
    expect(await f.service.preview({ ...pair, activityId: "123" })).toEqual({ status: "conflict" });
    f.scope.namespace = "worker-rebound";
    expect(await f.service.preview(other)).toEqual({ status: "conflict" });
    expect(f.writes()).toBe(1);
  });

  it("separates identical provider IDs from different accounts but never shares one native ID", async () => {
    const f = fixture();
    await f.service.link({ ...pair, review: await f.reviewed(), operation: "old", confirmed: true });
    f.scope.accountKey = "account-B";
    expect(await f.service.preview(pair)).toEqual({ status: "conflict" });
    expect(await f.service.undo({ operation: "undo", linkOperation: "old", expectedRevision: 1, confirmed: true }))
      .toEqual({ status: "stale" });
    const other = { ...pair, healthKitId: another };
    expect(await f.service.link({ ...other, review: await f.reviewed(other), operation: "new", confirmed: true }))
      .toEqual({ status: "linked", revision: 1 });
  });

  it("fails closed for unauthorized, spoofed source, mismatched proximity and missing original evidence", async () => {
    const f = fixture();
    f.owner.emailVerified = false;
    expect(await f.service.preview(pair)).toEqual({ status: "denied" });
    f.owner.emailVerified = true;
    expect(await f.service.preview({ ...pair, activityId: 123 as unknown as string })).toEqual({ status: "denied" });
    expect(await f.service.preview({ ...pair, healthKitId: hk.toLowerCase() })).toEqual({ status: "unavailable" });
    f.native.sourceBundle += ".spoof";
    expect(await f.service.preview(pair)).toEqual({ status: "unavailable" });
    f.native.sourceBundle = "com.garmin.connect.mobile";
    f.native.startMs -= 6_000;
    expect(await f.service.preview(pair)).toEqual({ status: "unavailable" });
    expect(f.writes()).toBe(0);
  });

  it("invalidates corrected source/owner-state revisions and never leaves a partial claim after an error", async () => {
    const f = fixture();
    const old = await f.reviewed();
    f.native.revision = "r2-with-owner-overrides";
    const action = { ...pair, operation: "link", confirmed: true as const };
    expect(await f.service.link({ ...action, review: old })).toEqual({ status: "stale" });
    const command = { ...action, review: await f.reviewed() };
    f.fail(true);
    expect(await f.service.link(command)).toEqual({ status: "unavailable" });
    f.fail(false);
    expect(await f.service.link(command)).toEqual({ status: "linked", revision: 1 });
    expect(f.writes()).toBe(1);
  });
});
