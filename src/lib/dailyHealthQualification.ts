import { appleDailyDefinitions, garminDailyMetrics, type DailyHealthClocks, type DailyHealthCompleteness,
  type DailyHealthMetric, type DailyHealthWindow, type ResolvedDailyHealthCell, type ResolvedHealthDay } from "@/types/dailyHealth";
import { GarminFailure, opaque } from "./garmin/execution";
import { day } from "./garmin/providerResponses";

const dayMs = 86_400_000;
const energy = 50_000;
const intensity = 1_560;
const seconds = dayMs / 1000;
const oneSecondInHours = 1 / 3_600;
const minOffset = -720;
const maxOffset = 840;
const maxInstant = Date.UTC(10_000, 0, 1) - 1;

const rules = {
  steps: ["civil-day", 0, 200_000, true],
  activeKcal: ["civil-day", 0, energy, false],
  restingKcal: ["civil-day", 0, energy, false],
  totalKcal: ["civil-day", 0, energy, false],
  moderateMinutes: ["civil-day", 0, intensity, true],
  vigorousMinutes: ["civil-day", 0, intensity, true],
  weightedMinutes: ["civil-day", 0, 3 * intensity, true],
  restingHr: ["civil-day", 20, 250, true],
  sleepHours: ["main-sleep", oneSecondInHours, 24, false],
  awakeMinutes: ["main-sleep", 0, 1440, false],
  sleepStart: ["main-sleep", 1, maxInstant, true],
  sleepEnd: ["main-sleep", 1, maxInstant, true],
  deepSleepSeconds: ["main-sleep", 0, seconds, true],
  lightSleepSeconds: ["main-sleep", 0, seconds, true],
  remSleepSeconds: ["main-sleep", 0, seconds, true],
  sleepScore: ["main-sleep", 0, 100, true],
  overnightHrv: ["nightly-hrv", 1, 1000, true],
  vo2Max: ["source-date", 1, 150, false],
} as const satisfies Record<DailyHealthMetric, readonly [DailyHealthWindow["kind"], number, number, boolean]>;

export function garminHealthWindow(metric: DailyHealthMetric): DailyHealthWindow {
  return { kind: rules[metric][0] };
}

export function isMainSleepMetric(metric: DailyHealthMetric) {
  return rules[metric][0] === "main-sleep";
}

export function metricNumber(metric: DailyHealthMetric, value: unknown): number | "invalid" | undefined {
  if (value == null) return undefined;
  const [, min, max, integer] = rules[metric];
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max &&
    (!integer || Number.isSafeInteger(value)) ? value : "invalid";
}

export function validHealthInstant(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= maxInstant;
}

function validOffset(offset: number) {
  return Number.isInteger(offset) && offset >= minOffset && offset <= maxOffset;
}

export function validHealthClocks(clocks: DailyHealthClocks, observedAt?: number) {
  return validHealthInstant(clocks.startAt) && validHealthInstant(clocks.endAt) && clocks.endAt > clocks.startAt &&
    (observedAt === undefined || clocks.endAt <= observedAt) &&
    validOffset(clocks.startOffsetMinutes) && validOffset(clocks.endOffsetMinutes);
}

export function localClock(instant: number, offsetMinutes: number): string {
  return new Date(instant + offsetMinutes * 60_000).toISOString();
}

export function garminCivilDayCoverage(clock: DailyHealthClocks | undefined, date: string): DailyHealthCompleteness | "invalid" {
  if (!clock) return "unknown";
  const start = localClock(clock.startAt, clock.startOffsetMinutes);
  const end = localClock(clock.endAt, clock.endOffsetMinutes);
  const nextDay = new Date(Date.parse(date) + dayMs).toISOString().slice(0, 10);
  if (start.slice(0, 10) !== date || end.slice(0, 10) < date ||
      (end.slice(0, 10) > date && end !== nextDay + "T00:00:00.000Z")) return "invalid";
  return start === date + "T00:00:00.000Z" && end === nextDay + "T00:00:00.000Z" ? "complete" : "partial";
}

