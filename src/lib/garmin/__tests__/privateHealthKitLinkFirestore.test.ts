import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createPrivateHealthKitLinkFirestore } from "../privateHealthKitLinkFirestore.server";

const ownerUid = "test-owner";
const hasher = (owner: string) => createHash("sha256").update(JSON.stringify(["owner-v1", owner])).digest("hex");
const base = "projects/malignant-metro/databases/training-garmin-private/documents";
const root = base + "/garminPrivateLinkOwners/" + hasher(ownerUid) + "/";
const health = root + "nativeHeads/e220ece0-a00b-40ce-8f01-270b0d3090be";
const reverse = root + "reverseClaims/" + "a".repeat(64);
const journal = root + "journal/" + "b".repeat(64);
const version = "2026-12-13T00:00:00.000001Z";
const start = Date.parse(version);
const deadline = start + 200;
const committed = new Date(start + 150).toISOString();

function setup(outcomes: string[] = []) {
  const calls: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  let time = start + 100;
  const driver = createPrivateHealthKitLinkFirestore({
    ownerUid, deadline, now: () => time, token: async () => "fixture-token",
    signal: new AbortController().signal,
    request: async (url, init) => {
      const endpoint = String(url).split(":").at(-1)!;
      expect(url).toBe("https://firestore.googleapis.com/v1/" + base + ":" + endpoint);
      expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
      const body = JSON.parse(String(init?.body));
      calls.push(endpoint);
      bodies.push(body);
      switch (endpoint) {
        case "beginTransaction": return Response.json({ transaction: "AQ==" });
        case "batchGet": {
          expect(body.transaction).toBe("AQ==");
          const name = body.documents[0];
          if (outcomes[0] === "oversized") return new Response("a".repeat(30 * 1024));
          if (name === health) return Response.json([{ found: { name, updateTime: version, fields: { payload: { stringValue: "{}" } } } }]);
          return Response.json([{ missing: name }]);
        }
        case "commit": {
          expect(body.transaction).toBe("AQ==");
          const outcome = outcomes.shift();
          if (outcome === "aborted") return Response.json({ error: { status: "ABORTED" } }, { status: 409 });
          if (outcome === "lost") throw new Error("synthetic lost acknowledgement");
          if (outcome === "malformed") return Response.json({ commitTime: committed, writeResults: [] });
          if (outcome === "server-late") return Response.json({ commitTime: new Date(deadline).toISOString(), writeResults: [{}, {}, {}] });
          if (outcome === "client-late") time = deadline;
          if (outcome === "bad-stamp") return Response.json({ commitTime: "2026-11-31T00:00:00Z", writeResults: [{}, {}, {}] });
          return Response.json({ commitTime: committed, writeResults: [{}, {}, {}] });
        }
        case "rollback": return Response.json({});
        default: throw Error("unknown synthetic method");
      }
    },
  });
  const write = () => driver.transact(async tx => {
    const existing = await tx.get(health);
    await tx.get(reverse);
    await tx.get(journal);
    await tx.finish([
      { name: health, expectedVersion: existing?.version ?? null, fields: { revision: 2 } },
      { name: reverse, expectedVersion: null, fields: { healthKitId: "fixture" } },
      { name: journal, expectedVersion: null, fields: { revision: 2 } },
    ]);
    return "done";
  });
  return { driver, write, calls, bodies, cutoff: () => { time = deadline; } };
}

it("pins an owner transaction and submits exact per-document preconditions after all reads", async () => {
  const f = setup();
  expect(await f.write()).toBe("done");
  expect(f.calls).toEqual(["beginTransaction", "batchGet", "batchGet", "batchGet", "commit"]);
  expect(f.bodies.at(-1)?.writes).toMatchObject([
    { update: { name: health }, currentDocument: { updateTime: version } },
    { update: { name: reverse }, currentDocument: { exists: false } },
    { update: { name: journal }, currentDocument: { exists: false } },
  ]);
});

it("only retries an explicit ABORTED; uncertain or malformed commit is never reissued or rolled back", async () => {
  const retry = setup(["aborted"]);
  expect(await retry.write()).toBe("done");
  expect(retry.calls.filter(x => x === "commit")).toHaveLength(2);
  expect(retry.calls.filter(x => x === "rollback")).toHaveLength(1);
  for (const outcome of ["lost", "malformed", "server-late", "client-late", "bad-stamp"]) {
    const f = setup([outcome]);
    await expect(f.write()).rejects.toThrow("unavailable");
    expect(f.calls.filter(x => x === "commit")).toHaveLength(1);
    expect(f.calls).not.toContain("rollback");
  }
});

