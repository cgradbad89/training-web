// @vitest-environment node
import { randomBytes } from "node:crypto";
import { get } from "node:http";
import { mkdtempSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownerEmulator } from "@/lib/garmin/__tests__/ownerEmulator";
import { ownerRoot } from "@/lib/garmin/routineStore.server";
import { account, digest, owner } from "./synthetic";
import { pointFixtures } from "./pointFixtures";
import { pointAdapter, type Authority, type Selection, type PointReader, type PointRequest } from "./pointAdapter";

const source = { owner, account, accountDigest: digest(account), namespace: "test",
  bindingRevision: "test-v1", claimVersion: "v2", provider: "garmin" as const };
const cancel = () => new AbortController();
const signal = () => cancel().signal;
const project = "demo-d18-000000000001";
const stamp = "2026-12-22T15:00:00.123456Z";
const fixtures = pointFixtures();

function selection(name = project, slots = [0]) {
  const issued = Date.now();
  const s: Selection = {
    version: 1, project: name, bucket: name + ".invalid", source: { ...source },
    nonce: randomBytes(32).toString("hex"), issued, expires: issued + 60000,
    caps: { documents: 132, objects: 22, bytes: 33554432, micros: 50000 },
    rates: { document: 2, object: 5, startedKiB: 1 },
    targets: slots.map(i => {
      const { pin, context } = fixtures.selected[i];
      const { id, claim, workoutId, sourceRevision, startMs, publicationRevision, object } = pin;
      return { id, claim, workoutId, sourceRevision, type: "running", startMs, publicationRevision, object: { ...object },
        parentStamp: stamp, receiptStamp: stamp, claimStamp: stamp, membershipRevision: stamp,
        settlement: context.settlement, fingerprint: pin.receiptFingerprint };
    }),
  };
  return s;
}
function seal(s: Selection, revoked = signal()): Authority {
  return { mode: "isolated-emulator", source, project: s.project, bucket: s.bucket,
    manifestHash: digest(JSON.stringify(s)), revoked };
}
function mock() {
  const get = vi.fn<PointReader["get"]>().mockRejectedValue(Error("sensitive cause"));
  return { get };
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("sealed point-only interface", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2027-01-02T12:00:00Z"));
  });
  it("defaults closed and accepts only one independently sealed manifest", async () => {
    const s = selection(), a = seal(s), port = mock();
    expect(pointAdapter()).toBeNull();
    expect(pointAdapter(a)).toBeNull();
    expect(pointAdapter({ ...a, mode: "live" as Authority["mode"] }, port)).toBeNull();
    const adapter = pointAdapter(a, port)!;
    expect(Reflect.ownKeys(adapter)).toEqual(["assess"]);
    expect(Object.isFrozen(adapter)).toBe(true);
    s.targets[0].sourceRevision = "replacement";
    expect(await adapter.assess(JSON.stringify(s), signal())).toMatchObject({ reason: "denied" });
    expect(await pointAdapter({ ...a }, port)!.assess("{}", signal())).toMatchObject({ reason: "consumed" });
    expect(port.get).not.toHaveBeenCalled();
  });

  it.each(["owner","account","namespace","accountDigest","bindingRevision","provider","claimVersion"] as const)(
    "denies a signed but foreign %s", async k => {
      const s = selection(), port = mock();
      Object.assign(s.source, { [k]: "other" });
      expect(await pointAdapter(seal(s), port)!.assess(JSON.stringify(s), signal())).toMatchObject({ reason: "denied" });
      expect(port.get).not.toHaveBeenCalled();
    });

  it.each(["project","id","non-run","ownerPath","claim","timestamp","membership","object","settlement","generation",
    "unknown","zero-rate","over-rate","duplicate","count","lifetime","empty","missing","negative"] as const)(
    "refuses invalid %s before any dispatch", async k => {
      const s = selection(), port = mock(), t = s.targets[0];
      if (k === "non-run") t.type = "cycling";
      if (k === "project") s.project = "real-project";
      if (k === "id") t.id = "00001";
      if (k === "ownerPath") t.workoutId = "../other";
      if (k === "claim") t.claim = "0".repeat(64);
      if (k === "timestamp") t.parentStamp = "2026-02-31T10:00:00Z";
      if (k === "membership") t.membershipRevision = "";
      if (k === "object") t.object.key = "../another";
      if (k === "settlement") t.settlement = "0".repeat(64);
      if (k === "generation") t.object.generation = "latest";
      if (k === "unknown") Object.assign(s, { operation: "write" });
      if (k === "zero-rate") s.rates.startedKiB = 0;
      if (k === "over-rate") s.rates.document = 1001;
      if (k === "duplicate") s.targets.push(t);
      if (k === "count") s.targets = Array(23).fill(t);
      if (k === "lifetime") s.expires++;
      if (k === "empty") s.targets = [];
      if (k === "missing") Reflect.deleteProperty(t, "sourceRevision");
      if (k === "negative") t.startMs = -1;
      expect(await pointAdapter(seal(s), port)!.assess(JSON.stringify(s), signal())).toMatchObject({ reason: "denied" });
      expect(port.get).not.toHaveBeenCalled();
    });

  it.each(["documents","objects","bytes","micros"] as const)("reserves the complete %s budget first", async key => {
    const s = selection(), port = mock();
    s.caps[key] = ({ documents: 6, objects: 1, bytes: 212992 + s.targets[0].object.bytes,
      micros: 225 + Math.ceil(s.targets[0].object.bytes / 1024) })[key] - 1;
    expect(await pointAdapter(seal(s), port)!.assess(JSON.stringify(s), signal())).toMatchObject({ reason: "budget" });
    expect(port.get).not.toHaveBeenCalled();
  });

  it.each(["revoked","abort","expiry","regression","failure","path","overflow","wrong-stamp"] as const)(
    "charges one call and withholds partial evidence after %s", async k => {
      const s = selection(), port = mock(), revoke = cancel(), c = cancel();
      port.get.mockImplementationOnce(async point => {
        if (k === "abort" || k === "revoked") {
          (k === "abort" ? c : revoke).abort();
          return new Promise(() => {});
        }
        if (k === "expiry" || k === "regression") vi.setSystemTime(s.issued + (k === "expiry" ? 60000 : -1));
        if (k === "failure") throw Error("raw owner message");
        const name = k === "path" ? "another" : point.name;
        return { name, body: k === "overflow" ? Buffer.alloc(point.limit + 1) :
          Buffer.from(JSON.stringify({ name, updateTime: stamp.replace("456", "457"), fields: {} })) };
      });
      const r = await pointAdapter(seal(s, revoke.signal), port)!.assess(JSON.stringify(s), c.signal);
      expect(r).toMatchObject({ status: "stopped", attempted: { documents: 1, objects: 0, bytes: 8192, micros: 10 },
        reason: ["abort","revoked"].includes(k) ? "interrupted" : ["expiry","regression"].includes(k) ?
          "expired" : k === "failure" ? "unavailable" : "conflict" });
      expect(port.get).toHaveBeenCalledOnce();
      expect(JSON.stringify(r)).not.toMatch(/raw|private|owner|message|counts|700000|generation/);
    });
});

