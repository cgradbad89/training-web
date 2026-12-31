// @vitest-environment node

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFixtureDetailReader } from "@/utils/workoutDetailFixtures";
import { decodeGarminOriginal, inspectGarminOriginal } from "../fitIntake";
import { fitLimits } from "../fitLimits.mjs";
import { serializeNormalizedFitDetail, type FitSourceEvidence } from "../fitNormalization";
import { fitActivityHold } from "../fitSdkDecoder.mjs";
import { makeZip, original, recordingFit, syntheticFit } from "./fitFixtures";

const start = 1_100_000_000;
const utc = Date.UTC(1989, 11, 31) + start * 1000;
const source: FitSourceEvidence = { environment: "outdoor", manual: false, structured: false };
const optedIn = process.env.P08B_LOCAL_FIT_SDK === "1" && !process.env.CI && !process.env.GITHUB_ACTIONS && !process.env.VERCEL;
const acquisition = (options: Parameters<typeof syntheticFit>[0] = {}) => original(makeZip(syntheticFit(options)));

afterEach(() => vi.unstubAllEnvs());

it.each([
  ["strength", { sport: 10, subSport: 20 }, 1, true, source],
  ["pilates", { sport: 4, subSport: 44 }, 1, false, source],
  ["pilates", { sport: 10, subSport: 44 }, 1, false, source],
  ["treadmill", { sport: 1, subSport: 1 }, 1, false, { ...source, environment: "indoor" }],
  ["structured-running", { sport: 1, subSport: 0 }, 1, true, source],
  ["structured-running", { sport: 1, subSport: 0 }, 1, false, { ...source, structured: true }],
  ["multisession", { sport: 1, subSport: 0 }, 2, false, source],
] as const)("returns the %s FIT hold reason with the SDK disabled", (reason, session, reported, workout, context) => {
  expect(fitActivityHold(context, session, reported, workout)).toEqual({ status: "held", code: "activity", reason });
});

it("keeps source-unknown running held and sends ordinary outdoor running to normalization without the SDK", () => {
  const session = { sport: 1, subSport: 0 };
  expect(fitActivityHold({ ...source, environment: "unknown" }, session, 1, false)).toEqual({ status: "held", code: "activity" });
  expect(fitActivityHold(source, session, undefined, false)).toEqual({ status: "held", code: "activity" });
  expect(fitActivityHold(source, session, 1, false)).toBeUndefined();
});

it.each(["CI", "GITHUB_ACTIONS", "VERCEL", "NODE_ENV", "P08B_LOCAL_FIT_SDK"])(
  "keeps SDK execution disabled under %s", async key => {
    vi.stubEnv("P08B_LOCAL_FIT_SDK", "1");
    vi.stubEnv(key, key === "NODE_ENV" ? "production" : key === "P08B_LOCAL_FIT_SDK" ? "" : "1");
    expect(await decodeGarminOriginal(acquisition(), source)).toEqual({
      status: "rejected", code: "decoder-unavailable",
    });
  },
);

