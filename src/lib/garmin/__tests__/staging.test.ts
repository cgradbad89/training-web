// @vitest-environment node

import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { createFixtureDetailReader } from "@/utils/workoutDetailFixtures";
import type { NormalizedDetail } from "@/types/workoutDetail";
import { GarminExecution } from "../execution";
import type { GarminAuthority, GarminScope } from "../execution";
import { inspectGarminOriginal } from "../fitIntake";
import { fitDecoder, fitLimits } from "../fitLimits.mjs";
import { normalizeFitProjection, serializeNormalizedFitDetail } from "../fitNormalization";
import { readGarminStagedDetail, stageGarminDetail } from "../staging";
import type { GarminStagingManifest, GarminStagingReader, GarminStagingReceipt, GarminStagingWriter } from "../staging";
import { planGarminStagingCleanup } from "../stagingCleanup";
import type { GarminStagingCleanup } from "../stagingCleanup";
import { completeManifest, exactGeneration, GARMIN_STAGING_LIMITS, partObjectKey, prepareStaging, sha256, verifyDirectory } from "../stagingCodec";
import type { GarminNormalizedResult } from "../stagingCodec";
import { activityFit, fitFrame, makeZip, original } from "./fitFixtures";
import baselineGoldens from "./goldens/staging-v1-2b2ef2ef.json";
import { syntheticStagingStorage } from "./syntheticStagingStorage";

const scope: GarminScope = { uid: "fixture-owner", accountKey: "fixture-account", namespace: "fixture-space", category: "workouts" };
const authority: GarminAuthority = { ...scope, policyVersion: "policy", workerKey: "worker", fence: 1, executionId: "fixture-execution" };
const receiptKey = sha256("fixture receipt");
const fixtureOriginal = original();
const start = 1_100_000_000;

function normalized(count = 2, hr = 129) {
  const result = normalizeFitProjection({
    environment: "outdoor", manual: false,
    sessions: [{ sport: 1, startTime: start, elapsedSeconds: 10, timerSeconds: 10 }],
    events: [{ ordinal: count + 2, timestamp: start, event: 0, eventType: 0 }],
    laps: [],
    records: Array.from({ length: count }, (_, index) => ({
      ordinal: index + 2, timestamp: start, heartRate: hr,
      ...(count === 2 ? {} : { distanceM: index * 1.13, positionLat: index, positionLong: -index }),
    })),
  });
  if (result.status !== "normalized") throw new Error("fixture normalization failed");
  return result;
}

function decoded(records = 2, hr = 129, profile = 21184): GarminNormalizedResult {
  const { detail, evidence } = normalized(records, hr);
  const fitSha256 = sha256(records === 2 && hr === 129 && profile === 21184
    ? activityFit() : JSON.stringify(["fixture FIT", records, hr, profile]));
  return {
    status: "normalized", detail,
    evidence: {
      ...evidence, fitSha256, fitProfileVersion: profile, protocolVersion: 16,
      counts: { definitions: 4, messages: records + 3, fieldValues: records * 2 + 8, records, events: 1, laps: 0, sessions: 1 },
      archiveSha256: sha256(fixtureOriginal.bytes), archiveBytes: 512, compressedBytes: 256, uncompressedBytes: 256,
      parserVersion: fitDecoder.parserVersion, decoderProfileVersion: fitDecoder.profileVersion, decoderCommit: fitDecoder.commit,
    },
  };
}

function receiptFor(result: GarminNormalizedResult): GarminStagingReceipt {
  const { fitSha256, uncompressedBytes, protocolVersion, fitProfileVersion, counts, parserVersion, decoderProfileVersion,
    decoderCommit, normalizedSha256, normalizedBytes, normalizerVersion, clockPolicyVersion, classificationVersion } = result.evidence;
  const evidence = structuredClone({ fitSha256, uncompressedBytes, protocolVersion, fitProfileVersion, counts, parserVersion,
    decoderProfileVersion, decoderCommit, normalizedSha256, normalizedBytes, normalizerVersion, clockPolicyVersion, classificationVersion });
  return {
    scope,
    activityId: fixtureOriginal.activityId,
    jobKey: sha256("fixture job"),
    source: { activityKey: sha256("fixture activity"), sourceDate: "2024-11-08", sourceTimeZone: "America/New_York" },
    evidence,
  };
}

