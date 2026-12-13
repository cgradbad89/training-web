import { describe, expect, it } from "vitest";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { createPrivateHealthKitLink } from "../privateHealthKitLink.server";
import { createPrivateHealthKitLinkPersistence, type PrivateLinkDocumentTransaction } from "../privateHealthKitLinkPersistence.server";

const uid = "test-owner";
const nativeId = "E220ECE0-A00B-40CE-8F01-270B0D3090BE";
const activityId = "9223372036854775807";
const pair = { healthKitId: nativeId, activityId };
const scope = { uid, accountKey: "fixture", namespace: "private", category: "workouts" as const };
const metrics = { startMs: 1_700_000_000_000, endMs: 1_700_003_000_000, distanceM: 8000 };
const native = { ...metrics, uid, healthKitId: nativeId, source: "healthkit" as const,
  sourceBundle: "com.garmin.connect.mobile", sport: "running" as const, revision: "native-r1" };
type Snapshot = NonNullable<Awaited<ReturnType<PrivateLinkDocumentTransaction["get"]>>>;

function setup() {
  let rows = new Map<string, Snapshot>();
  let version = 100;
  let commits = 0;
  let reads = 0;
  let fail = false;
  let invalidName = false;
  let lostAck = false;
  let physicalAttempts = 0;
  let beforeCommit: (() => void) | undefined;
  let nativeProof: unknown = "signed-native-verified";
  const paths = new Set<string>();
  const store = createPrivateHealthKitLinkPersistence({
    async transact(run) {
      for (let retry = 0; retry < 3; retry++) {
        physicalAttempts++;
        const before = new Map(rows);
        const beforeNativeProof = nativeProof;
        const pins = new Set<string>();
        let finished = false;
        let changed = false;
        const answer = await run({
          async get(name) {
            expect(finished).toBe(false);
            paths.add(name);
            reads++;
            pins.add(name);
            const fields = name.includes("/authority/") ? "signed-account" : name.includes("/verifiedNative/") ?
              beforeNativeProof : name.includes("/verifiedDirect/") ? "signed-direct" : undefined;
            return fields === undefined ? before.get(name) ?? null :
              { name: invalidName ? name.replace("training-garmin-private", "(default)") : name, fields, version: "1" };
          },
          async finish(changes) {
            expect(finished).toBe(false);
            finished = true;
            if (changes.length === 0) return;
            const hook = beforeCommit;
            beforeCommit = undefined;
            hook?.();
            for (const name of pins) {
              if (before.get(name) !== rows.get(name) ||
                  (name.includes("/verifiedNative/") && beforeNativeProof !== nativeProof)) { changed = true; return; }
            }
            expect(changes).toHaveLength(3);
            if (fail) throw new Error("abort, apply no writes");
            const next = new Map(rows);
            for (const c of changes) {
              paths.add(c.name);
              expect(pins.has(c.name)).toBe(true);
              expect(c.expectedVersion).toBe(before.get(c.name)?.version ?? null);
              if (c.fields) next.set(c.name, { name: c.name, fields: c.fields, version: String(++version) });
              else next.delete(c.name);
            }
            rows = next;
            commits++;
            if (lostAck) throw new Error("transport response lost after physical commit");
          },
        });
        if (!changed) return answer;
      }
      throw new Error("conflict");
    },
  }, {
    verifyAccount: proof => proof === "signed-account" ? scope : undefined,
    verifyNative: proof => proof === "signed-native-verified" ? native : undefined,
    verifyDirect: (proof, scope, activityId) => proof === "signed-direct"
      ? { ...metrics, scope, activityId, sport: "running", source: "direct-garmin", revision: "direct-r1" } : undefined,
  });
  const linker = createPrivateHealthKitLink({ store, owner: async () => ({ uid, emailVerified: true, email: TRAINING_WEB_OWNER_EMAIL }),
    key: Buffer.alloc(32, 100) });
  const reviewed = async () => {
    const result = await linker.preview(pair);
    if (result.status !== "review") throw new Error(result.status);
    return result.review;
  };
  return { linker, reviewed, paths, commits: () => commits, reads: () => reads, rows: () => rows,
    fail: (value: boolean) => { fail = value; }, proof: (value: unknown) => { nativeProof = value; },
    wrongDatabase: () => { invalidName = true; },
    loseAck: () => { lostAck = true; }, attempts: () => physicalAttempts,
    justBeforeCommit: (hook: () => void) => { beforeCommit = hook; } };
}