export function qualifiedGarminValue(metric: DailyHealthMetric, value: number, window: DailyHealthWindow,
  completeness: DailyHealthCompleteness, date: string, qualification?: "precise" | "rounded") {
  if (metricNumber(metric, value) !== value || window.kind !== rules[metric][0]) return false;
  const clocks = window.clocks;
  const duration = clocks && clocks.endAt - clocks.startAt;
  if (window.kind === "civil-day") {
    return (!duration || duration <= 2 * dayMs) && garminCivilDayCoverage(clocks, date) === completeness;
  }
  if (completeness !== "complete") return false;
  if (metric === "vo2Max") return !clocks && (qualification === "precise" ||
    (qualification === "rounded" && Number.isInteger(value)));
  if (!clocks || !duration) return metric === "overnightHrv";
  if (duration > dayMs || localClock(clocks.endAt, clocks.endOffsetMinutes).slice(0, 10) !== date) return false;
  if (metric === "sleepStart") return value === clocks.startAt;
  if (metric === "sleepEnd") return value === clocks.endAt;
  // Normalized fractions must round-trip to a whole source second.
  if (metric === "sleepHours") return value <= duration / 3_600_000 && Math.round(value * 3600) / 3600 === value;
  if (metric === "awakeMinutes") return value < duration / 60_000 && Math.round(value * 60) / 60 === value;
  if (metric.endsWith("SleepSeconds")) return value <= duration / 1000;
  return true;
}

function positiveRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
}

export function sanitizeCell(metric: DailyHealthMetric, date: string, cell: ResolvedDailyHealthCell): ResolvedDailyHealthCell {
  const [unit, garminDefinition] = garminDailyMetrics[metric];
  const definition = cell?.sourceProvider === "garmin" ? garminDefinition : cell?.sourceProvider === "apple"
    ? appleDailyDefinitions[metric as keyof typeof appleDailyDefinitions] : undefined;
  if (!definition || cell.definition !== definition || cell.unit !== unit || cell.sourceDate !== date ||
      !["open", "closed", "unknown"].includes(cell.civilDay) || !["complete", "partial", "unknown"].includes(cell.completeness) ||
      !["civil-day", "main-sleep", "nightly-hrv", "source-date"].includes(cell.window?.kind) ||
      (cell.sourceProvider === "garmin" && cell.window.kind !== garminHealthWindow(metric).kind)) throw new GarminFailure("state");
  const { sourceProvider, civilDay, completeness, observedAt, lastCheckedAt, sourceUpdatedAt,
    observationRevision, qualification } = cell;
  if ([observedAt, lastCheckedAt, sourceUpdatedAt].some(value => value !== undefined && !validHealthInstant(value)) ||
      (observedAt !== undefined && ((lastCheckedAt !== undefined && lastCheckedAt < observedAt) ||
        (sourceUpdatedAt !== undefined && sourceUpdatedAt > observedAt))) ||
      (observationRevision !== undefined && !positiveRevision(observationRevision)) ||
      (qualification !== undefined && (metric !== "vo2Max" || !["precise", "rounded"].includes(qualification)))) {
    throw new GarminFailure("state");
  }
  const raw = cell.window.clocks;
  const clocks = raw && { startAt: raw.startAt, endAt: raw.endAt,
    startOffsetMinutes: raw.startOffsetMinutes, endOffsetMinutes: raw.endOffsetMinutes };
  if (raw !== undefined && (!clocks || !validHealthClocks(clocks, observedAt))) throw new GarminFailure("state");
  const base = { sourceDate: date, sourceProvider, definition, unit, civilDay, completeness,
    observedAt, lastCheckedAt, sourceUpdatedAt, observationRevision, qualification, window: { kind: cell.window.kind, clocks } };
  const { state, value } = cell;
  if (state === "measured" || state === "measuredZero" || state === "stale") {
    if (!Number.isFinite(value) || value < 0 || (state !== "stale" && (state === "measuredZero") !== (value === 0)) ||
        (sourceProvider === "garmin" && (!validHealthInstant(observedAt) || !positiveRevision(observationRevision) ||
          !qualifiedGarminValue(metric, value, cell.window, completeness, date, qualification)))) {
      throw new GarminFailure("state");
    }
    if (state === "stale") {
      if (!validHealthInstant(cell.staleSince) || (observedAt !== undefined && cell.staleSince < observedAt)) {
        throw new GarminFailure("state");
      }
      return { ...base, state, value, staleSince: cell.staleSince };
    }
    return { ...base, state, value };
  }
  if ((state !== "missing" && state !== "failed" && state !== "pending" && state !== "unsupported") || value !== undefined) {
    throw new GarminFailure("state");
  }
  return { ...base, state };
}