const isolated = process.env.D19_EMULATOR === "isolated";
it.skipIf(!isolated)("reads actual Firestore document shapes and reopened generation storage without a write", async () => {
  const env = await ownerEmulator();
  const { Firestore } = await import("@google-cloud/firestore");
  const location = mkdtempSync(join(tmpdir(), "tw-point-"));
  const objectPath = (name: string, generation: string) => join(location, digest(name) + "-" + generation);
  const privateDb = new Firestore({ projectId: env.project, databaseId: "r1-fixture", host: env.host, ssl: false });
  const s = selection(env.project, fixtures.selected.map((_, i) => i));
  const main = env.db.batch(), claims = privateDb.batch();
  const mainRefs = [], claimRefs = [];
  const root = "users/" + owner + "/";
  for (const [i,t] of s.targets.entries()) {
    const { pin, context } = fixtures.selected[i];
    const parent = JSON.parse(await fixtures.reader.get("parent", pin, signal())).data;
    const receipt = JSON.parse(await fixtures.reader.get("receipt", pin, signal())).data;
    const detail = await fixtures.reader.get("detail", pin, signal());
    const p = env.db.doc(root + "healthWorkouts/" + t.workoutId);
    const r = env.db.doc(root + "ownerWorkoutControl/d27-pub-" + t.workoutId);
    const c = privateDb.doc(ownerRoot(owner) + "/d27Claims/" + t.claim);
    mainRefs.push(p, r);
    claimRefs.push(c);
    main.create(p, { ...parent, startDate: new Date(parent.startDate), endDate: new Date(parent.endDate) });
    main.create(r, receipt);
    claims.create(c, context.imported);
    writeFileSync(objectPath(s.bucket + "/" + t.object.key, t.object.generation), detail, { flag: "wx", mode: 0o400 });
  }
  try {
    const stamps = await main.commit(), held = await claims.commit();
    const format = (t: typeof stamps[number]["writeTime"]) => new Date(t.seconds * 1000).toISOString().slice(0, 19) +
      ("." + String(t.nanoseconds).padStart(9, "0")).replace(/(000)+$/, "").replace(/\.$/, "") + "Z";
    for (const [i,t] of s.targets.entries()) {
      t.parentStamp = format(stamps[2*i].writeTime);
      t.receiptStamp = format(stamps[2*i+1].writeTime);
      t.claimStamp = format(held[i].writeTime);
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Math.max(Date.now(), Date.parse("2027-01-02T12:00:00Z")) + 1000);
    s.issued = Date.now();
    s.expires = s.issued + 60000;
    const calls: PointRequest[] = [];
    const reader: PointReader = Object.freeze({
      async get(point: PointRequest, abort: AbortSignal) {
        calls.push(point);
        const { name } = point;
        if (point.kind === "object") {
          const path = objectPath(name, point.generation);
          if (statSync(path).size !== point.limit) throw Error();
          return { name, generation: point.generation, body: readFileSync(path) };
        }
        const body = await new Promise<Buffer>((resolve, reject) => {
          const req = get({ host: "127.0.0.1", port: Number(env.host.split(":")[1]),
            path: "/v1/" + name, signal: abort, agent: false }, res => {
            const chunks: Buffer[] = [];
            let length = 0;
            res.on("data", (chunk: Buffer) => {
              length += chunk.length;
              if (length > point.limit) res.destroy(Error("Oversized"));
              else chunks.push(chunk);
            });
            res.on("error", reject);
            res.on("end", () => res.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(Error("Unavailable")));
          });
          req.on("error", reject);
        });
        return { name, body };
      },
    });
    const report = await pointAdapter(seal(s), reader)!.assess(JSON.stringify(s), signal());
    console.info("Isolated point totals", JSON.stringify(report));
    expect(report).toMatchObject({ status: "complete", counts: { absent: 17, existing: 5, unavailable: 0 },
      attempted: { documents: 132, objects: 22 } });
    expect(calls).toHaveLength(154);
    const serialized = JSON.stringify(report);
    for (const t of s.targets) for (const value of [t.id, t.workoutId, t.claim, t.object.key, t.fingerprint])
      expect(serialized).not.toContain(value);
    expect(new Set(calls.map(p => p.name)).size).toBe(88);
    expect(calls.every(p => Object.isFrozen(p))).toBe(true);
    for (const fault of ["claim", "receipt", "withdrawn", "generation", "bytes", "recheck"]) {
      const one = { ...s, nonce: randomBytes(32).toString("hex"), targets: s.targets.slice(0,1) };
      const start = calls.length;
      const bad: PointReader = { async get(request, abort) {
        const res = await reader.get(request, abort);
        const index = calls.length - start;
        if (index === 4 && fault === "generation") return { ...res, generation: "1000" };
        if (index === 4 && fault === "bytes") res.body[10] ^= 1;
        if (index === 1 && fault === "claim" || index === 2 && fault === "withdrawn" ||
            index === 3 && fault === "receipt" || index === 7 && fault === "recheck") {
          const doc = JSON.parse(Buffer.from(res.body).toString());
          if (index === 1) doc.fields.state.stringValue = "skipped";
          if (index === 2) doc.fields.publicationStatus.stringValue = "withdrawn";
          if (index === 3) doc.fields.id.stringValue = "1";
          if (index === 7) doc.updateTime = stamp;
          return { name: res.name, body: Buffer.from(JSON.stringify(doc)) };
        }
        return res;
      } };
      const result = await pointAdapter(seal(one), bad)!.assess(JSON.stringify(one), signal());
      expect(result).toMatchObject({ status: "stopped", reason: "conflict" });
      expect(calls.length - start).toBe(({ claim: 1, receipt: 3, withdrawn: 2, generation: 4, bytes: 4, recheck: 7 })[fault]);
    }
    const parents = await env.db.getAll(...mainRefs), privateAfter = await privateDb.getAll(...claimRefs);
    expect(parents.every((d, i) => d.updateTime?.isEqual(stamps[i].writeTime))).toBe(true);
    expect(privateAfter.every((d,i) => d.updateTime?.isEqual(held[i].writeTime))).toBe(true);
  } finally {
    await privateDb.terminate();
    await env.db.terminate();
    await env.rpc.close();
  }
}, 30000);