describe("private named-database link transaction boundary", () => {
  it("uses exact owner-private paths; commits native head, reverse and journal in one CAS; undo retains history", async () => {
    const f = setup();
    const command = { ...pair, review: await f.reviewed(), operation: "link", confirmed: true as const };
    expect(f.commits()).toBe(0);
    const results = await Promise.all([f.linker.link(command), f.linker.link({ ...command, operation: "rival" })]);
    expect(results.map(r => r.status).sort()).toEqual(["conflict", "linked"]);
    expect(f.commits()).toBe(1);
    expect(f.rows().size).toBe(3);
    expect(await f.linker.link(command)).toEqual({ status: "replayed", revision: 1 });
    expect(await f.linker.undo({ confirmed: true, operation: "undo", linkOperation: "link", expectedRevision: 1 }))
      .toEqual({ status: "undone", revision: 2 });
    expect(f.commits()).toBe(2);
    expect([...f.rows().keys()].filter(k => k.includes("/journal/"))).toHaveLength(2);
    for (const path of f.paths) {
      expect(path).toMatch(/^projects\/malignant-metro\/databases\/training-garmin-private\/documents\/garminPrivateLinkOwners\/[0-9a-f]{64}\/(nativeHeads|reverseClaims|journal|authority|verifiedDirect|verifiedNative)\/[^/]+$/);
    }
  });
  it("never treats a forged native row or wrong-database snapshot as trusted evidence", async () => {
    const f = setup();
    f.proof(native);
    expect(await f.linker.preview(pair)).toEqual({ status: "unavailable" });
    f.wrongDatabase();
    expect(await f.linker.preview(pair)).toEqual({ status: "unavailable" });
    expect(f.commits()).toBe(0);
    expect(f.reads()).toBeGreaterThan(0);
  });
  it("preserves atomicity on a storage failure, permitting an identical retry after a known abort", async () => {
    const f = setup();
    const job = { ...pair, review: await f.reviewed(), operation: "first", confirmed: true as const };
    f.fail(true);
    expect(await f.linker.link(job)).toEqual({ status: "unavailable" });
    expect(f.rows().size).toBe(0);
    f.fail(false);
    expect(await f.linker.link(job)).toEqual({ status: "linked", revision: 1 });
    expect(f.rows().size).toBe(3);
  });
  it("rejects the old intent when independently verified native evidence changes between snapshot and commit", async () => {
    const f = setup();
    const job = { ...pair, review: await f.reviewed(), operation: "stale-native", confirmed: true as const };
    const attempts = f.attempts();
    f.justBeforeCommit(() => f.proof("withdrawn-after-read"));
    expect(await f.linker.link(job)).toEqual({ status: "stale" });
    expect(f.commits()).toBe(0);
    expect(f.rows().size).toBe(0);
    expect(f.attempts() - attempts).toBe(2);
  });
  it("does not auto-retry a lost commit acknowledgement; the identical intent only reads the journal", async () => {
    const f = setup();
    const job = { ...pair, review: await f.reviewed(), operation: "lost-ack", confirmed: true as const };
    const attempts = f.attempts();
    f.loseAck();
    expect(await f.linker.link(job)).toEqual({ status: "unavailable" });
    expect(f.attempts() - attempts).toBe(1);
    expect(f.commits()).toBe(1);
    expect(f.rows().size).toBe(3);
    expect(await f.linker.link(job)).toEqual({ status: "replayed", revision: 1 });
    expect(f.commits()).toBe(1);
  });
});
