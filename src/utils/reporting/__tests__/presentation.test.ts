import { expect, it } from "vitest";
import { reportingDateCount, resolveReportingCoverage, sameMeasurementDefinition } from "../presentation";
import type { HistoryEvidence, MeasurementDefinition } from "../contracts";

const requested = { start: "2024-02-28", end: "2024-03-01" };

it("counts civil dates including leap day and across DST, and rejects malformed dates", () => {
  expect(reportingDateCount(requested)).toBe(3);
  expect(reportingDateCount({ start: "2026-03-07", end: "2026-03-09" })).toBe(3);
  expect(reportingDateCount({ start: "2026-02-29", end: "2026-03-01" })).toBeNull();
  expect(reportingDateCount({ start: "2026-11-02", end: "2026-11-01" })).toBeNull();
});

const verified = { resolution: "resolved", covered: requested, exhaustiveness: "verified" } as const;
const enumeration = { ...verified, source: { kind: "complete-enumeration" } } as const;

it("accepts explicitly verified enumeration and verified raw queries below their caps", () => {
  expect(resolveReportingCoverage(requested, enumeration).status).toBe("complete");
  expect(resolveReportingCoverage(requested, { ...enumeration, exhaustiveness: "unknown" }).status).toBe("partial");
  for (const rawCount of [0, 999]) {
    const source = { kind: "bounded-query", rawCount, limit: 1000 } as const;
    expect(resolveReportingCoverage(requested, { ...verified, source }).status).toBe("complete");
    expect(resolveReportingCoverage(requested, { ...verified, source, exhaustiveness: "truncated" }).status).toBe("partial");
  }
});

it("returns partial when source evidence is omitted even if the range and exhaustion claim match", () => {
  expect(resolveReportingCoverage(requested, verified).status).toBe("partial");
});

it.each([1000, 1001])("returns partial for %i raw rows against a cap of 1000", (rawCount) => {
  const source = { kind: "bounded-query", rawCount, limit: 1000 } as const;
  expect(resolveReportingCoverage(requested, { ...verified, source }).status).toBe("partial");
});

it.each<{ label: string; source: unknown }>([
  { label: "dropped raw count", source: { kind: "bounded-query", limit: 1000 } },
  { label: "dropped cap", source: { kind: "bounded-query", rawCount: 1 } },
  { label: "dropped kind", source: { rawCount: 1, limit: 1000 } },
  { label: "null source", source: null },
  { label: "negative count", source: { kind: "bounded-query", rawCount: -1, limit: 1000 } },
  { label: "fractional count", source: { kind: "bounded-query", rawCount: 1.5, limit: 1000 } },
  { label: "NaN count", source: { kind: "bounded-query", rawCount: NaN, limit: 1000 } },
  { label: "coerced count", source: { kind: "bounded-query", rawCount: "1", limit: 1000 } },
  { label: "zero cap", source: { kind: "bounded-query", rawCount: 0, limit: 0 } },
  { label: "infinite cap", source: { kind: "bounded-query", rawCount: 1, limit: Infinity } },
  { label: "fractional cap", source: { kind: "bounded-query", rawCount: 1, limit: 1000.5 } },
  { label: "unsafe cap", source: { kind: "bounded-query", rawCount: 1, limit: Number.MAX_SAFE_INTEGER + 1 } },
  { label: "enumeration mixed with raw query data", source: { kind: "complete-enumeration", rawCount: 1000, limit: 1000 } },
])("returns partial for malformed evidence with $label", ({ source }) => {
  expect(resolveReportingCoverage(requested, { ...verified, source: source as HistoryEvidence["source"] }).status).toBe("partial");
});

it("returns partial when verified evidence covers only part or none of the requested dates", () => {
  for (const covered of [
    { ...requested, start: "2024-02-29" },
    { start: "2024-02-01", end: "2024-02-27" },
    { start: "2024-03-02", end: "2024-03-04" },
  ]) {
    expect(resolveReportingCoverage(requested, { ...enumeration, covered }).status).toBe("partial");
  }
});

it("keeps unknown and failed resolution distinct", () => {
  const evidence = enumeration;
  expect(resolveReportingCoverage(requested, { ...evidence, covered: undefined }).status).toBe("unknown");
  expect(resolveReportingCoverage(requested, { ...evidence, resolution: "pending" }).status).toBe("unknown");
  expect(resolveReportingCoverage(requested, { ...evidence, resolution: "failed" }).status).toBe("failed");
});

it("requires matching method, version, configuration, source, unit and scope before comparing", () => {
  const basis: MeasurementDefinition = {
    source: "Apple Health", measure: "sleep", unit: "hr",
    method: "main-sleep", methodVersion: "v1", scope: "wake-date", configurationRevision: "baseline",
  };
  expect(sameMeasurementDefinition(basis, { ...basis })).toBe(true);
  for (const key of Object.keys(basis) as Array<keyof typeof basis>) {
    expect(sameMeasurementDefinition(basis, { ...basis, [key]: "different" })).toBe(false);
  }
});
