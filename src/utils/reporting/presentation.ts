import { formatDuration, formatMiles, metersToMiles } from "@/utils/pace";
import type {
  DateRange,
  HistoryEvidence,
  MeasurementDefinition,
  ReportingCoverage,
} from "./contracts";

function civilDay(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const epoch = Date.parse(date);
  return Number.isFinite(epoch) && new Date(epoch).toISOString().slice(0, 10) === date ? epoch : NaN;
}

/** Civil dates are counted independently of midnight UTC offsets or DST. */
export function reportingDateCount(range: DateRange): number | null {
  const days = (civilDay(range.end) - civilDay(range.start)) / 86_400_000 + 1;
  return Number.isInteger(days) && days > 0 ? days : null;
}

export function resolveReportingCoverage(requested: DateRange, evidence: HistoryEvidence): ReportingCoverage {
  if (evidence.resolution === "failed") return { requested, status: "failed" };

  const { covered, revision, source } = evidence;
  if (
    evidence.resolution !== "resolved" ||
    !covered ||
    reportingDateCount(requested) === null ||
    reportingDateCount(covered) === null
  ) {
    return { requested, status: "unknown" };
  }

  const overlaps = covered.start <= requested.end && covered.end >= requested.start;
  if (!overlaps) return { requested, covered, revision, status: "partial" };

  const sourceExhausted = source?.kind === "complete-enumeration"
    ? !("rawCount" in source || "limit" in source)
    : source?.kind === "bounded-query" &&
      Number.isSafeInteger(source.rawCount) && source.rawCount >= 0 &&
      Number.isSafeInteger(source.limit) && source.limit > 0 &&
      source.rawCount < source.limit;
  const complete = evidence.exhaustiveness === "verified" &&
    sourceExhausted && covered.start <= requested.start && covered.end >= requested.end;
  return { requested, covered, revision, status: complete ? "complete" : "partial" };
}

/** First compare evidence. Calculating a change also requires compatible periods and coverage. */
export function sameMeasurementDefinition(a: MeasurementDefinition, b: MeasurementDefinition): boolean {
  return a.source === b.source && a.measure === b.measure && a.unit === b.unit &&
    a.method === b.method && a.methodVersion === b.methodVersion && a.scope === b.scope &&
    a.configurationRevision === b.configurationRevision;
}

export type DistanceDisplayUnit = "mi" | "km";

export function formatRecordedDistance(meters: number, unit: DistanceDisplayUnit): string {
  const value = unit === "km" ? (meters / 1_000).toFixed(2) : formatMiles(metersToMiles(meters));
  return `${value} ${unit}`;
}

export { formatDuration as formatRecordedDuration };