function world(result = decoded()) {
  let time = Date.UTC(2026, 0, 1);
  let fence = authority.fence;
  let enabled = true;
  let verifiedEmail = true;
  const now = () => time;
  const store = syntheticStagingStorage(context => enabled && verifiedEmail &&
    context.authority.fence === fence && context.authority.workerKey === authority.workerKey, now);
  const context = (overrides: Partial<GarminAuthority> = {}, signal?: AbortSignal) => new GarminExecution(
    { ...authority, fence, ...overrides },
    {
      inspect: async () => {
        const binding = { ...scope, credentialVersion: "credential", claimKeyVersion: "claim-version" };
        return {
          owner: { uid: scope.uid, emailVerified: verifiedEmail, email: "folstromjohn@gmail.com" },
          binding, continuity: binding, enabled, policyVersion: authority.policyVersion,
          workerKey: authority.workerKey, fence, leaseUntil: now() + 100_000,
        };
      },
      debit: async () => null,
    }, { now, random: () => 0 }, undefined, signal,
  );
  const candidate = { receiptKey, activityId: fixtureOriginal.activityId, result };
  const receipt = receiptFor(result);
  const writer: GarminStagingWriter = {
    storage: store.storage, authorize: async (_context, key) => key === receiptKey ? receipt : undefined,
  };
  const reader: GarminStagingReader = {
    storage: store.storage, authorize: async (_context, generation) => store.inspect(scope).manifests.has(generation),
  };
  const cleanup: GarminStagingCleanup = {
    authorize: async () => ({ policyVersion: "retention-fixture", minimumAgeMs: 1_000 }), inventory: store.inventory,
  };
  return {
    store, context, candidate, writer, reader, cleanup, receipt, now,
    advance: (ms: number) => { time += ms; },
    fence: () => { fence++; },
    disable: () => { enabled = false; },
    unverify: () => { verifiedEmail = false; },
    stage: (target = writer, execution = context()) => stageGarminDetail(target, execution, candidate),
    read: (generation: string, target = reader) => readGarminStagedDetail(target, context(), generation),
    state: () => store.inspect(scope),
  };
}

async function staged(w: ReturnType<typeof world>, writer = w.writer) {
  const result = await w.stage(writer);
  expect(result).toMatchObject({ status: "staged" });
  if (result.status !== "staged") throw new Error(result.code);
  return result.manifest;
}

function withIntegrity(result: GarminNormalizedResult, detail: NormalizedDetail) {
  const bytes = Buffer.from(serializeNormalizedFitDetail(detail));
  return {
    ...result, detail,
    evidence: { ...result.evidence, normalizedBytes: bytes.length, normalizedSha256: sha256(bytes) },
  };
}

function storedFixture(manifest: GarminStagingManifest, spans: readonly Uint8Array[]) {
  const fixture = world();
  const storage: GarminStagingReader["storage"] = {
    getManifest: async (_context, { generation }) => generation === manifest.generation ? manifest : undefined,
    getExactPart: vi.fn(async (_context, { objectKey, generation }, maxBytes) => {
      const index = manifest.parts.findIndex(part => part.objectKey === objectKey && part.objectGeneration === generation);
      const bytes = spans[index];
      return bytes && bytes.byteLength <= maxBytes ? { generation, bytes } : undefined;
    }),
  };
  const read = () => fixture.read(manifest.generation, {
    authorize: async (_context, generation) => generation === manifest.generation,
    storage,
  });
  return { read, storage };
}