const intensityMetrics = ["moderateMinutes", "vigorousMinutes", "weightedMinutes"] as const;

export function weightedIntensity(moderate: number, vigorous: number) {
  return moderate + 2 * vigorous;
}

type WindowEvidence = { completeness: DailyHealthCompleteness; window: DailyHealthWindow };
export function sameCoverage(left: WindowEvidence, right: WindowEvidence) {
  const a = left.window.clocks;
  const b = right.window.clocks;
  return left.completeness === right.completeness && left.window.kind === right.window.kind &&
    a?.startAt === b?.startAt && a?.endAt === b?.endAt &&
    a?.startOffsetMinutes === b?.startOffsetMinutes && a?.endOffsetMinutes === b?.endOffsetMinutes;
}

function readIntensityBasis(input: ResolvedHealthDay, metrics: ResolvedHealthDay["metrics"]) {
  const weighted = metrics.weightedMinutes;
  if (weighted?.state !== "measured" && weighted?.state !== "measuredZero") return undefined;
  const basis = input.intensityBasis;
  if (!basis || basis.projectionRevision !== input.projectionRevision || basis.weightedRevision !== weighted.observationRevision ||
      !validHealthInstant(weighted.lastCheckedAt)) throw new GarminFailure("state");

  const derived = weighted;
  function component(metric: "moderateMinutes" | "vigorousMinutes", raw: ResolvedDailyHealthCell) {
    const cell = sanitizeCell(metric, input.date, raw);
    if (cell.sourceProvider !== "garmin" || (cell.state !== "measured" && cell.state !== "measuredZero") ||
        cell.lastCheckedAt !== derived.lastCheckedAt || !sameCoverage(cell, derived)) throw new GarminFailure("state");
    // Both copies have been reconstructed in canonical field order by sanitizeCell.
    if (metrics[metric] && JSON.stringify(metrics[metric]) !== JSON.stringify(cell)) throw new GarminFailure("state");
    return cell;
  }
  const moderateMinutes = component("moderateMinutes", basis.moderateMinutes);
  const vigorousMinutes = component("vigorousMinutes", basis.vigorousMinutes);
  if (weighted.value !== weightedIntensity(moderateMinutes.value, vigorousMinutes.value)) throw new GarminFailure("state");
  return { weightedRevision: basis.weightedRevision, projectionRevision: basis.projectionRevision, moderateMinutes, vigorousMinutes };
}

