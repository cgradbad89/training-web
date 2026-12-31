// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareReview } from "./assessment";
import { classify, metrics, type Evidence } from "./gaps";
import * as fixtures from "./synthetic";

const run = () => prepareReview("synthetic-only")!;
const signal = () => new AbortController().signal;
const empty = { requests: 0, documents: 0, objects: 0, bytes: 0, micros: 0 };

// Interception is test-only. The assessment does not accept caller adapters.
function observe(change: (value: string, call: number) => string = value => value) {
  const data = fixtures.syntheticCase();
  let calls = 0;
  const get = vi.fn(async (point: fixtures.Point, target: fixtures.Target) => {
    const value = await data.reader.get(point, target);
    return change(value, ++calls);
  });
  vi.spyOn(fixtures, "syntheticCase").mockReturnValue({ ...data, reader: { get } });
  return { get, data };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("closed synthetic authority", () => {
  it("has no default, live, or truthy mode and does no preparation in those cases", () => {
    const factory = vi.spyOn(fixtures, "syntheticCase");
    expect(prepareReview()).toBeNull();
    for (const mode of [true, 1, "production", "synthetic-only ", {}, null]) {
      expect(prepareReview(mode as "synthetic-only")).toBeNull();
    }
    expect(factory).not.toHaveBeenCalled();
  });

  it("exposes only exact read operations and denies mutation, scans and alternate identities", async () => {
    const { reader, targets } = fixtures.syntheticCase();
    const { target } = targets[0];
    expect(Object.isFrozen(reader)).toBe(true);
    expect(Reflect.ownKeys(reader)).toEqual(["get"]);
    expect(Reflect.set(reader, "write", vi.fn())).toBe(false);
    const before = await reader.get("parent", target);
    for (const op of ["set", "update", "create", "delete", "list", "query", "subscribe", "transaction"]) {
      await expect(reader.get(op as fixtures.Point, target)).rejects.toThrow();
    }
    await expect(reader.get("receipt", { ...target, owner: "other" })).rejects.toThrow();
    await expect(reader.get("detail", { ...target, storageGeneration: "latest" })).rejects.toThrow();
    await expect(reader.get("parent", { ...target, workoutId: "*" })).rejects.toThrow();
    expect(await reader.get("parent", target)).toBe(before);
  });

  it("rejects malformed, oversized, noncanonical, duplicated and cross-grant input before reads", async () => {
    const { get } = observe();
    for (const input of [undefined, null, 123, {}, "{", "null", "x".repeat(32769), run().manifest]) {
      expect(await run().assess(input, signal())).toMatchObject({ reason: "manifest", attempted: empty });
    }
    const review = run();
    expect(await review.assess('{"version":1,' + review.manifest.slice(1), signal()))
      .toMatchObject({ reason: "manifest", attempted: empty });
    expect(get).not.toHaveBeenCalled();
  });

  it.each(["grant", "version", "mode", "owner", "account", "issued", "expires", "targets", "rates", "caps"])(
    "fails closed without %s", async key => {
      const { get } = observe();
      const review = run();
      const request = JSON.parse(review.manifest);
      delete request[key];
      expect(await review.assess(JSON.stringify(request), signal())).toMatchObject({ reason: "manifest", attempted: empty });
      expect(get).not.toHaveBeenCalled();
    },
  );

  it("rejects changes to every identity, generation, receipt, revision and snapshot pin", async () => {
    const { get } = observe();
    const sample = JSON.parse(run().manifest).targets[0];
    for (const key of Object.keys(sample.target)) {
      const review = run();
      const request = JSON.parse(review.manifest);
      request.targets[21].target[key] = "other";
      expect(await review.assess(JSON.stringify(request), signal())).toMatchObject({ reason: "manifest", attempted: empty });
    }
    for (const change of ["duplicate", "extra", "missing", "order", "unbound", "mutation", "rate", "owner", "expiry"]) {
      const review = run();
      const request = JSON.parse(review.manifest);
      switch (change) {
        case "duplicate": request.targets[1] = request.targets[0]; break;
        case "extra": request.targets.push(request.targets[0]); break;
        case "missing": request.targets.pop(); break;
        case "order": request.targets.reverse(); break;
        case "unbound": delete request.targets[0].receiptHash; break;
        case "mutation": request.repair = true; break;
        case "rate": request.rates.document = 0; break;
        case "owner": request.owner = "other"; break;
        case "expiry": request.expires++; break;
      }
      expect(await review.assess(JSON.stringify(request), signal())).toMatchObject({ reason: "manifest", attempted: empty });
    }
    expect(get).not.toHaveBeenCalled();
  });

  it.each(["runs", "requests", "documents", "objects", "bytes", "micros"])(
    "requires a positive, integral, sufficient %s cap at or below the hard ceiling", async key => {
      const { get } = observe();
      const needed: Record<string, number> = { ...run().estimate, runs: 22 };
      for (const limit of [undefined, null, "1", 0, -1, 1.2, needed[key] - 1, Number.MAX_SAFE_INTEGER]) {
        const review = run();
        const request = JSON.parse(review.manifest);
        request.caps[key] = limit;
        expect(await review.assess(JSON.stringify(request), signal())).toMatchObject({ status: "stopped", attempted: empty });
      }
      expect(get).not.toHaveBeenCalled();
    },
  );
});

describe("synthetic review accounting", () => {
  it("uses five sequential points per run at the exact budget and emits only counts", async () => {
    const { get, data } = observe();
    const fetch = vi.fn(() => { throw Error("No network"); });
    vi.stubGlobal("fetch", fetch);
    const logs = (["log", "info", "warn", "error", "debug"] as const).map(k => vi.spyOn(console, k));
    const review = run();
    const request = JSON.parse(review.manifest);
    Object.assign(request.caps, review.estimate);
    const result = await review.assess(JSON.stringify(request), signal());
    expect(result.status).toBe("complete");
    if (result.status !== "complete") throw Error();
    expect(result.runs).toBe(22);
    expect(result.attempted).toEqual({ requests: 110, documents: 88, objects: 22,
      bytes: 88 * 4096 + data.targets.reduce((sum, pin) => sum + pin.target.objectBytes, 0), micros: 660 });
    expect(result.attempted).toEqual(review.estimate);
    const expected = data.targets.flatMap(({ target }) =>
      (["parent", "receipt", "detail", "parent", "receipt"] as const).map(point => [point, target] as const));
    expect(get.mock.calls).toEqual(expected);
    let bytes = 0;
    for (const [point, target] of expected) bytes += Buffer.byteLength(await data.reader.get(point, target));
    expect(result.receivedBytes).toBe(bytes);
    expect(bytes).toBeLessThanOrEqual(result.attempted.bytes);
    expect(Object.keys(result.counts)).toEqual(metrics);
    for (const row of Object.values(result.counts)) {
      expect(Object.values(row).flatMap(s => Object.values(s)).reduce((a, b) => a + b, 0)).toBe(22);
    }
    expect(result.counts).toMatchObject({
      hrZones: { publication: { missing: 1 }, qualification: { stale: 1, withheld: 1 } },
      hrStream: { acquisition: { missing: 1 }, retention: { partial: 1 } },
      mileSplits: { reader: { partial: 1 }, presentation: { missing: 1 }, qualification: { unsupported: 1 } },
      dynamics: { retention: { partial: 1 }, reader: { missing: 1 } },
      energy: { acquisition: { unverified: 1 }, retention: { missing: 1 }, publication: { missing: 1 },
        presentation: { present: 18, zero: 1 } },
      vo2: { acquisition: { unsupported: 22 } },
      shoes: { publication: { missing: 2, "explicit-none": 1 } },
      plan: { qualification: { excluded: 1 }, presentation: { missing: 1 } },
      history: { reader: { partial: 1, stale: 1 } },
    });
    expect(JSON.stringify(result)).not.toMatch(/fixture|account|grant|owner|sourceId|claim|generation|receipt|[a-f0-9]{32}/i);
    expect(fetch).not.toHaveBeenCalled();
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it.each([
    [1, "owner"], [1, "withdrawn"], [1, "overlap"], [2, "receipt"],
    [3, "same-length"], [3, "oversize"], [4, "revision"], [5, "generation"], [110, "receipt"],
  ] as const)("stops on request %i with %s conflict, even at final readback", async (at, fault) => {
    const { get } = observe((value, call) => {
      if (call !== at) return value;
      if (fault === "same-length") return value.replace("fixture", "changed");
      if (fault === "oversize") return value + " ".repeat(4096);
      const row = JSON.parse(value);
      if (fault === "owner") row.target.owner = "other";
      if (fault === "withdrawn") row.status = "withdrawn";
      if (fault === "overlap") row.membership = "overlap";
      if (fault === "revision") row.target.publicationRevision++;
      if (fault === "generation") row.target.storageGeneration = "99";
      if (fault === "receipt") row.outcome = "overlap";
      return JSON.stringify(row);
    });
    const review = run();
    const report = await review.assess(review.manifest, signal());
    expect(report).toMatchObject({ status: "stopped", reason: "conflict", attempted: { requests: at } });
    expect(report).not.toHaveProperty("counts");
    expect(get).toHaveBeenCalledTimes(at);
  });

  it("rejects an internally misbound recording even with matching hashes and external identities", async () => {
    const data = fixtures.syntheticCase();
    const pin = data.targets[0];
    const original = { ...pin.target };
    const raw = await data.reader.get("detail", original);
    const detail = raw.replace("fixture-activity-1", "fixture-activity-2");
    const parent = await data.reader.get("parent", original);
    const receipt = await data.reader.get("receipt", original);
    pin.target.activeGeneration = fixtures.digest(detail);
    const repin = (value: string) => value.replace(original.activeGeneration, pin.target.activeGeneration);
    pin.parentHash = fixtures.digest(repin(parent));
    pin.receiptHash = fixtures.digest(repin(receipt));
    data.contexts[0].target = pin.target;
    pin.contextHash = fixtures.digest(JSON.stringify(data.contexts[0]));
    const get = vi.fn(async (point: fixtures.Point) =>
      point === "detail" ? detail : repin(point === "parent" ? parent : receipt));
    vi.spyOn(fixtures, "syntheticCase").mockReturnValue({ ...data, reader: { get } });
    const review = run();
    expect(await review.assess(review.manifest, signal())).toMatchObject({ reason: "conflict", attempted: { requests: 3 } });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("debits a failed object before dispatch, never retries or logs the exception", async () => {
    const { data, get } = observe((value, call) => {
      if (call === 3) throw Error("secret synthetic payload");
      return value;
    });
    const error = vi.spyOn(console, "error");
    const review = run();
    const report = await review.assess(review.manifest, signal());
    expect(report).toMatchObject({ status: "stopped", reason: "unavailable", attempted: {
      requests: 3, documents: 2, objects: 1, bytes: 8192 + data.targets[0].target.objectBytes, micros: 18,
    } });
    expect(JSON.stringify(report)).not.toMatch(/secret|payload|fixture/);
    expect(error).not.toHaveBeenCalled();
    expect(await review.assess(review.manifest, signal())).toMatchObject({ reason: "consumed", attempted: empty });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("prevents concurrent reuse of the same authority", async () => {
    const { get } = observe();
    const review = run();
    const first = review.assess(review.manifest, signal());
    expect(await review.assess(review.manifest, signal())).toMatchObject({ reason: "consumed", attempted: empty });
    expect((await first).status).toBe("complete");
    expect(get).toHaveBeenCalledTimes(110);
  });

  it.each([0, 3, 110])("honors interruption after %i calls without releasing partial findings", async at => {
    const controller = new AbortController();
    if (!at) controller.abort();
    let returnedBytes = 0;
    const { get } = observe((value, call) => {
      returnedBytes += Buffer.byteLength(value);
      if (call === at) controller.abort();
      return value;
    });
    const review = run();
    const report = await review.assess(review.manifest, controller.signal);
    expect(report).toMatchObject({ reason: "interrupted", attempted: { requests: at }, receivedBytes: returnedBytes });
    expect(report).not.toHaveProperty("counts");
    expect(get).toHaveBeenCalledTimes(at);
  });

  it.each([-1, 60_000])("denies clock reversal or expiration (%i ms) before and during reads", async delta => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    const { get } = observe((value, call) => {
      if (call === 4) clock.mockReturnValue(1000 + delta);
      return value;
    });
    const expired = run();
    clock.mockReturnValue(1000 + delta);
    expect(await expired.assess(expired.manifest, signal())).toMatchObject({ reason: "expired", attempted: empty });
    clock.mockReturnValue(1000);
    const review = run();
    expect(await review.assess(review.manifest, signal())).toMatchObject({ reason: "expired", attempted: { requests: 4 } });
    expect(get).toHaveBeenCalledTimes(4);
  });
});

describe("evidence boundaries", () => {
  it("does not convert an unknown prior stage to missing or a later loss to a measured zero", () => {
    const zero = { observed: 1, expected: 1, measuredZero: true } as const;
    expect(classify({ presentation: "unsupported" })).toEqual({ stage: "acquisition", state: "unverified" });
    expect(classify({ acquisition: zero, retention: { observed: 0, expected: 1 } }))
      .toEqual({ stage: "retention", state: "missing" });
  });

  it("denies invalid counts and unknown labels", () => {
    for (const item of [{ observed: -1, expected: 1 }, { observed: 0, expected: 0 },
      { observed: 0, expected: 1, measuredZero: true }, { observed: 2, expected: 1 },
      { observed: 0.5, expected: 1 }, { observed: NaN, expected: 1 }, "unknown-label"]) {
      expect(() => classify({ acquisition: item as Evidence })).toThrow();
    }
  });
});