describe.runIf(optedIn)("P08b local SDK end-to-end", () => {
  it("decodes original Session dynamics once in W, m, ms, cm and percentage points", async () => {
    const result = await decodeGarminOriginal(acquisition({ sessionDynamics: true }), source);
    if (result.status !== "normalized") throw Error("Expected a normalized session");
    expect(result.detail.sessions[0]).toMatchObject({
      avgPowerW: 0, maxPowerW: 350, stepLengthM: 1.135, groundContactMs: 233,
      verticalOscillationCm: 8.6, verticalRatioPct: 7.4,
    });
  });

  it.each([
    ["pilates", 4, 44], ["strength", 10, 20], ["hiit", 62, 0], ["cycling", 2, 0],
    ["treadmill_run", 1, 1], ["outdoor_run", 1, 0], ["trail_run", 1, 3],
  ] as const)("extracts only single-session kcal from a lapless %s original", async (kind, sport, subtype) => {
    const { decodeRunOriginal, decodeAddedOriginal } = await import("../../../../tools/garmin-private-worker/ordinaryFitDecode.mts");
    const input = acquisition({ sport, subtype, kcal: [496, 62], missingLap: true });
    const args = [input.bytes, Date.now() + 5000, new AbortController().signal] as const;
    const clocks = { start: utc, elapsed: 10.25, timer: 8.25, meters: 22.21 };
    const result = kind === "outdoor_run" || kind === "trail_run"
      ? await decodeRunOriginal(...args, { ...clocks, kind })
      : await decodeAddedOriginal(...args, { ...clocks, kind });
    expect(result).toMatchObject({ state: "verified", energy: { totalKcal: 496, restingKcal: 62,
      fitProfileVersion: 21222, fitSha256: expect.stringMatching(/^[a-f0-9]{64}$/) }, detail: { laps: [] } });
  });

  async function checkRunProfile() {
    const { decodeRunOriginal, decodeAddedOriginal } = await import("../../../../tools/garmin-private-worker/ordinaryFitDecode.mts");
    const clocks = { start: utc, elapsed: 10.25, timer: 8.25, meters: 22.21 };
    const signal = new AbortController().signal;
    for (const [kind, sport, subtype] of [
      ["pilates", 4, 44], ["strength", 10, 20], ["hiit", 62, 0], ["cycling", 2, 0], ["treadmill_run", 1, 1],
    ] as const) {
      const file = acquisition({ sport, subtype, profile: 21210, missingLap: true });
      expect(await decodeAddedOriginal(file.bytes, Date.now() + 5000, signal, { ...clocks, kind }))
        .toMatchObject({ state: "verified", detail: { laps: [] } });
    }
    const road = acquisition({ profile: 21184, missingLap: true });
    expect(await decodeRunOriginal(road.bytes, Date.now() + 5000, signal, { ...clocks, kind: "outdoor_run" }, true))
      .toMatchObject({ state: "verified", detail: { laps: [] } });
    const input = acquisition({ structured: true, profile: 21210, subtype: 45 });
    expect(await inspectGarminOriginal(input)).toMatchObject({ code: "unsupported-fit" });
    const result = await decodeRunOriginal(input.bytes, Date.now() + 5000, new AbortController().signal,
      { kind: "virtual_run", start: utc, elapsed: 10.25, timer: 8.25, meters: 24 });
    expect(result).toMatchObject({ state: "verified", structured: true, route: "none", distanceSource: "corrected",
      detail: { laps: [{ distanceM: 22.21, lapIndex: 1 }] } });
  }

  it("binds the exact FIT to the canonical v1 digest and preserves units, ordinals, missingness and independent clocks", async () => {
    await checkRunProfile();
    const fit = syntheticFit();
    const zip = makeZip(fit, { method: 8 });
    const result = await decodeGarminOriginal(original(zip), source);
    expect(result.status).toBe("normalized");
    if (result.status !== "normalized") throw new Error("synthetic normalization did not complete");
    const { detail, evidence } = result;
    const canonical = serializeNormalizedFitDetail(detail);
    expect(evidence).toMatchObject({
      fitSha256: createHash("sha256").update(fit).digest("hex"),
      archiveSha256: createHash("sha256").update(zip).digest("hex"),
      normalizedSha256: createHash("sha256").update(canonical).digest("hex"),
      normalizedBytes: Buffer.byteLength(canonical),
      fitProfileVersion: 21222, parserVersion: "@garmin/fitsdk@21.222.0", decoderProfileVersion: "21.222.0",
      decoderCommit: "76389067bafab17e2b75b98332a75c20d7699ff5",
    });
    expect(detail.records[0]).toEqual({
      ordinal: 5, tMs: utc, latDeg: 0, lonDeg: -90, distanceM: 0, speedMps: 0,
      altitudeM: -5, cadenceSpm: 165, powerW: 0, stepLengthM: 1.135, groundContactMs: 233,
      verticalOscillationCm: 8.6, verticalRatioPct: 7.4,
    });
    expect(detail.records[1]).toEqual({
      ordinal: 6, tMs: utc, distanceM: 4.2, altitudeM: -4, speedMps: 3.21, hrBpm: 140,
    });
    expect(detail.records[2]).not.toHaveProperty("distanceM");
    expect(detail.sessions[0]).toMatchObject({
      sessionIndex: 7, sport: "running", startMs: utc, summaryTimestampMs: utc,
      timerSeconds: 8.25, elapsedSeconds: 10.25, recordedDistanceM: 22.21,
    });
    expect(detail.laps[0]).toMatchObject({ lapIndex: 1, sessionIndex: 7, derivedEndMs: utc + 10250 });
    expect(detail.pauseIntervals).toEqual([
      { fromMs: utc + 3000, toMs: utc + 5000, fromEventOrdinal: 10, toEventOrdinal: 11 },
    ]);
    expect(detail.coverage).toMatchObject({ pauseState: "resolved", hr: { validCount: 4 }, gps: { validCount: 1 } });

    const identity = { workoutId: "synthetic-only", activeGeneration: "fit-v1", publicationRevision: 1 };
    const reader = createFixtureDetailReader(() => ({ ...identity, publicationStatus: "published" }), async () => ({
      identity, activityScope: "single-session-outdoor-run", complete: true,
      expectedRecords: detail.records.length, layout: "object", envelope: detail,
    }));
    expect(await reader.read(identity)).toMatchObject({ status: "complete",
      projection: { distanceBreaks: [{ ordinal: 8, reset: true, afterMissing: true }], mileHR: { status: "unavailable" } },
    });
  });

  it("is deterministic across repetition and ZIP wrappers and changes both content digests when a measurement changes", async () => {
    const result = await decodeGarminOriginal(acquisition(), source);
    expect(result.status).toBe("normalized");
    if (result.status !== "normalized") throw new Error("synthetic normalization did not complete");
    expect(await decodeGarminOriginal(acquisition(), source)).toEqual(result);
    const wrapped = await decodeGarminOriginal(original(makeZip(syntheticFit(), { method: 8, dosTime: 128 })), source);
    expect(wrapped).toMatchObject({ status: "normalized", evidence: {
      fitSha256: result.evidence.fitSha256, normalizedSha256: result.evidence.normalizedSha256,
    } });
    const changed = await decodeGarminOriginal(acquisition({ distance: 2222 }), source);
    expect(changed.status).toBe("normalized");
    if (changed.status !== "normalized") throw new Error("changed fixture did not complete");
    expect(changed.evidence.fitSha256).not.toEqual(result.evidence.fitSha256);
    expect(changed.evidence.normalizedSha256).not.toEqual(result.evidence.normalizedSha256);
  });

  it("preserves unresolved timer evidence and distinguishes the file profile from the decoder profile", async () => {
    expect(await decodeGarminOriginal(acquisition({ ambiguousPause: true, profile: 21184 }), source)).toMatchObject({
      status: "normalized",
      detail: { pauseIntervals: [], coverage: { pauseState: "unresolved" }, events: expect.arrayContaining([
        { ordinal: 11, tMs: utc + 5000, type: "timer", eventType: "start" },
      ]) },
      evidence: { fitProfileVersion: 21184, decoderProfileVersion: "21.222.0" },
    });
  });

  it.each([
    ["zero length", [3, 3], "normalized"],
    ["negative length", [5, 3], "held"],
    ["outside the session", [9, 11, 11], "normalized"],
    ["contradictory clock", [3, 7], "normalized"],
  ] as const)("does not emit a %s timer pair", async (_, pauseTimes, status) => {
    const result = await decodeGarminOriginal(acquisition({ pauseTimes }), source);
    if (status === "held") {
      expect(result).toEqual({ status: "held", code: "measurements" });
    } else {
      expect(result).toMatchObject({
        status: "normalized",
        detail: { pauseIntervals: [], coverage: { pauseState: "unresolved" } },
      });
    }
  });

  it("holds indoor, manual, unknown and unsupported evidence", async () => {
    for (const context of [{ ...source, environment: "indoor" as const }, { ...source, manual: true },
      { ...source, environment: "unknown" as const }]) {
      expect(await decodeGarminOriginal(acquisition(), context)).toEqual({ status: "held", code: "activity" });
    }
    expect(await decodeGarminOriginal(acquisition({ sport: 2 }), source))
      .toEqual({ status: "held", code: "activity", reason: "cycling" });
    for (const options of [{ subtype: 3 }, { fileType: 6 }]) {
      expect(await decodeGarminOriginal(acquisition(options), source)).toEqual({ status: "held", code: "activity" });
    }
  });

  it.each([
    ["strength", { sport: 10, subtype: 20, routeLess: true, structured: true }],
    ["pilates", { sport: 4, subtype: 44, routeLess: true }],
    ["treadmill", { subtype: 1, routeLess: true }],
    ["structured-running", { structured: true }],
    ["multisession", { secondSession: true }],
    ["multisession", { reportedSessions: 2 }],
  ] as const)("holds %s with a class reason and no measurement payload", async (reason, options) => {
    expect(await decodeGarminOriginal(acquisition(options), source)).toEqual({ status: "held", code: "activity", reason });
  });

  it("holds externally confirmed structured running even without FIT workout steps", async () => {
    expect(await decodeGarminOriginal(acquisition(), { ...source, structured: true }))
      .toEqual({ status: "held", code: "activity", reason: "structured-running" });
  });

  it("rejects corrupt, truncated and out-of-order inputs without bytes, measurements or identifiers", async () => {
    const fit = syntheticFit();
    const corrupt = Buffer.from(fit);
    corrupt[corrupt.length - 1] ^= 1;
    for (const invalid of [corrupt, fit.subarray(0, -1)]) {
      expect(await decodeGarminOriginal(original(makeZip(invalid, { name: "private-synthetic-585858.fit" })), source))
        .toEqual({ status: "rejected", code: "invalid-fit" });
    }
    expect(await decodeGarminOriginal(acquisition({ reverseRecords: true }), source)).toEqual({
      status: "held", code: "measurements",
    });
  });

  it("enforces the exact wire-record ceiling and six-hour session clock", async () => {
    const elapsed = fitLimits.elapsedSeconds;
    const samples = Array.from({ length: fitLimits.records }, (_, i) => Math.floor(i * elapsed / fitLimits.records));
    const generate = (elapsed: number) => original(makeZip(recordingFit({ start, elapsed, samples }).fit, { method: 8 }));
    expect(await decodeGarminOriginal(generate(elapsed), source)).toMatchObject({ status: "normalized", evidence: {
      counts: { records: fitLimits.records },
    } });
    expect(await decodeGarminOriginal(acquisition({ repeatRecords: fitLimits.records + 1 }), source)).toEqual({
      status: "rejected", code: "limit",
    });
    expect(await decodeGarminOriginal(generate(elapsed + 0.001), source)).toEqual({
      status: "held", code: "limit",
    });
  }, 12_000);

  it("retires a cancelled or expired decode before allowing another result", async () => {
    const controller = new AbortController();
    const pending = decodeGarminOriginal(acquisition(), source, { signal: controller.signal });
    controller.abort(new Error("private synthetic reason"));
    expect(await pending).toEqual({ status: "rejected", code: "cancelled" });
    expect(await decodeGarminOriginal(acquisition(), source, { timeoutMs: 1 })).toEqual({
      status: "rejected", code: "timeout",
    });
    expect(await inspectGarminOriginal(acquisition())).toMatchObject({ status: "checked" });
    expect(await decodeGarminOriginal(acquisition(), source)).toMatchObject({ status: "normalized" });
  });
});