export function sanitizeDay(date: string, input: ResolvedHealthDay): ResolvedHealthDay {
  if (!day(date) || input?.date !== date || !opaque(input.policyVersion) || !positiveRevision(input.projectionRevision) ||
      !validHealthInstant(input.projectedAt) || !input.metrics || typeof input.metrics !== "object" ||
      Array.isArray(input.metrics)) throw new GarminFailure("state");
  const metrics: Partial<Record<DailyHealthMetric, ResolvedDailyHealthCell>> = {};
  function readMetric(metric: DailyHealthMetric) {
    if (!Object.hasOwn(input.metrics, metric)) return;
    const cell = sanitizeCell(metric, date, input.metrics[metric]!);
    if ([cell.observedAt, cell.lastCheckedAt, cell.state === "stale" ? cell.staleSince : undefined]
      .some(time => time !== undefined && time > input.projectedAt)) throw new GarminFailure("state");
    metrics[metric] = cell;
  }
  for (const metric of Object.keys(garminDailyMetrics) as DailyHealthMetric[]) {
    if (!intensityMetrics.some(name => name === metric)) readMetric(metric);
  }
  const hasIndependentMetrics = Object.keys(metrics).length > 0;
  let intensityBasis: ResolvedHealthDay["intensityBasis"];
  try {
    for (const metric of intensityMetrics) readMetric(metric);
    intensityBasis = readIntensityBasis(input, metrics);
  } catch (error) {
    const claim = input.metrics.weightedMinutes?.state;
    if (!hasIndependentMetrics || (claim !== "measured" && claim !== "measuredZero") || !(error instanceof GarminFailure)) throw error;
    // Withhold the inconsistent family while retaining independently qualified fields.
    for (const metric of intensityMetrics) delete metrics[metric];
  }
  const raw = input.sleepMembership;
  let sleepMembership: ResolvedHealthDay["sleepMembership"];
  if (raw?.state === "vacant") sleepMembership = { state: "vacant" };
  else if (raw?.state === "assigned") {
    const { startAt, endAt, endOffsetMinutes, sleepSeconds, observationRevision, staleSince } = raw;
    if (!validHealthInstant(startAt) || !validHealthInstant(endAt) || endAt <= startAt || endAt > input.projectedAt || endAt - startAt > dayMs ||
        !validOffset(endOffsetMinutes) ||
        (staleSince !== undefined && (!validHealthInstant(staleSince) || staleSince < endAt || staleSince > input.projectedAt)) ||
        localClock(endAt, endOffsetMinutes).slice(0, 10) !== date || !positiveRevision(observationRevision) ||
        !Number.isSafeInteger(sleepSeconds) || sleepSeconds < 1 || sleepSeconds > (endAt - startAt) / 1000) {
      throw new GarminFailure("state");
    }
    sleepMembership = { state: "assigned", startAt, endAt, endOffsetMinutes, sleepSeconds, observationRevision, staleSince };
  } else if (raw !== undefined) throw new GarminFailure("state");
  const stages: number[] = [];
  for (const [name, cell] of Object.entries(metrics)) {
    const metric = name as DailyHealthMetric;
    if (!isMainSleepMetric(metric) || cell.sourceProvider !== "garmin" || cell.value === undefined) continue;
    const clock = cell.window.clocks;
    const member = sleepMembership;
    if (member?.state !== "assigned" || clock?.startAt !== member.startAt || clock.endAt !== member.endAt ||
        clock.endOffsetMinutes !== member.endOffsetMinutes ||
        (metric === "sleepHours" && (cell.value !== member.sleepSeconds / 3600 || cell.observationRevision !== member.observationRevision)) ||
        (metric === "awakeMinutes" && member.sleepSeconds + Math.round(cell.value * 60) !== (clock.endAt - clock.startAt) / 1000) ||
        (metric.endsWith("SleepSeconds") && cell.value > member.sleepSeconds)) throw new GarminFailure("state");
    if (metric === "sleepHours" && (cell.state === "stale" ? cell.staleSince : undefined) !== member.staleSince) {
      throw new GarminFailure("state");
    }
    if (metric !== "sleepHours" && member.staleSince !== undefined && cell.state !== "stale") {
      metrics[metric] = sanitizeCell(metric, date, { ...cell, state: "pending", value: undefined });
    } else if (metric.endsWith("SleepSeconds") && cell.state !== "stale") {
      stages.push(cell.value);
    }
  }
  const stageSeconds = stages.reduce((sum, value) => sum + value, 0);
  if (sleepMembership?.state === "assigned" && (stageSeconds > sleepMembership.sleepSeconds ||
      (stages.length === 3 && stageSeconds !== sleepMembership.sleepSeconds))) throw new GarminFailure("state");
  return { date, intensityBasis, sleepMembership, policyVersion: input.policyVersion, projectionRevision: input.projectionRevision, projectedAt: input.projectedAt, metrics };
}