describe("baseline canonical-gzip-spans-v1 interoperability", () => {
  it.each(baselineGoldens.cases)("reads baseline-writer $name bytes under the original generation", async golden => {
    const manifest = golden.manifest as GarminStagingManifest;
    const parts = golden.gzipBase64.map(encoded => Buffer.from(encoded, "base64"));
    expect(baselineGoldens.baseline).toBe("2b2ef2ef05040570cd714cf86c475867ca432bf9");
    expect(manifest).toMatchObject({ manifestVersion: 1, streamSchemaVersion: 1, layoutVersion: "canonical-gzip-spans-v1",
      compressorVersion: "zlib-1.2.12", source: { sourceDate: "2024-11-08", sourceTimeZone: "America/New_York" },
      evidence: { normalizerVersion: "garmin-fit-detail-v1", clockPolicyVersion: "garmin-session-elapsed-v1",
        classificationVersion: "garmin-outdoor-run-v1", parserVersion: "@garmin/fitsdk@21.222.0" } });
    expect(parts.every(part => part.subarray(0, 10).toString("hex") === "1f8b08000000000002ff")).toBe(true);
    const canonical = Buffer.concat(parts.map(part => gunzipSync(part)));
    expect(sha256(canonical)).toBe(manifest.evidence.normalizedSha256);
    expect(canonical.byteLength).toBe(manifest.uncompressedBytes);
    const fixture = storedFixture(manifest, parts);
    const read = await fixture.read();
    expect(read.status).toBe("verified");
    if (read.status !== "verified") throw new Error(read.code);
    expect(read.manifest).toEqual(manifest);
    expect(serializeNormalizedFitDetail(read.detail)).toBe(canonical.toString("utf8"));
    expect(read.detail.sessions[0]).toMatchObject({ elapsedSeconds: golden.elapsed, timerSeconds: golden.elapsed });
    const count = golden.elapsed / golden.interval + 1;
    expect(read.detail.records).toHaveLength(count);
    expect(read.detail.coverage).toMatchObject({ pauseState: "resolved", hr: { validCount: count },
      gps: { validCount: golden.name === "ordinary" ? count : 0 } });
    expect(fixture.storage.getExactPart).toHaveBeenCalledTimes(parts.length);
    for (const part of manifest.parts) {
      expect(fixture.storage.getExactPart).toHaveBeenCalledWith(expect.anything(),
        { objectKey: part.objectKey, generation: part.objectGeneration }, part.compressedBytes);
    }
  });

  it("rejects baseline directory and source drift before requesting any part", async () => {
    const golden = baselineGoldens.cases[1];
    const manifest = golden.manifest as GarminStagingManifest;
    const spans = golden.gzipBase64.map(encoded => Buffer.from(encoded, "base64"));
    expect(spans).toHaveLength(2);
    for (const altered of [{ ...manifest, parts: [...manifest.parts].reverse() },
      { ...manifest, source: { ...manifest.source, sourceDate: "2024-11-09" } }]) {
      const fixture = storedFixture(altered, spans);
      expect(await fixture.read()).toEqual({ status: "failed", code: "integrity" });
      expect(fixture.storage.getExactPart).not.toHaveBeenCalled();
    }
  });

  it("rejects a coherent larger v1 generation longer than six hours", async () => {
    // This injected future-size generation has valid v1 framing, canonical
    // bytes and identity. Only the legacy-size exception could admit its clock.
    const basis = world(decoded(20_000));
    const earlier = await staged(basis);
    expect(earlier.uncompressedBytes).toBeGreaterThan(2 * 1024 * 1024);
    const detail = structuredClone(basis.candidate.result.detail);
    detail.sessions[0].elapsedSeconds = 25_200;
    const canonical = Buffer.from(serializeNormalizedFitDetail(detail));
    const evidence = { ...earlier.evidence, normalizedBytes: canonical.byteLength, normalizedSha256: sha256(canonical) };
    const { counts, ...identityEvidence } = evidence;
    const { definitions, messages, fieldValues, records, sessions, laps, events } = counts;
    const generation = sha256(JSON.stringify(["garmin-staging-v1", earlier.sourceBasis, 1, earlier.layoutVersion,
      earlier.compressorVersion, ...Object.values(identityEvidence), definitions, messages, fieldValues, records, sessions, laps, events]));
    const bytes: Buffer[] = [];
    const partSize = GARMIN_STAGING_LIMITS.partDecodedBytes;
    const directory = Array.from({ length: Math.ceil(canonical.byteLength / partSize) }, (_, ordinal) => {
      const byteOffset = ordinal * partSize;
      const span = canonical.subarray(byteOffset, byteOffset + partSize);
      const gzip = gzipSync(span, { level: 9 });
      gzip[9] = 255;
      bytes.push(gzip);
      return { ordinal, section: "envelope" as const, byteOffset, compressedBytes: gzip.byteLength, uncompressedBytes: span.byteLength,
        sha256: sha256(gzip), objectKey: partObjectKey(scope, generation, ordinal), objectGeneration: String(ordinal + 1) };
    });
    const manifest = completeManifest({ ...earlier, generation, evidence }, directory);
    expect(() => verifyDirectory(manifest, scope, generation)).not.toThrow();
    const fixture = storedFixture(manifest, bytes);
    expect(await fixture.read()).toEqual({ status: "failed", code: "integrity" });
    expect(fixture.storage.getExactPart).toHaveBeenCalledTimes(directory.length);
  });
});

