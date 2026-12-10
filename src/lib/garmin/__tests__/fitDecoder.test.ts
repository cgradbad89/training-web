// @vitest-environment node

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFixtureDetailReader } from "@/utils/workoutDetailFixtures";
import { decodeGarminOriginal, inspectGarminOriginal } from "../fitIntake";
import { fitLimits } from "../fitLimits.mjs";
import { serializeNormalizedFitDetail, type FitSourceEvidence } from "../fitNormalization";
import { definition, fileId, fitFrame, makeZip, original } from "./fitFixtures";

const start = 1_100_000_000;
const utc = Date.UTC(1989, 11, 31) + start * 1000;
const source: FitSourceEvidence = { environment: "outdoor", manual: false, structured: false };
const optedIn = process.env.P08B_LOCAL_FIT_SDK === "1" && !process.env.CI && !process.env.GITHUB_ACTIONS && !process.env.VERCEL;
const sessionFields = [[254, 2, 0x84], [253, 4, 0x86], [2, 4, 0x86], [5, 1, 0], [6, 1, 0],
  [7, 4, 0x86], [8, 4, 0x86], [9, 4, 0x86], [25, 2, 0x84], [26, 2, 0x84]];
const lapFields = [[254, 2, 0x84], [253, 4, 0x86], [2, 4, 0x86], [7, 4, 0x86], [8, 4, 0x86], [9, 4, 0x86]];
const eventFields = [[253, 4, 0x86], [0, 1, 0], [1, 1, 0], [4, 1, 2]];
const recordFields = [[253, 4, 0x86], [0, 4, 0x85], [1, 4, 0x85], [5, 4, 0x86],
  [3, 1, 2], [2, 2, 0x84], [78, 4, 0x86], [6, 2, 0x84], [73, 4, 0x86],
  [4, 1, 2], [53, 1, 2], [7, 2, 0x84], [85, 2, 0x84], [41, 2, 0x84], [39, 2, 0x84], [83, 2, 0x84]];
const activityFields = [[253, 4, 0x86], [1, 2, 0x84]];
const absent = 0xffffffff;
const noCoordinate = 0x7fffffff;

function data(local: number, fields: number[][], values: number[]) {
  const bytes = Buffer.alloc(1 + fields.reduce((sum, [, width]) => sum + width, 0));
  bytes[0] = local;
  let offset = 1;
  for (const [i, [, width, type]] of fields.entries()) {
    if (type === 0x85) bytes.writeIntLE(values[i], offset, width);
    else bytes.writeUIntLE(values[i], offset, width);
    offset += width;
  }
  return bytes;
}

type FixtureOptions = {
  distance?: number; sport?: number; subtype?: number; reportedSessions?: number;
  secondSession?: boolean; reverseRecords?: boolean; ambiguousPause?: boolean;
  repeatRecords?: number; structured?: boolean; fileType?: number; profile?: number;
};

function syntheticFit({
  distance = 2221, sport = 1, subtype = 0, reportedSessions = 1, secondSession = false,
  reverseRecords = false, ambiguousPause = false, repeatRecords, structured = false, fileType = 4,
  profile = 21222,
}: FixtureOptions = {}) {
  const summary = (index: number) => data(0, sessionFields,
    [index, start, start, sport, subtype, 10250, 8250, distance, 1, 1]);
  const timer = (time: number, type: number, group = 0) => data(2, eventFields, [start + time, 0, type, group]);
  const denseRecord = data(3, recordFields,
    [start, 0, -(2 ** 30), 0, 0, 2480, 2475, 4200, 0, 82, 64, 0, 11350, 2330, 860, 740]);
  const sparseRecord = (time: number, meters: number, hr: number) => data(3, recordFields,
    [start + time, noCoordinate, noCoordinate, meters, hr, 2480, absent, 3210, absent, 255, 255,
      65535, 65535, 65535, 65535, 65535]);
  const records = [denseRecord, sparseRecord(0, 420, 140), sparseRecord(2, absent, 141),
    sparseRecord(4, 210, 142), sparseRecord(10, distance, 143)];
  const unknown = [[0, 1, 2]];
  const sessionRows = secondSession ? [summary(7), summary(8)] : [summary(7)];
  const id = Buffer.from(fileId);
  id[id.length - 1] = fileType;
  return fitFrame(Buffer.concat([
    id, definition(0, 18, sessionFields), ...sessionRows,
    definition(1, 19, lapFields), data(1, lapFields, [1, start, start, 10250, 8250, distance]),
    definition(2, 21, eventFields), timer(0, 0),
    definition(4, 999, unknown), data(4, unknown, [1]),
    definition(3, 20, recordFields),
    ...(repeatRecords === undefined ? reverseRecords ? records.reverse() : records :
      Array.from({ length: repeatRecords }, () => denseRecord)),
    timer(3, 1), timer(5, 0, ambiguousPause ? 7 : 0), timer(10, 4),
    ...(structured ? [definition(5, 26, [[6, 2, 0x84]]), data(5, [[6, 2, 0x84]], [0])] : []),
    definition(6, 34, activityFields), data(6, activityFields, [start, reportedSessions]),
  ]), profile);
}

const acquisition = (options: FixtureOptions = {}) => original(makeZip(syntheticFit(options)));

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