/** Select the authoritative supplied revision before qualifying its measurements. */
export function qualifyResolvedHealthDays(days: readonly ResolvedHealthDay[]): ReadonlyMap<string, ResolvedHealthDay> {
  const latest = new Map<string, ResolvedHealthDay>();
  const ambiguous = new Set<string>();
  const invalidOrder = new Set<string>();
  for (const candidate of days) {
    if (!day(candidate?.date)) continue;
    const { date, projectionRevision } = candidate;
    if (!positiveRevision(projectionRevision)) {
      invalidOrder.add(date);
      continue;
    }
    const existing = latest.get(date);
    if (!existing || projectionRevision > existing.projectionRevision) {
      latest.set(date, candidate);
      ambiguous.delete(date);
    } else if (projectionRevision === existing.projectionRevision && candidate !== existing) {
      try {
        if (JSON.stringify(sanitizeDay(date, existing)) !== JSON.stringify(sanitizeDay(date, candidate))) ambiguous.add(date);
      } catch {
        ambiguous.add(date);
      }
    }
  }
  const qualified = new Map<string, ResolvedHealthDay>();
  for (const [date, candidate] of latest) {
    if (invalidOrder.has(date) || ambiguous.has(date)) continue;
    try {
      qualified.set(date, sanitizeDay(date, candidate));
    } catch {
      // A malformed newest revision must not revive an older measurement.
    }
  }
  return qualified;
}

/** For cells returned by sanitizeDay. Coverage requirements belong to each consumer. */
export function qualifyGarminDailyContribution(cell: ResolvedDailyHealthCell | undefined) {
  if (!cell) return { state: "pending" as const };
  if (cell.sourceProvider !== "garmin") return { state: "definitionMismatch" as const };
  const value = cell.state === "measured" || cell.state === "measuredZero" ? cell.value : undefined;
  return { state: cell.state, value, cell };
}

// An exact UTC end can be attributed to at most three local dates under the allowed offsets.
// Each possible date must have a resolved assignment snapshot, even outside the report.
export function possibleSleepDates(endAt: number): string[] {
  const first = Math.floor((endAt + minOffset * 60_000) / dayMs);
  const last = Math.floor((endAt + maxOffset * 60_000) / dayMs);
  const dates: string[] = [];
  for (let index = first; index <= last; index++) {
    dates.push(new Date(index * dayMs).toISOString().split("T")[0]);
  }
  return dates;
}

export function disputedGarminSleepDates(days: Iterable<ResolvedHealthDay>): ReadonlySet<string> {
  const snapshots = [...days];
  const covered = new Set(snapshots.filter(day => day.sleepMembership).map(day => day.date));
  const claims = snapshots.flatMap(day => day.sleepMembership?.state === "assigned"
    ? [{ date: day.date, ...day.sleepMembership }] : []).sort((a, b) => a.startAt - b.startAt);
  const withheld = new Set<string>();
  let furthest: (typeof claims)[number] | undefined;
  for (const claim of claims) {
    // A date has one selected snapshot. Overlapping active claims would be rejected by the writer,
    // including an exact duplicate. Touching intervals can be independent.
    if (furthest && claim.startAt < furthest.endAt) {
      withheld.add(claim.date);
      withheld.add(furthest.date);
    }
    if (!furthest || claim.endAt >= furthest.endAt) furthest = claim;
    if (possibleSleepDates(claim.endAt).some(date => !covered.has(date))) withheld.add(claim.date);
  }
  return withheld;
}