describe("P08c private staging and exact reads", () => {
  it("reproduces canonical bytes across independently gzipped spans and feeds the P06b fixture reader", async () => {
    const w = world(decoded(3000));
    const manifest = await staged(w);
    expect(manifest.parts.length).toBeGreaterThan(1);
    const canonical = Buffer.concat(manifest.parts.map(part => {
      const stored = w.state().objects.get(part.objectKey)!;
      expect(stored.objectGeneration).toBe(part.objectGeneration);
      expect(part.objectGeneration).toMatch(/^900719925474/);
      expect(sha256(stored.bytes)).toBe(part.sha256);
      const bytes = gunzipSync(stored.bytes);
      expect(bytes.byteLength).toBe(part.uncompressedBytes);
      return bytes;
    }));
    expect(canonical.toString()).toBe(serializeNormalizedFitDetail(w.candidate.result.detail));
    expect(sha256(canonical)).toBe(manifest.evidence.normalizedSha256);
    expect(canonical.length).toBe(manifest.evidence.normalizedBytes);
    expect(manifest).toMatchObject({ complete: true, state: "staged", validationState: "verified" });
    expect(manifest).not.toHaveProperty("workoutId");
    expect(manifest).not.toHaveProperty("publicationRevision");
    expect(manifest.evidence).not.toHaveProperty("archiveSha256");

    const identity = { workoutId: "p06b-fixture", activeGeneration: manifest.generation, publicationRevision: 1 };
    const reader = createFixtureDetailReader(() => ({ ...identity, publicationStatus: "published" }), async () => {
      const read = await w.read(manifest.generation);
      if (read.status !== "verified") throw new Error(read.code);
      return { layout: "object", identity, activityScope: "single-session-outdoor-run",
        complete: true, expectedRecords: manifest.evidence.counts.records, envelope: read.detail };
    });
    const projected = await reader.read(identity);
    expect(projected.status).toBe("complete");
    if (projected.status !== "complete") throw new Error("P06b fixture read failed");
    expect(serializeNormalizedFitDetail(projected.detail)).toBe(canonical.toString());
  });

  it("deduplicates different real synthetic ZIP wrappers around the same validated FIT", async () => {
    const fit = activityFit();
    const first = await inspectGarminOriginal(original(makeZip(fit)));
    const second = await inspectGarminOriginal(original(makeZip(fit, { method: 8, dosTime: 256, descriptor: "signed" })));
    if (first.status !== "checked" || second.status !== "checked") throw new Error("fixture FIT was not checked");
    expect(first.evidence.archiveSha256).not.toBe(second.evidence.archiveSha256);
    const result = decoded();
    const w = world({ ...result, evidence: { ...result.evidence, ...first.evidence } });
    const manifest = await staged(w);
    const equivalent = { ...result, detail: { ...result.detail, records: result.detail.records.map(record => ({
      hrBpm: record.hrBpm, tMs: record.tMs, ordinal: record.ordinal,
    })) }, evidence: { ...result.evidence, ...second.evidence } };
    const updated = { ...w.receipt, source: { ...w.receipt.source, sourceUpdatedAt: w.now() } };
    expect(await stageGarminDetail({ ...w.writer, authorize: async () => updated }, w.context(),
      { ...w.candidate, result: equivalent })).toEqual({ status: "staged", manifest });
    expect(w.state().objects.size).toBe(manifest.parts.length);
  });

  it("separates changed measurements and a verified FIT profile change", async () => {
    const w = world();
    const before = await staged(w);
    const changed = decoded(2, 130);
    const profile = decoded(2, 129, 21222);
    const send = (result: GarminNormalizedResult) => stageGarminDetail(
      { ...w.writer, authorize: async () => receiptFor(result) }, w.context(), { ...w.candidate, result },
    );
    const measurements = await send(changed);
    const version = await send(profile);
    if (measurements.status !== "staged" || version.status !== "staged") throw new Error("fixture staging failed");
    expect(new Set([before.generation, measurements.manifest.generation, version.manifest.generation]).size).toBe(3);
    expect(measurements.manifest.evidence.normalizedSha256).not.toBe(before.evidence.normalizedSha256);
    expect(version.manifest.evidence.normalizedSha256).toBe(before.evidence.normalizedSha256);
  });

  it("keeps the normalized digest across an actual generated FIT header profile change", async () => {
    const base = activityFit();
    const fit = fitFrame(base.subarray(14, -2), 21222);
    const ver = await inspectGarminOriginal(original(makeZip(fit)));
    if (ver.status !== "checked") throw new Error("fixture profile was not checked");
    const baseResult = decoded();
    const w = world();
    const previous = await staged(w);
    const changed = { ...baseResult, evidence: { ...baseResult.evidence, ...ver.evidence } };
    const next = await stageGarminDetail({ ...w.writer, authorize: async () => receiptFor(changed) }, w.context(),
      { ...w.candidate, result: changed });
    if (next.status !== "staged") throw new Error(next.code);
    expect(next.manifest.evidence).toMatchObject({ fitProfileVersion: 21222, fitSha256: sha256(fit),
      normalizedSha256: previous.evidence.normalizedSha256 });
    expect(next.manifest.generation).not.toBe(previous.generation);
  });

  it.each(["missing", "corrupt", "wrong-generation", "oversize", "bad-compression", "decoded-size", "extra-member", "zero-padding"] as const)(
    "rejects a %s exact object", async fault => {
      const w = world();
      const manifest = await staged(w);
      const part = manifest.parts[0];
      const stored = w.state().objects.get(part.objectKey)!;
      const get = vi.spyOn(w.store.storage, "getExactPart");
      switch (fault) {
        case "missing": w.state().objects.delete(part.objectKey); break;
        case "corrupt": stored.bytes[0] ^= 1; break;
        case "wrong-generation": get.mockResolvedValue({ generation: "1", bytes: stored.bytes }); break;
        case "oversize": stored.bytes = Buffer.alloc(part.compressedBytes + 1); break;
        case "bad-compression":
        case "extra-member":
        case "zero-padding":
        case "decoded-size": {
          if (fault === "bad-compression") stored.bytes = Buffer.from("not gzip");
          if (fault === "decoded-size") {
            const bytes = gzipSync(Buffer.alloc(part.uncompressedBytes + 1), { level: 9 });
            bytes[9] = 255;
            stored.bytes = bytes;
          }
          if (fault === "extra-member") stored.bytes = Buffer.concat([stored.bytes, gzipSync("")]);
          if (fault === "zero-padding") stored.bytes = Buffer.concat([stored.bytes, Buffer.alloc(4)]);
          const descriptor = { ...part, sha256: sha256(stored.bytes), compressedBytes: stored.bytes.length };
          w.state().manifests.set(manifest.generation, { ...manifest, parts: [descriptor], compressedBytes: stored.bytes.length });
          break;
        }
      }
      expect(await w.read(manifest.generation)).toEqual({ status: "failed", code: "integrity" });
      expect(get).toHaveBeenCalledWith(expect.anything(), {
        objectKey: part.objectKey, generation: part.objectGeneration,
      }, expect.any(Number));
    },
  );

  it("requires canonical generation identities before attempting an object read", async () => {
    const w = world();
    const manifest = await staged(w);
    const get = vi.spyOn(w.store.storage, "getExactPart");
    const part = manifest.parts[0];
    expect(exactGeneration("18446744073709551615")).toBe(true);
    for (const objectGeneration of ["18446744073709551616", "01", "0", 9_007_199_254_740_993n]) {
      expect(exactGeneration(objectGeneration)).toBe(false);
    }
    for (const changes of [{ sourceBasis: sha256("different source") },
      { evidence: { ...manifest.evidence, normalizedSha256: sha256("different content") } },
      { parts: [{ ...part, objectGeneration: "18446744073709551616" }] }]) {
      w.state().manifests.set(manifest.generation, { ...manifest, ...changes });
      expect(await w.read(manifest.generation)).toEqual({ status: "failed", code: "integrity" });
    }
    expect(get).not.toHaveBeenCalled();
  });

  const manifestFaults: [string, (manifest: GarminStagingManifest) => object, ("integrity" | "limit")?][] = [
    ["missing descriptor", m => ({ parts: m.parts.slice(0, -1) })],
    ["reordered descriptors", m => ({ parts: [...m.parts].reverse() })],
    ["unexpected descriptor", m => ({ parts: [...m.parts, m.parts[0]] })],
    ["arbitrary path", m => ({ parts: [{ ...m.parts[0], objectKey: "private/other-owner" }, ...m.parts.slice(1)] })],
    ["unverified", () => ({ validationState: "pending" })],
    ["incomplete", () => ({ complete: false })],
    ["size mismatch", m => ({ compressedBytes: m.compressedBytes + 1 })],
    ["uncompressed mismatch", m => ({ uncompressedBytes: m.uncompressedBytes - 1 })],
    ["normalized digest mismatch", m => ({ evidence: { ...m.evidence, normalizedSha256: sha256("wrong") } })],
    ["wire count mismatch", m => ({ evidence: { ...m.evidence, counts: { ...m.evidence.counts, messages: m.evidence.counts.messages + 1 } } })],
    ["coverage mismatch", m => ({ coverage: { ...m.coverage, hr: { ...m.coverage.hr, validCount: 0 } } })],
    ["part count limit", m => ({ parts: Array(GARMIN_STAGING_LIMITS.parts + 1).fill(m.parts[0]) }), "limit"],
    ["directory size limit", m => ({ parts: [{ ...m.parts[0], objectKey: "a".repeat(GARMIN_STAGING_LIMITS.directoryBytes) }] }), "limit"],
    ["manifest size limit", () => ({ extra: "a".repeat(GARMIN_STAGING_LIMITS.manifestBytes) }), "limit"],
  ];
  it.each(manifestFaults)("rejects %s in a manifest without replacing it", async (_label, corrupt, code = "integrity") => {
    const w = world(decoded(1700));
    const manifest = await staged(w);
    w.state().manifests.set(manifest.generation, { ...manifest, ...corrupt(manifest) });
    const createPart = vi.spyOn(w.store.storage, "createPart");
    expect(await w.read(manifest.generation)).toEqual({ status: "failed", code });
    expect(await w.stage()).toEqual({ status: "failed", code });
    expect(createPart).not.toHaveBeenCalled();
  });
});

