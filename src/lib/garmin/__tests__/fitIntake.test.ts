// @vitest-environment node

import { createHash } from "node:crypto";
import { URL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { inspectGarminOriginal } from "../fitIntake";
import { fitLimits } from "../fitLimits.mjs";
import { activityFit, definition, fileId, fitFrame, makeZip, original, type ZipOptions } from "./fitFixtures";

const workerControl = vi.hoisted(() => ({ mode: "normal", started: false, errorCode: "" }));
vi.mock("node:worker_threads", async importOriginal => {
  const actual = await importOriginal<typeof import("node:worker_threads")>();
  return {
    ...actual,
    Worker: class extends actual.Worker {
      constructor(url: URL, options: import("node:worker_threads").WorkerOptions) {
        const fixtures: Record<string, string> = {
          crash: "throw new Error('synthetic private payload')",
          spin: "while (true) {}",
          heap: "const live = []; while (true) live.push(new Array(8192).fill(live.length + 0.5));",
        };
        const source = fixtures[workerControl.mode];
        super(source ? new URL("data:text/javascript," + encodeURIComponent(source)) : url, options);
        this.once("online", () => { workerControl.started = true; });
        this.once("error", (error: NodeJS.ErrnoException) => { workerControl.errorCode = error.code ?? ""; });
      }
    },
  };
});

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("Garmin FIT intake preflight", () => {
  it("checks a generated activity in stored and DEFLATE ZIP wrappers with deterministic FIT evidence", async () => {
    const fit = activityFit();
    const stored = makeZip(fit);
    const deflated = makeZip(fit, { method: 8, dosTime: 256, descriptor: "signed" });
    const input = original(stored);
    const first = await inspectGarminOriginal(input);
    expect(first).toMatchObject({ status: "checked", evidence: {
      fitProfileVersion: 21184, fitSha256: digest(fit), archiveSha256: digest(stored),
      uncompressedBytes: fit.length, counts: { records: 2, sessions: 1, events: 1, laps: 0, messages: 5 },
    } });
    expect(await inspectGarminOriginal(input)).toEqual(first);
    expect(await inspectGarminOriginal(original(deflated))).toMatchObject({ status: "checked", evidence: {
      fitSha256: digest(fit), archiveSha256: digest(deflated),
    } });
    expect(digest(stored)).not.toEqual(digest(deflated));
  });

  it("admits an unsigned descriptor and a valid legacy FIT header", async () => {
    const fit = fitFrame(fileId, 21222, 12);
    expect(await inspectGarminOriginal(original(makeZip(fit, { method: 8, descriptor: "unsigned" })))).toMatchObject({
      status: "checked", evidence: { fitProfileVersion: 21222 },
    });
  });

  it.each(["../synthetic.fit", "nested/synthetic.fit", "dir\\synthetic.fit", "C:synthetic.fit", "/synthetic.fit",
    "synthetic.zip"])("rejects member path or type %s", async name => {
    expect(await inspectGarminOriginal(original(makeZip(activityFit(), { name })))).toEqual({
      status: "rejected", code: "unsupported-archive",
    });
  });

  it.each<ZipOptions>([
    { flags: 1 }, { flags: 0x40 }, { attributes: 0xa1ff0000 }, { attributes: 0x20000000 },
    { attributes: 0x10 }, { attributes: 0x400 }, { method: 12 }, { extra: Buffer.from([1, 0, 0, 0]) },
    { extra: Buffer.from([0x75, 0x70, 0, 0]) },
  ])("rejects unsupported entry metadata %j", async options => {
    expect(await inspectGarminOriginal(original(makeZip(activityFit(), options)))).toEqual({
      status: "rejected", code: "unsupported-archive",
    });
  });

  it("rejects multiple entries, inconsistent headers, CRC and truncated/trailing bytes", async () => {
    const fit = activityFit();
    const brokenName = makeZip(fit);
    brokenName[30] = 88;
    const brokenCrc = makeZip(fit);
    brokenCrc[30 + "synthetic.fit".length + 1] ^= 1;
    const wrongDescriptor = makeZip(fit, { method: 8, descriptor: "signed" });
    const centralOffset = wrongDescriptor.readUInt32LE(wrongDescriptor.length - 6);
    wrongDescriptor[centralOffset - 1] ^= 1;
    for (const malformed of [
      makeZip(fit, { count: 2 }), brokenName, brokenCrc, wrongDescriptor,
      makeZip(fit).subarray(0, -2), Buffer.concat([makeZip(fit), Buffer.from([1])]),
      makeZip(fit, { method: 8, trailingCompressed: true }),
      makeZip(fit, { expanded: fit.length + 1 }),
    ]) {
      expect(await inspectGarminOriginal(original(malformed))).toEqual({ status: "rejected", code: "invalid-archive" });
    }
  });

  it("rejects bad FIT CRCs, unsupported profiles, invalid definitions, nested and truncated payloads", async () => {
    const fit = activityFit();
    const badHeader = Buffer.from(fit);
    badHeader[12] ^= 1;
    const badFile = Buffer.from(fit);
    badFile[badFile.length - 1] ^= 1;
    for (const malformed of [badHeader, badFile, fit.subarray(0, -1), makeZip(fit),
      fitFrame(Buffer.from([0, 0])), fitFrame(definition(0, 20, [[3, 0, 2]])),
      fitFrame(Buffer.concat([definition(0, 20, [[3, 1, 2]]), Buffer.from([0, 140])]))]) {
      expect(await inspectGarminOriginal(original(makeZip(malformed)))).toEqual({ status: "rejected", code: "invalid-fit" });
    }
    for (const unsupported of [fitFrame(Buffer.from([0]), 21223), fitFrame(Buffer.from([0x80]))]) {
      expect(await inspectGarminOriginal(original(makeZip(unsupported)))).toEqual({
        status: "rejected", code: "unsupported-fit",
      });
    }
  });

  it("caps actual archive bytes, declared expansion and understated DEFLATE expansion", async () => {
    const exact = Buffer.alloc(fitLimits.archiveBytes);
    expect(await inspectGarminOriginal(original(exact))).toEqual({ status: "rejected", code: "invalid-archive" });
    const oversize = Buffer.alloc(exact.length + 1);
    expect(await inspectGarminOriginal(original(oversize))).toEqual({ status: "rejected", code: "limit" });

    const repeated = Buffer.alloc(256 * 1024);
    for (const [expanded, code] of [[repeated.length, "limit"], [200, "invalid-archive"]] as const) {
      const zip = makeZip(repeated, { method: 8, expanded });
      expect(await inspectGarminOriginal(original(zip))).toEqual({ status: "rejected", code });
    }

    const large = Buffer.alloc(fitLimits.expandedBytes + 65_536);
    let value = 0x1a2b3c4d;
    for (let i = 0; i < 262_144; i++) {
      value ^= value << 13;
      value ^= value >>> 17;
      value ^= value << 5;
      large[i] = value;
    }
    const zip = makeZip(large, { method: 8, expanded: fitLimits.expandedBytes });
    expect(await inspectGarminOriginal(original(zip))).toEqual({ status: "rejected", code: "limit" });
    const atExpandedLimit = makeZip(large.subarray(0, fitLimits.expandedBytes), { method: 8 });
    expect(await inspectGarminOriginal(original(atExpandedLimit))).toEqual({ status: "rejected", code: "invalid-fit" });
    const overExpandedLimit = makeZip(large.subarray(0, fitLimits.expandedBytes + 1), { method: 8 });
    expect(await inspectGarminOriginal(original(overExpandedLimit))).toEqual({ status: "rejected", code: "limit" });
  });

  it.each([
    [18, fitLimits.sessions], [19, fitLimits.laps], [20, fitLimits.records], [21, fitLimits.events],
    [999, fitLimits.messages],
  ])("caps message %i at %i before decoding", async (global, ceiling) => {
    const count = global === 999 ? ceiling - 1 : ceiling;
    const fixture = (n: number) => original(makeZip(fitFrame(Buffer.concat([fileId, definition(0, global, [[3, 1, 2]]), Buffer.alloc(2 * n)]))));
    expect(await inspectGarminOriginal(fixture(count))).toMatchObject({ status: "checked", evidence: { counts: { messages: count + 1 } } });
    expect(await inspectGarminOriginal(fixture(count + 1))).toEqual({ status: "rejected", code: "limit" });
  });

  it("accounts for every array value and definition before decoder allocation", async () => {
    const row = definition(0, 999, [[3, 255, 13]]);
    const definitions = Buffer.concat([fileId, ...Array.from({ length: fitLimits.definitions - 1 }, () => row)]);
    const values = fitLimits.fieldValues - 1;
    const bytes = Buffer.alloc(256 * Math.floor(values / 255));
    const remaining = values % 255;
    const fieldValues = Buffer.concat([fileId, row, bytes, definition(0, 999, [[3, remaining, 13]]), Buffer.alloc(remaining + 1)]);
    const inspect = (data: Buffer) => inspectGarminOriginal(original(makeZip(fitFrame(data))));
    expect(await inspect(definitions)).toMatchObject({ status: "checked", evidence: { counts: { definitions: fitLimits.definitions } } });
    expect(await inspect(Buffer.concat([definitions, row]))).toEqual({ status: "rejected", code: "limit" });
    expect(await inspect(fieldValues)).toMatchObject({ status: "checked", evidence: { counts: { fieldValues: fitLimits.fieldValues } } });
    expect(await inspect(Buffer.concat([fieldValues, Buffer.alloc(remaining + 1)]))).toEqual({ status: "rejected", code: "limit" });
  });

  it("retires workers on cancellation and deadline and admits a fresh request after cleanup", async () => {
    const controller = new AbortController();
    const pending = inspectGarminOriginal(original(), { signal: controller.signal });
    expect(await inspectGarminOriginal(original())).toEqual({ status: "rejected", code: "busy" });
    controller.abort(new Error("synthetic private signal reason"));
    const cancelled = { status: "rejected", code: "cancelled" };
    expect(await pending).toEqual(cancelled);
    expect(await inspectGarminOriginal(original(), { signal: controller.signal })).toEqual(cancelled);
    expect(await inspectGarminOriginal(original(), { timeoutMs: 1 })).toEqual({ status: "rejected", code: "timeout" });
    expect(await inspectGarminOriginal(original())).toMatchObject({ status: "checked" });
  });

  it("sanitizes a crashing worker and releases the admission slot", async () => {
    workerControl.mode = "crash";
    try {
      expect(await inspectGarminOriginal(original())).toEqual({ status: "rejected", code: "worker" });
    } finally {
      workerControl.mode = "normal";
    }
    expect(await inspectGarminOriginal(original())).toMatchObject({ status: "checked" });
  });
  it.each([
    ["spin", "timeout"],
    ["heap", "worker"],
  ])("terminates a running worker on %s exhaustion", async (mode, code) => {
    workerControl.started = false;
    workerControl.errorCode = "";
    workerControl.mode = mode;
    try {
      const timeoutMs = mode === "spin" ? 750 : fitLimits.timeoutMs;
      expect(await inspectGarminOriginal(original(), { timeoutMs })).toEqual({ status: "rejected", code });
      expect(workerControl.started).toBe(true);
      if (mode === "heap") expect(workerControl.errorCode).toBe("ERR_WORKER_OUT_OF_MEMORY");
    } finally {
      workerControl.mode = "normal";
    }
    expect(await inspectGarminOriginal(original())).toMatchObject({ status: "checked" });
  }, 10_000);
});
