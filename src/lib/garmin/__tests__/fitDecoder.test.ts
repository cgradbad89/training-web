// @vitest-environment node

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFixtureDetailReader } from "@/utils/workoutDetailFixtures";
import { decodeGarminOriginal, inspectGarminOriginal } from "../fitIntake";
import { fitLimits } from "../fitLimits.mjs";
import { serializeNormalizedFitDetail, type FitSourceEvidence } from "../fitNormalization";
import { makeZip, original, syntheticFit } from "./fitFixtures";

const start = 1_100_000_000;
const utc = Date.UTC(1989, 11, 31) + start * 1000;
const source: FitSourceEvidence = { environment: "outdoor", manual: false, structured: false };
const optedIn = process.env.P08B_LOCAL_FIT_SDK === "1" && !process.env.CI && !process.env.GITHUB_ACTIONS && !process.env.VERCEL;
const acquisition = (options: Parameters<typeof syntheticFit>[0] = {}) => original(makeZip(syntheticFit(options)));

afterEach(() => vi.unstubAllEnvs());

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
  it("binds the exact FIT to the canonical v1 digest and preserves units, ordinals, missingness and independent clocks", async () => {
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

  it("holds indoor, manual, structured, unsupported sport and unresolved multisession evidence", async () => {
    for (const context of [{ ...source, environment: "indoor" as const }, { ...source, manual: true },
      { ...source, structured: true }, { ...source, environment: "unknown" as const }]) {
      expect(await decodeGarminOriginal(acquisition(), context)).toEqual({ status: "held", code: "activity" });
    }
    for (const options of [{ sport: 2 }, { subtype: 1 }, { subtype: 3 }, { fileType: 6 },
      { secondSession: true }, { reportedSessions: 2 }, { structured: true }]) {
      expect(await decodeGarminOriginal(acquisition(options), source)).toEqual({ status: "held", code: "activity" });
    }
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

  it("enforces wire record and encoded result ceilings on the decode entry point", async () => {
    expect(await decodeGarminOriginal(acquisition({ repeatRecords: fitLimits.records + 1 }), source)).toEqual({
      status: "rejected", code: "limit",
    });
    expect(await decodeGarminOriginal(acquisition({ repeatRecords: 16_000 }), source)).toEqual({
      status: "held", code: "limit",
    });
  });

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