it("rolls back read-only, cross-owner, wrong DB and oversized responses without mutation", async () => {
  for (const name of [health, health.replace(hasher(ownerUid), hasher("other")), health.replace("training-garmin-private", "(default)")]) {
    const f = setup();
    const operation = f.driver.transact(async tx => { await tx.get(name); await tx.finish([]); });
    if (name === health) await operation;
    else await expect(operation).rejects.toThrow("unavailable");
    expect(f.calls.at(-1)).toBe("rollback");
    expect(f.calls).not.toContain("commit");
  }
  const f = setup(["oversized"]);
  await expect(f.write()).rejects.toThrow("unavailable");
  expect(f.calls).toEqual(["beginTransaction", "batchGet", "rollback"]);
});

it("does not dispatch commit if the cutoff passes after the read", async () => {
  const f = setup();
  await expect(f.driver.transact(async tx => {
    const existing = await tx.get(health);
    await tx.get(reverse);
    await tx.get(journal);
    f.cutoff();
    await tx.finish([
      { name: health, expectedVersion: existing!.version, fields: {} },
      { name: reverse, expectedVersion: null, fields: {} },
      { name: journal, expectedVersion: null, fields: {} },
    ]);
  })).rejects.toThrow("unavailable");
  expect(f.calls).not.toContain("commit");
});

it("drives exact owner review through persistence and physical REST; no real credential or provider", async () => {
  const { createPrivateHealthKitLink } = await import("../privateHealthKitLink.server");
  const { createPrivateHealthKitLinkPersistence } = await import("../privateHealthKitLinkPersistence.server");
  const { TRAINING_WEB_OWNER_EMAIL } = await import("@/lib/trainingAuthorization");
  const pair = { healthKitId: health.split("/").at(-1)!, activityId: "9223372036854775807" };
  const scope = { uid: ownerUid, accountKey: "fixture", namespace: "fixture", category: "workouts" as const };
  const evidence = { startMs: 1_700_000_000_000, endMs: 1_700_003_000_000, distanceM: 8000, revision: "fixture-r1" };
  const rows = new Map<string, unknown>();
  const driver = createPrivateHealthKitLinkFirestore({ ownerUid, deadline, now: () => start + 100,
    signal: AbortSignal.timeout(2000), token: async () => "fixture",
    request: async (url, init) => {
      const endpoint = String(url).split(":").at(-1);
      const request = JSON.parse(String(init?.body));
      if (endpoint === "beginTransaction") return Response.json({ transaction: "AQ==" });
      if (endpoint === "rollback") return Response.json({});
      if (endpoint === "batchGet") {
        const name = request.documents[0];
        const fields = rows.get(name) ?? (name.includes("/authority/") ? "trusted-account" :
          name.includes("/verifiedNative/") ? "trusted-native" : name.includes("/verifiedDirect/") ? "trusted-direct" : undefined);
        return Response.json([fields === undefined ? { missing: name } :
          { found: { name, updateTime: version, fields: { payload: { stringValue: JSON.stringify(fields) } } } }]);
      }
      expect(endpoint).toBe("commit");
      for (const write of request.writes) {
        if (write.delete) rows.delete(write.delete);
        else rows.set(write.update.name, JSON.parse(write.update.fields.payload.stringValue));
      }
      return Response.json({ commitTime: committed, writeResults: request.writes.map(() => ({})) });
    },
  });
  const store = createPrivateHealthKitLinkPersistence(driver, {
    verifyAccount: proof => proof === "trusted-account" ? scope : undefined,
    verifyNative: proof => proof === "trusted-native" ? { ...evidence, uid: ownerUid, healthKitId: pair.healthKitId,
      source: "healthkit", sport: "running", sourceBundle: "com.garmin.connect.mobile" } : undefined,
    verifyDirect: (proof, scope, activityId) => proof === "trusted-direct" ? { ...evidence, scope, activityId,
      source: "direct-garmin", sport: "running" } : undefined,
  });
  const linker = createPrivateHealthKitLink({ owner: async () => ({ uid: ownerUid, email: TRAINING_WEB_OWNER_EMAIL,
    emailVerified: true }), key: Buffer.alloc(32, 100), store });
  const review = await linker.preview(pair);
  if (review.status !== "review") throw Error(review.status);
  expect(await linker.link({ ...pair, operation: "link", confirmed: true, review: review.review })).toEqual({ status: "linked", revision: 1 });
  expect(await linker.undo({ operation: "undo", linkOperation: "link", expectedRevision: 1, confirmed: true })).toEqual({ status: "undone", revision: 2 });
  expect([...rows.keys()].some(name => name.includes("/reverseClaims/"))).toBe(false);
  expect(rows.size).toBe(3);
});