describe("P08c receipt admission", () => {
  it("stages exactly 21,600 elapsed seconds and declines one extra millisecond before an upload", async () => {
    const fixture = (elapsedSeconds: number) => {
      const result = decoded();
      result.detail.sessions[0].elapsedSeconds = elapsedSeconds;
      return world(withIntegrity(result, result.detail));
    };
    const exact = fixture(21_600);
    expect(await exact.stage()).toMatchObject({ status: "staged" });
    expect(exact.state().objects.size).toBe(1);
    const over = fixture(21_600.001);
    expect(await over.stage()).toEqual({ status: "failed", code: "limit" });
    expect(over.state().objects.size).toBe(0);
    expect(over.state().manifests.size).toBe(0);
  });

  it("accepts exactly the canonical byte ceiling across all spans and rejects an extra byte or part", () => {
    // Deliberately long numeric encodings at the verified-result seam exercise
    // the byte guard independently of practical FIT channel values.
    const fixture = decoded();
    const { detail } = fixture;
    const count = fitLimits.records;
    detail.events = [];
    for (const coverage of Object.values(detail.coverage)) {
      if (typeof coverage === "object") Object.assign(coverage, { validCount: count, eligibleRecordCount: count, availability: "measured" });
    }
    detail.records = Array.from({ length: count }, (_, index) => ({ ordinal: index, tMs: detail.sessions[0].startMs,
      latDeg: 1, lonDeg: 1, distanceM: 1, speedMps: 1, altitudeM: 1, hrBpm: 1, cadenceSpm: 1, powerW: 1,
      stepLengthM: 1, groundContactMs: 1, verticalOscillationCm: 1, verticalRatioPct: 1 }));
    fixture.evidence.counts = { definitions: 4, messages: count + 2, fieldValues: count * 13 + 6,
      records: count, events: 0, laps: 0, sessions: 1 };
    const longNumber = 1.2345678901234568e-120;
    const delta = String(longNumber).length - 1;
    let extra = fitLimits.normalizedBytes - Buffer.byteLength(serializeNormalizedFitDetail(detail));
    for (const field of ["latDeg", "lonDeg", "altitudeM", "speedMps", "cadenceSpm", "powerW", "stepLengthM", "groundContactMs",
      "verticalOscillationCm", "verticalRatioPct"] as const) {
      for (const record of detail.records) {
        if (extra < delta) break;
        record[field] = longNumber;
        extra -= delta;
      }
    }
    expect(extra).toBeGreaterThanOrEqual(0);
    expect(extra).toBeLessThan(delta);
    for (const row of detail.records.slice(0, extra)) row.hrBpm = 10;
    const exact = withIntegrity(fixture, detail);
    expect(exact.evidence.normalizedBytes).toBe(fitLimits.normalizedBytes);
    const receipt = receiptFor(exact);
    const plan = prepareStaging(scope, receipt.source, receipt.evidence, exact);
    const parts = plan.parts.map(({ descriptor }) => ({ ...descriptor, objectGeneration: "18446744073709551615" }));
    expect(parts).toHaveLength(GARMIN_STAGING_LIMITS.parts);
    expect(parts.every(part => part.uncompressedBytes === GARMIN_STAGING_LIMITS.partDecodedBytes)).toBe(true);
    const manifest = completeManifest(plan.header, parts);
    expect(() => verifyDirectory(manifest, scope, manifest.generation)).not.toThrow();
    expect(() => completeManifest(plan.header, [...parts, parts[0]])).toThrow("limit");
    expect(() => verifyDirectory({ ...manifest, parts: [{ ...parts[0],
      uncompressedBytes: GARMIN_STAGING_LIMITS.partDecodedBytes + 1 }, ...parts.slice(1)] }, scope, manifest.generation)).toThrow("integrity");
    const encodedLimit = (compressedBytes: number) => {
      const resized = [{ ...parts[0], compressedBytes }, ...parts.slice(1)];
      return completeManifest(plan.header, resized);
    };
    expect(() => verifyDirectory(encodedLimit(GARMIN_STAGING_LIMITS.partEncodedBytes), scope, manifest.generation)).not.toThrow();
    expect(() => verifyDirectory(encodedLimit(GARMIN_STAGING_LIMITS.partEncodedBytes + 1), scope, manifest.generation)).toThrow("integrity");

    const storedSize = (value: unknown): number => {
      if (typeof value === "string") return Buffer.byteLength(value) + 1;
      if (typeof value === "number") return 8;
      if (typeof value === "boolean") return 1;
      if (Array.isArray(value)) return value.reduce<number>((sum, row) => sum + storedSize(row), 0);
      return 32 + Object.entries(value as object).reduce((sum, [key, row]) => sum + storedSize(key) + storedSize(row), 0);
    };
    const paddingSize = storedSize("padding") + storedSize("");
    const directoryPadding = GARMIN_STAGING_LIMITS.directoryBytes - storedSize(parts) - paddingSize;
    const paddedDirectory = (n: number) => completeManifest(plan.header, [{ ...parts[0], padding: "x".repeat(n) }, ...parts.slice(1)]);
    expect(() => paddedDirectory(directoryPadding)).not.toThrow();
    expect(() => paddedDirectory(directoryPadding + 1)).toThrow("limit");
    const manifestPadding = GARMIN_STAGING_LIMITS.manifestBytes - 1_024 - storedSize(manifest) - paddingSize;
    const paddedManifest = (n: number) => completeManifest({ ...plan.header, padding: "x".repeat(n) }, parts);
    expect(() => paddedManifest(manifestPadding)).not.toThrow();
    expect(() => paddedManifest(manifestPadding + 1)).toThrow("limit");

    detail.records.at(-1)!.hrBpm = 10;
    const oversized = withIntegrity(fixture, detail);
    expect(oversized.evidence.normalizedBytes).toBe(fitLimits.normalizedBytes + 1);
    expect(() => prepareStaging(scope, receipt.source, receiptFor(oversized).evidence, oversized)).toThrow("limit");
  }, 15_000);

  it.each(["checked", "held", "rejected"] as const)("rejects %s results before storage", async status => {
    const w = world();
    const result = status === "checked" ? { status, evidence: w.candidate.result.evidence } as const
      : status === "held" ? { status, code: "activity" } as const : { status, code: "invalid-fit" } as const;
    expect(await stageGarminDetail(w.writer, w.context(), { ...w.candidate, result })).toEqual({ status: "failed", code: "input" });
    expect(w.state().objects.size).toBe(0);
  });

  it.each(["parserVersion", "decoderProfileVersion", "decoderCommit", "classificationVersion", "normalizerVersion",
    "clockPolicyVersion", "fitProfileVersion", "protocolVersion"] as const)("holds unapproved %s even if attested", async key => {
    const result = decoded();
    const w = world({ ...result, evidence: { ...result.evidence, [key]: "unapproved" } });
    expect(await w.stage()).toEqual({ status: "failed", code: "integrity" });
    expect(w.state().objects.size).toBe(0);
  });

  it("rejects a changed FIT digest or normalized representation despite the original authorized receipt", async () => {
    const w = world();
    const base = w.candidate.result;
    const swapped = { ...base, evidence: { ...base.evidence, fitSha256: sha256("different FIT") } };
    const changed = withIntegrity(base, { ...base.detail, records: base.detail.records.map(r => ({ ...r, hrBpm: 130 })) });
    for (const result of [swapped, changed]) {
      expect(await stageGarminDetail(w.writer, w.context(), { ...w.candidate, result })).toEqual({ status: "failed", code: "denied" });
    }
  });

  it.each(["coverage", "ordinals", "counts", "normalizedSha256", "normalizedBytes"] as const)(
    "rechecks %s independently of the receipt", async field => {
      const result = decoded();
      switch (field) {
        case "coverage": result.detail.coverage.hr.validCount--; break;
        case "ordinals": result.detail.records[1].ordinal = result.detail.records[0].ordinal; break;
        case "counts": result.evidence.counts.records--; break;
        case "normalizedSha256": result.evidence.normalizedSha256 = sha256("wrong"); break;
        case "normalizedBytes": result.evidence.normalizedBytes--; break;
      }
      const w = world(result);
      expect(await w.stage()).toEqual({ status: "failed", code: "integrity" });
    },
  );

  it.each(["records", "normalizedBytes", "archiveBytes", "expandedBytes"] as const)("enforces the %s ceiling before uploads", async field => {
    const result = decoded();
    if (field === "records") result.detail.records = Array(fitLimits.records + 1).fill(result.detail.records[0]);
    if (field === "normalizedBytes") result.evidence.normalizedBytes = fitLimits.normalizedBytes + 1;
    if (field === "archiveBytes") result.evidence.archiveBytes = fitLimits.archiveBytes + 1;
    if (field === "expandedBytes") result.evidence.uncompressedBytes = fitLimits.expandedBytes + 1;
    const w = world(result);
    expect(await w.stage()).toEqual({ status: "failed", code: "limit" });
    expect(w.state().objects.size).toBe(0);
  });

  it("rejects a foreign scope, wrong activity, guessed receipt and ungranted storage operations", async () => {
    const w = world();
    for (const key of ["uid", "accountKey", "namespace"] as const) {
      const execution = w.context({ [key]: "foreign" });
      expect(await w.stage(w.writer, execution)).toEqual({ status: "failed", code: "denied" });
      const writer = { ...w.writer, authorize: async () => ({ ...w.receipt, scope: { ...scope, [key]: "foreign" } }) };
      expect(await w.stage(writer)).toEqual({ status: "failed", code: "denied" });
    }
    for (const request of [{ activityId: "42" }, { receiptKey: sha256("guessed") }]) {
      expect(await stageGarminDetail(w.writer, w.context(), { ...w.candidate, ...request })).toEqual({ status: "failed", code: "denied" });
    }
    const manifest = await staged(w);
    const get = vi.spyOn(w.store.storage, "getManifest");
    expect(await w.read(manifest.generation, { ...w.reader, authorize: async () => false })).toEqual({ status: "failed", code: "denied" });
    expect(await w.read("p08c/path")).toEqual({ status: "failed", code: "input" });
    expect(await w.read(sha256("guessed generation"))).toEqual({ status: "failed", code: "denied" });
    expect(get).not.toHaveBeenCalled();
    const inventory = vi.fn(w.cleanup.inventory);
    expect(await planGarminStagingCleanup({ ...w.cleanup, authorize: async () => undefined, inventory }, w.context()))
      .toEqual({ status: "failed", code: "denied" });
    expect(inventory).not.toHaveBeenCalled();
  });

  it("denies an unverified identity and a disabled acquisition", async () => {
    const w = world();
    const manifest = await staged(w);
    w.unverify();
    expect(await w.read(manifest.generation)).toEqual({ status: "failed", code: "denied" });
    const disabled = world();
    disabled.disable();
    expect(await disabled.stage()).toEqual({ status: "failed", code: "denied" });
  });
});

