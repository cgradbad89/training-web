// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { digest as fingerprint } from "@/lib/garmin/routineContracts.server";
import { type Point } from "./synthetic.ts";
import * as fixtures from "./pointFixtures.ts";
import { preparePointReview } from "./pointReview.ts";
import type { Snapshot } from "./fieldTrial.ts";

const mode = "synthetic-only";
const signal = () => new AbortController().signal;
const open = () => preparePointReview(mode)!;
const none = { requests: 0, documents: 0, objects: 0, bytes: 0, micros: 0 };

function intercept() {
  const data = fixtures.pointFixtures();
  const get = vi.fn(data.reader.get);
  vi.spyOn(fixtures, "pointFixtures").mockReturnValue({ ...data, reader: { get } });
  return { ...data, get };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("owner-selected D27 point review", () => {
  it("does not issue a grant by default or take a caller's transport", async () => {
    const setup = vi.spyOn(fixtures, "pointFixtures");
    expect(preparePointReview()).toBeNull();
    for (const value of [true, "enabled", "production", {}, 1, "synthetic-only "])
      expect(preparePointReview(value as typeof mode)).toBeNull();
    expect(setup).not.toHaveBeenCalled();
    const { reader, selected } = fixtures.pointFixtures();
    expect(Object.isFrozen(reader)).toBe(true);
    expect(Reflect.ownKeys(reader)).toEqual(["get"]);
    expect(Reflect.set(reader, "write", vi.fn())).toBe(false);
    const { pin } = selected[0];
    for (const op of ["set", "update", "delete", "list", "query", "find", "create", "transaction", "../"])
      await expect(reader.get(op as Point, pin, signal())).rejects.toThrow();
    await expect(reader.get("detail", { ...pin, id: selected[1].pin.id }, signal())).rejects.toThrow();
  });

  it("derives only the missing, fully observed subset and reports no individual evidence", async () => {
    const { get, selected } = intercept();
    const fetch = vi.fn(() => { throw Error("Provider access"); });
    vi.stubGlobal("fetch", fetch);
    const r = open();
    expect(Object.isFrozen(r.estimate)).toBe(true);
    const result = await r.inspect(r.manifest, signal());
    expect(result).toMatchObject({ status: "complete", synthetic: true,
      counts: { existing: 5, proposed: 14, partial: 1, edited: 1, unqualified: 1 },
      attempted: r.estimate, pilot: { field: "d27HrZones" } });
    expect(result.receivedBytes).toBeLessThan(r.estimate.bytes);
    expect(r.estimate).toMatchObject({ requests: 110, documents: 88, objects: 22 });
    expect(r.estimate.bytes).toBe(22 * 2 * (65536 + 16384) + selected.reduce((n, row) => n + row.pin.object.bytes, 0));
    expect(r.estimate.micros).toBe(88 * 2 + 22 * 5 + 22 * 20 +
      selected.reduce((n, row) => n + Math.ceil(row.pin.object.bytes / 8192), 0));
    expect(get.mock.calls.map(([point]) => point)).toEqual(
      selected.flatMap(() => ["parent", "receipt", "detail", "parent", "receipt"]));
    const text = JSON.stringify(result);
    for (const { pin } of selected)
      for (const id of [pin.owner, pin.account, pin.workoutId, pin.id, pin.claim, pin.object.sha256, pin.receiptId])
        expect(text).not.toContain(id);
    expect(text).not.toMatch(/HRBpm|milliseconds|restingHeartRate|raw|grant|token|receiptHash/i);
    expect(fetch).not.toHaveBeenCalled();
    expect(await r.inspect(r.manifest, signal())).toMatchObject({ reason: "consumed", attempted: none });
  });

  it.each(["owner", "account", "provider", "id", "workoutId", "sourceRevision", "claim", "startMs",
    "publicationRevision", "receiptVersion", "receiptId", "receiptFingerprint", "parentVersion", "contextHash",
    "receiptHash", "parentHash", "object.key", "object.generation", "object.sha256", "object.bytes"])(
    "denies altered %s before the first point", async key => {
      const { get } = intercept();
      const r = open();
      const data = JSON.parse(r.manifest);
      if (key.startsWith("object.")) delete data.pins[21].object[key.slice(7)];
      else data.pins[21][key] = data.pins[0].workoutId;
      expect(await r.inspect(JSON.stringify(data), signal())).toMatchObject({ reason: "manifest", attempted: none });
      expect(get).not.toHaveBeenCalled();
    });

  it("rejects reissued authority, rates, alternate operations, duplicate JSON keys and malformed input", async () => {
    const { get } = intercept();
    const r = open();
    for (const mutation of ["{}", "x".repeat(65537), null, r.manifest, "[]", "false"]) {
      const trial = open();
      expect(await trial.inspect(mutation, signal())).toMatchObject({ reason: "manifest" });
    }
    for (const change of ["grant", "rates", "write", "targets", "expires", "duplicate"]) {
      const trial = open();
      const m = JSON.parse(trial.manifest);
      m[change] = 0;
      const input = change === "duplicate" ? trial.manifest.replace('{"version":', '{"version":2,"version":') : JSON.stringify(m);
      expect(await trial.inspect(input, signal())).toMatchObject({ reason: "manifest" });
    }
    expect(get).not.toHaveBeenCalled();
  });

  it.each(["requests", "documents", "objects", "bytes", "micros"] as const)("preflights the complete %s cap", async field => {
    const { get } = intercept();
    for (const value of [-1, 3.5, null, 1e12, undefined, open().estimate[field] - 1]) {
      const r = open();
      const data = JSON.parse(r.manifest);
      data.caps[field] = value;
      expect(await r.inspect(JSON.stringify(data), signal())).toMatchObject({ status: "stopped", attempted: none });
    }
    expect(get).not.toHaveBeenCalled();
    const r = open();
    expect(await r.inspect(JSON.stringify({ ...JSON.parse(r.manifest), caps: r.estimate }), signal()))
      .toMatchObject({ status: "complete" });
  });

  it.each(["withdrawn", "membership", "account", "generation", "owner", "claim"] as const)(
    "checks internal %s even with a refreshed fixture checksum", async key => {
      const { selected, get } = intercept();
      const row = selected[21];
      Object.assign(row.context, { [key]: key === "withdrawn" ? true : "other" });
      row.pin.contextHash = fingerprint(row.context);
      const r = open();
      expect(await r.inspect(r.manifest, signal())).toMatchObject({ reason: "conflict", attempted: none });
      expect(get).not.toHaveBeenCalled();
    });

  it("denies duplicate identities without silently dropping rows", async () => {
    const { selected, get } = intercept();
    selected[21] = selected[0];
    const r = open();
    expect(await r.inspect(r.manifest, signal())).toMatchObject({ reason: "conflict" });
    expect(get).not.toHaveBeenCalled();
  });

  it.each([1, 2, 3, 4, 5, 110])("withholds all conclusions on changed point %i", async index => {
    const { reader, get } = intercept();
    get.mockImplementation(async (...args) => {
      const raw = await reader.get(...args);
      return get.mock.calls.length === index ? raw + " " : raw;
    });
    const r = open();
    const result = await r.inspect(r.manifest, signal());
    expect(result).toMatchObject({ reason: "conflict", attempted: { requests: index } });
    expect(result).not.toHaveProperty("counts");
    expect(result).not.toHaveProperty("pilot");
    expect(get).toHaveBeenCalledTimes(index);
  });

  it("charges the failed point exactly once and strips internal errors", async () => {
    const { get } = intercept();
    get.mockRejectedValueOnce(Error("sensitive payload"));
    const r = open();
    const result = await r.inspect(r.manifest, signal());
    expect(result).toEqual({ status: "stopped", synthetic: true, reason: "unavailable",
      attempted: { ...none, documents: 1, requests: 1, bytes: 65536, micros: 10 }, receivedBytes: 0 });
    expect(get).toHaveBeenCalledOnce();
  });

  it("revokes on an offline context change after a previously processed target", async () => {
    const { reader, selected, get } = intercept();
    get.mockImplementation(async (...args) => {
      if (get.mock.calls.length === 110) selected[0].context.withdrawn = true;
      return reader.get(...args);
    });
    const r = open();
    expect(await r.inspect(r.manifest, signal())).toMatchObject({ reason: "conflict" });
  });

  it("stops a hung point on abort, with no retry or early budget release", async () => {
    const { get } = intercept();
    const c = new AbortController();
    get.mockImplementationOnce(() => new Promise(() => {}));
    const r = open();
    const pending = r.inspect(r.manifest, c.signal);
    expect(await r.inspect(r.manifest, signal())).toMatchObject({ reason: "consumed" });
    c.abort();
    expect(await pending).toMatchObject({ reason: "interrupted", attempted: { requests: 1 } });
    expect(get.mock.calls[0][2].aborted).toBe(true);
    expect(get).toHaveBeenCalledOnce();
  });

  it.each([-1, 60000])("stops an in-flight point when the clock moves %i ms", async delta => {
    const { get, reader } = intercept();
    vi.useFakeTimers();
    get.mockImplementationOnce(async (...args) => {
      vi.setSystemTime(Date.now() + delta);
      return reader.get(...args);
    });
    const r = open();
    expect(await r.inspect(r.manifest, signal())).toMatchObject({ reason: "expired", attempted: { requests: 1 } });
  });
});

async function pilot() {
  const fork = vi.spyOn(fixtures, "forkTrial");
  const review = open();
  const report = await review.inspect(review.manifest, signal());
  if (report.status !== "complete" || !report.pilot) throw Error("Missing pilot");
  expect(fork).toHaveBeenCalledOnce();
  const cell = fork.mock.results[0].value as { current: { snapshot: Snapshot; journal?: { operation: string } } };
  return { trial: report.pilot, cell, original: structuredClone(cell.current.snapshot) };
}

describe("one isolated field trial", () => {
  it("applies once, verifies independently, restores absence and never reopens an undone operation", async () => {
    const { trial, cell, original } = await pilot();
    const run = (action: "apply" | "verify" | "reverse") => trial.run(mode, action, signal());
    expect(run("verify")).toBe("ready");
    expect(run("reverse")).toBe("conflict");
    expect(run("apply")).toBe("applied");
    const applied = structuredClone(cell.current);
    expect(applied.journal).toMatchObject({ preimage: { field: "d27HrZones", present: false } });
    const { d27HrZones, ...other } = applied.snapshot.parent.data;
    expect(d27HrZones).toMatchObject({ coveredMs: 300000 });
    expect(other).toStrictEqual(original.parent.data);
    expect(run("apply")).toBe("already-applied");
    expect(run("verify")).toBe("verified");
    expect(cell.current).toStrictEqual(applied);
    expect(run("reverse")).toBe("reversed");
    expect(run("reverse")).toBe("already-reversed");
    expect(run("verify")).toBe("verified-reversal");
    expect(run("apply")).toBe("conflict");
    expect(cell.current.snapshot).toStrictEqual({ ...original, parent: { ...original.parent, version: original.parent.version + 2 } });
    expect(cell.current.snapshot.parent.data).not.toHaveProperty("d27HrZones");
  });

  it.each(["withdrawal", "version", "receipt", "settings", "journal", "field"] as const)(
    "refuses stale verify or undo on %s conflict", async fault => {
      const { trial, cell } = await pilot();
      expect(trial.run(mode, "apply", signal())).toBe("applied");
      const { context, parent, receipt } = cell.current.snapshot;
      if (fault === "withdrawal") context.withdrawn = true;
      if (fault === "version") parent.version++;
      if (fault === "receipt") receipt.data.object.generation = "123";
      if (fault === "settings") context.settingsVersion++;
      if (fault === "journal") cell.current.journal!.operation = "changed";
      if (fault === "field") delete parent.data.d27HrZones;
      const changed = structuredClone(cell.current);
      for (const action of ["apply", "verify", "reverse"] as const)
        expect(trial.run(mode, action, signal())).toBe("conflict");
      expect(cell.current).toStrictEqual(changed);
    });

  it("leaves the preimage intact on denial and allows separate verification after lost acknowledgment", async () => {
    const { trial, cell, original } = await pilot();
    expect(trial.run("production" as typeof mode, "apply", signal())).toBe("denied");
    expect(trial.run(mode, "delete" as "apply", signal())).toBe("denied");
    expect(trial.run(mode, "apply", AbortSignal.abort())).toBe("interrupted");
    expect(cell.current).toEqual({ snapshot: original });
    trial.run(mode, "apply", signal()); // Discard the acknowledgment.
    expect(trial.run(mode, "verify", signal())).toBe("verified");
    expect(trial.run(mode, "reverse", AbortSignal.abort())).toBe("interrupted");
    expect(trial.run(mode, "verify", signal())).toBe("verified");
  });

  it("keeps the completed assessment bound to its grant, including later withdrawal", async () => {
    const { selected } = intercept();
    const { trial, cell } = await pilot();
    selected[0].context.withdrawn = true;
    expect(trial.run(mode, "apply", signal())).toBe("conflict");
    selected[0].context.withdrawn = false;
    expect(trial.run(mode, "apply", signal())).toBe("conflict");
    expect(cell.current.journal).toBeUndefined();
    const abort = new AbortController();
    const r = open();
    const result = await r.inspect(r.manifest, abort.signal);
    if (result.status !== "complete" || !result.pilot) throw Error();
    abort.abort();
    expect(result.pilot.run(mode, "apply", signal())).toBe("interrupted");
  });

  it("denies competing changes before apply", async () => {
    const { trial, cell } = await pilot();
    cell.current.snapshot.parent.data.publicationStatus = "withdrawn";
    expect(trial.run(mode, "apply", signal())).toBe("conflict");
    expect(cell.current.journal).toBeUndefined();
  });

  it("cannot extend the review deadline or rewind to revive it", async () => {
    vi.useFakeTimers();
    const { trial } = await pilot();
    const start = Date.now();
    vi.setSystemTime(start + 60000);
    expect(trial.run(mode, "apply", signal())).toBe("expired");
    vi.setSystemTime(start);
    expect(trial.run(mode, "apply", signal())).toBe("expired");
  });
});
