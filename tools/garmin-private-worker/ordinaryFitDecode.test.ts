// @vitest-environment node
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { makeZip, original, syntheticFit } from "../../src/lib/garmin/__tests__/fitFixtures";
import { fitLimits } from "../../src/lib/garmin/fitLimits.mjs";
import { createOrdinaryOutdoorFitDecoder } from "./ordinaryFitDecode.mts";

const utcStartMs = Date.UTC(1989, 11, 31) + 1_100_000_000 * 1000;
function fixture(options: Parameters<typeof syntheticFit>[0] = {}) {
  const fit = syntheticFit(options);
  const input = original(makeZip(fit, { method: 8 }));
  const target = { activityId: input.activityId, utcStartMs, cutoff: Date.now() + 5_000 };
  return {
    target, fit, input: {
      original: input, signal: new AbortController().signal, associated: [],
      detail: {
        activityId: input.activityId, startTimeLocal: "fixture", startTimeGMT: new Date(utcStartMs).toISOString().slice(0, -1),
        typeKey: "running", timeZone: "America/New_York", manualActivity: false, isOriginal: true, summaryDTO: {},
      },
      source: { activityId: input.activityId, utcStartMs, environment: "outdoor" as const, manual: false, structured: false },
    },
  };
}
afterEach(() => vi.useRealTimers());
const pinnedSdkOptIn = process.env.P08B_LOCAL_FIT_SDK === "1" && !process.env.CI &&
  !process.env.GITHUB_ACTIONS && !process.env.VERCEL &&
  existsSync(new URL("../garmin-fit-local/node_modules/@garmin/fitsdk/package.json", import.meta.url));

it.runIf(pinnedSdkOptIn)("uses the existing pinned worker with a small in-memory generated ordinary FIT", async () => {
  const f = fixture();
  const result = await createOrdinaryOutdoorFitDecoder(f.target)(f.input);
  expect(result.status).toBe("normalized");
  if (result.status !== "normalized") throw new Error("fixture normalization unavailable");
  expect(result.detail.sessions).toHaveLength(1);
  expect(result.detail.sessions[0]).toMatchObject({ startMs: utcStartMs, sport: "running" });
  expect(result.evidence.fitSha256).toBe(createHash("sha256").update(f.fit).digest("hex"));
  expect(result.evidence.archiveSha256).toBe(createHash("sha256").update(f.input.original.bytes).digest("hex"));
});

it.runIf(pinnedSdkOptIn)("holds device-detected structured, treadmill and multisession recordings rather than normalizing them", async () => {
  for (const fit of [{ structured: true }, { subtype: 1 }, { secondSession: true, reportedSessions: 2 }]) {
    const f = fixture(fit);
    expect(await createOrdinaryOutdoorFitDecoder(f.target)(f.input)).toMatchObject({ status: "held", code: "activity" });
  }
});

it("does not infer outdoor or originality from activity type, and requires exact source binding", async () => {
  const f = fixture();
  const run = createOrdinaryOutdoorFitDecoder(f.target);
  for (const overrides of [
    { source: { ...f.input.source, environment: "unknown" as const } },
    { source: { ...f.input.source, manual: true } }, { source: { ...f.input.source, structured: true } },
    { source: { ...f.input.source, utcStartMs: utcStartMs + 1 } },
    { detail: { ...f.input.detail, isOriginal: undefined } }, { detail: { ...f.input.detail, manualActivity: undefined } },
    { detail: { ...f.input.detail, typeKey: "treadmill_running" } },
    { associated: [{ index: 1, steps: [] }] },
  ]) expect(await run({ ...f.input, ...overrides })).toEqual({ status: "rejected", code: "input" });
});

it.runIf(pinnedSdkOptIn)("rejects a valid archive whose FIT start differs from the authenticated detail and source", async () => {
  const f = fixture();
  const wrong = utcStartMs + 1000;
  const run = createOrdinaryOutdoorFitDecoder({ ...f.target, utcStartMs: wrong });
  expect(await run({ ...f.input,
    detail: { ...f.input.detail, startTimeGMT: new Date(wrong).toISOString().slice(0, -1) },
    source: { ...f.input.source, utcStartMs: wrong },
  })).toEqual({ status: "rejected", code: "input" });
});

it("no decode for malformed or oversized input or already aborted/expired calls", async () => {
  const f = fixture();
  const run = createOrdinaryOutdoorFitDecoder(f.target);
  expect(await run({ ...f.input, original: { ...f.input.original, bytes: new Uint8Array(fitLimits.archiveBytes + 1) } }))
    .toEqual({ status: "rejected", code: "limit" });
  expect(await run({ ...f.input, original: { ...f.input.original, bytes: new Uint8Array([1, 2]) } }))
    .toEqual({ status: "rejected", code: "invalid-archive" });
  const controller = new AbortController();
  controller.abort();
  expect(await run({ ...f.input, signal: controller.signal })).toEqual({ status: "rejected", code: "cancelled" });
  expect(await createOrdinaryOutdoorFitDecoder({ ...f.target, cutoff: Date.now() })(f.input))
    .toEqual({ status: "rejected", code: "timeout" });
});

it("kills on in-flight abort, serializes workers until exit, and rejects late results independently of timers", async () => {
  const f = fixture();
  const run = createOrdinaryOutdoorFitDecoder(f.target);
  const controller = new AbortController();
  const inflight = run({ ...f.input, signal: controller.signal });
  expect(await run(f.input)).toEqual({ status: "rejected", code: "busy" });
  controller.abort();
  expect(await inflight).toEqual({ status: "rejected", code: "cancelled" });

  const late = run(f.input);
  vi.setSystemTime(new Date(f.target.cutoff));
  expect(await late).toEqual({ status: "rejected", code: "timeout" });
});