describe("P08c recovery and retention", () => {
  it.each([0, 1, 2, 3])("resumes after interruption at write %i", async stopAt => {
    const w = world(decoded(3000));
    let attempt = 0;
    const writer = {
      ...w.writer, storage: { ...w.store.storage, async createPart(...args: Parameters<typeof w.store.storage.createPart>) {
        if (attempt++ === stopAt) throw new Error("synthetic private provider body");
        return w.store.storage.createPart(...args);
      } },
    };
    expect(await w.stage(writer)).toEqual({ status: "failed", code: "storage" });
    expect(w.state().manifests.size).toBe(0);
    expect(w.state().objects.size).toBe(stopAt);
    const originals = [...w.state().objects.values()].map(object => object.objectGeneration);
    const finished = await staged(w);
    expect(finished.parts.slice(0, stopAt).map(part => part.objectGeneration)).toEqual(originals);
    expect(await w.stage()).toEqual({ status: "staged", manifest: finished });
  });

  it.each(["part", "manifest"] as const)("recovers a lost %s acknowledgement", async acknowledgement => {
    const w = world();
    const writer = {
      ...w.writer, storage: {
        ...w.store.storage,
        async createPart(...args: Parameters<typeof w.store.storage.createPart>) {
          const response = await w.store.storage.createPart(...args);
          if (acknowledgement === "part") throw new Error("ack lost");
          return response;
        },
        async createComplete(...args: Parameters<typeof w.store.storage.createComplete>) {
          const response = await w.store.storage.createComplete(...args);
          if (acknowledgement === "manifest") throw new Error("ack lost");
          return response;
        },
      },
    };
    expect(await w.stage(writer)).toEqual({ status: "failed", code: "storage" });
    const [object] = w.state().objects.values();
    expect((await staged(w)).parts[0].objectGeneration).toBe(object.objectGeneration);
    expect(w.state().manifests.size).toBe(1);
  });

  it("converges concurrent create-only writes without replacing either objects or manifest", async () => {
    const w = world(decoded(3000));
    const create = vi.spyOn(w.store.storage, "createPart");
    const commit = vi.spyOn(w.store.storage, "createComplete");
    const [left, right] = await Promise.all([w.stage(), w.stage()]);
    if (left.status !== "staged") throw new Error(left.code);
    expect(right).toEqual(left);
    expect(w.state().objects.size).toBe(left.manifest.parts.length);
    expect(w.state().manifests.size).toBe(1);
    expect(create.mock.calls.every(call => call[3] === "0")).toBe(true);
    expect((await Promise.all(commit.mock.results.map(result => result.value))).sort()).toEqual(["conflict", "created"]);
  });

  it("fails closed on an incorrect pre-existing object and never overwrites it", async () => {
    const w = world();
    const writer = { ...w.writer, storage: { ...w.store.storage, createComplete: async () => { throw new Error("lost"); } } };
    expect(await w.stage(writer)).toEqual({ status: "failed", code: "storage" });
    const [object] = w.state().objects.values();
    object.bytes[0] ^= 1;
    const corrupted = object.bytes.slice();
    expect(await w.stage()).toEqual({ status: "failed", code: "integrity" });
    expect(w.state().manifests.size).toBe(0);
    expect([...w.state().objects.values()][0].bytes).toEqual(corrupted);
  });

  it("rejects a stale fence at commit and resumes with the newly authorized fence", async () => {
    const w = world();
    const stale = w.context();
    const writer = {
      ...w.writer, storage: { ...w.store.storage, async createComplete(...args: Parameters<typeof w.store.storage.createComplete>) {
        w.fence();
        return w.store.storage.createComplete(...args);
      } },
    };
    expect(await w.stage(writer, stale)).toEqual({ status: "failed", code: "stale" });
    expect(w.state().manifests.size).toBe(0);
    expect(await w.stage(w.writer, stale)).toEqual({ status: "failed", code: "stale" });
    expect((await staged(w)).parts).toHaveLength(1);
  });

  it.each(["cancelled", "deadline"] as const)("bounds a stalled upload using %s", async failure => {
    const w = world();
    const controller = new AbortController();
    const writer = {
      ...w.writer, storage: { ...w.store.storage, async createPart() {
        if (failure === "cancelled") {
          queueMicrotask(() => controller.abort("synthetic private key and payload"));
          return new Promise<never>(() => {});
        }
        w.advance(30_001);
        return { status: "conflict" as const };
      } },
    };
    expect(await w.stage(writer, w.context({}, controller.signal))).toEqual({ status: "failed", code: failure });
    expect(w.state().manifests.size).toBe(0);
  });

  it("retains every authoritative reference and deletes only an old exact generation in the synthetic store", async () => {
    const w = world(decoded(1700));
    const writer = { ...w.writer, storage: { ...w.store.storage, createComplete: async () => { throw new Error("interrupted"); } } };
    expect(await w.stage(writer)).toEqual({ status: "failed", code: "storage" });
    const [object] = w.state().objects.values();
    const { generation, ordinal, objectGeneration, createdAt } = object;
    const candidate = { generation, ordinal, objectGeneration, createdAt };
    const plan = () => planGarminStagingCleanup(w.cleanup, w.context());
    await expect(plan()).resolves.toMatchObject({ status: "planned", candidates: [] });
    w.advance(1_100);
    await expect(plan()).resolves.toMatchObject({ status: "planned", candidates: [] });
    w.state().jobs.delete(generation);

    for (const references of [w.state().active, w.state().rollback]) {
      references.add(generation);
      await expect(plan()).resolves.toMatchObject({ status: "planned", candidates: [] });
      expect(await w.store.deleteOrphan(w.cleanup, w.context(), "retention-fixture", candidate)).toBe(false);
      references.delete(generation);
    }
    w.state().referencesKnown = false;
    await expect(plan()).resolves.toMatchObject({ status: "planned", candidates: [] });
    w.state().referencesKnown = true;
    const planned = await plan();
    expect(planned).toMatchObject({ status: "planned", candidates: expect.arrayContaining([candidate]) });
    expect(await w.store.deleteOrphan(w.cleanup, w.context(), "retention-fixture", { ...candidate, objectGeneration: "1" })).toBe(false);
    expect(await w.store.deleteOrphan(w.cleanup, w.context(), "old-policy", candidate)).toBe(false);

    const manifest = await staged(w);
    w.state().jobs.delete(generation);
    await expect(plan()).resolves.toMatchObject({ status: "planned", candidates: [] });
    expect(await w.store.deleteOrphan(w.cleanup, w.context(), "retention-fixture", candidate)).toBe(false);
    w.state().manifests.delete(manifest.generation);
    expect(await w.store.deleteOrphan(w.cleanup, w.context(), "retention-fixture", candidate)).toBe(true);
    expect(w.state().objects.has(object.objectKey)).toBe(false);
    const retry = await staged(w);
    expect(retry.generation).toBe(generation);
    expect(retry.parts[ordinal].objectGeneration).not.toBe(objectGeneration);
    expect(await w.store.deleteOrphan(w.cleanup, w.context(), "retention-fixture", candidate)).toBe(false);
  });
});
