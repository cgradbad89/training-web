import { expect, it } from "vitest";
import { reportingDateCount, resolveReportingCoverage, sameMeasurementDefinition } from "../presentation";
import type { MeasurementDefinition } from "../contracts";

const requested = { start: "2024-02-28", end: "2024-03-01" };

it("counts civil dates including leap day and across DST, and rejects malformed dates", () => {
  expect(reportingDateCount(requested)).toBe(3);
  expect(reportingDateCount({ start: "2026-03-07", end: "2026-03-09" })).toBe(3);
  expect(reportingDateCount({ start: "2026-02-29", end: "2026-03-01" })).toBeNull();
  expect(reportingDateCount({ start: "2026-11-02", end: "2026-11-01" })).toBeNull();
});

it("requires both explicit exhaustion and matching date coverage for a completeness claim", () => {
  const evidence = { resolution: "resolved", covered: requested, exhaustiveness: "verified" } as const;
  expect(resolveReportingCoverage(requested, { ...evidence, source: { rawCount: 999, limit: 1000 } }).status).toBe("complete");
  for (const rawCount of [1000, 1001]) {
    expect(resolveReportingCoverage(requested, { ...evidence, source: { rawCount, limit: 1000 } }).status).toBe("partial");
  }
  expect(resolveReportingCoverage(requested, { ...evidence, exhaustiveness: "unknown" }).status).toBe("partial");
  expect(resolveReportingCoverage(requested, { ...evidence, covered: { ...requested, start: "2024-02-29" } }).status).toBe("partial");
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
