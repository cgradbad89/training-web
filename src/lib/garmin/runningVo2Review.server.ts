import { garminDailyPath, readGarminDailyResponse, type GarminDailyQuery } from "./dailyHealthEndpoints";
import { normalizeGarminHealthDay } from "./dailyHealthNormalization";
import { shiftCalendarDate } from "./dailyHealthSync";
import { day } from "./providerResponses";
import type { createDailyHealthStore } from "./dailyHealthStore";
import { sanitizeCell, validHealthInstant } from "../dailyHealthQualification";
import { runningVo2Source, type RunningVo2Result, type RunningVo2Revision } from "./runningVo2";

/** Offline H15 candidate only. No transport, credentials, environment switch,
 * worker registration, operational route or database adapter. */
type FixtureWindow = { mode: "synthetic"; firstAuthorizedDate: string; today: string };
export function runningVo2Plan(window?: FixtureWindow) {
  return window?.mode === "synthetic" ? runningRange(window) : null;
}

/** Server-selected Personal API range. Never accept a URL from a caller. */
type RunningWindow = Pick<FixtureWindow, "today" | "firstAuthorizedDate">;
export function runningRange(window: RunningWindow) {
  if (!day(window.firstAuthorizedDate) || !day(window.today) || window.firstAuthorizedDate > window.today) return null;
  const startDate = [shiftCalendarDate(window.today, -2), window.firstAuthorizedDate].sort()[1];
  const query = { endpoint: "runningVo2", startDate, endDate: window.today } as const;
  return { query, path: garminDailyPath(query, 3) };
}

type DatedResult = { sourceDate: string; result: RunningVo2Result };
function qualify(query: GarminDailyQuery, sourceDate: string, observedAt: number,
  rows: readonly Readonly<Record<string, unknown>>[]): RunningVo2Result {
  if (!rows.length) return { status: "missing" };
  const values: ObservationValue[] = [];
  for (const row of rows) {
    const generic = row.generic as Record<string, unknown> | undefined;
    if (!generic || typeof generic !== "object" || Array.isArray(generic)) return { status: "unsupported" };
    // Query scope alone does not qualify sport in the candidate. An explicit
    // conflicting discriminator disqualifies the date, even on a duplicate.
    const sports = [row.sport, generic.sport].filter(v => v !== undefined);
    if (!sports.length || sports.some(sport => sport !== "RUNNING")) return { status: "unsupported" };
    const [metric] = normalizeGarminHealthDay({
      sourceDate, civilDay: "unknown", observedAt, responses: [{ query, rows: [row] }],
    });
    if (metric?.state === "pending" || metric?.state === "missing") return { status: "missing" };
    if (metric?.metric !== "vo2Max" || metric.state !== "measured" || !metric.qualification ||
        metric.window.kind !== "source-date") return { status: "invalid" };
    values.push({ status: "measured", value: metric.value, precision: metric.qualification });
  }
  const first = values[0];
  return values.some(other => other.value !== first.value || other.precision !== first.precision)
    ? { status: "conflict" } : first;
}
type ObservationValue = Extract<RunningVo2Result, { status: "measured" }>;

function groupDates(query: GarminDailyQuery, rows: readonly Readonly<Record<string, unknown>>[]) {
  const grouped = new Map<string, typeof rows>();
  for (const row of rows) {
    const generic = row.generic as Record<string, unknown> | undefined;
    const date = generic?.calendarDate ?? row.calendarDate;
    if (!day(date) || date < query.startDate || date > query.endDate ||
        (row.calendarDate !== undefined && row.calendarDate !== date) ||
        (generic?.calendarDate !== undefined && generic.calendarDate !== date)) throw Error("Ambiguous source date");
    grouped.set(date, [...grouped.get(date) ?? [], row]);
  }
  return grouped;
}

/** Consume supplied fixture bytes only. Invalid envelopes fail the window.
 * A valid date's evidence cannot fill another day. A null payload models 204. */
export function reviewRunningVo2(window: FixtureWindow, observedAt: number, bytes: Uint8Array | null): DatedResult[] {
  if (window?.mode !== "synthetic") throw Error("Invalid VO₂ review scope");
  return decodeRunningWindow(window, observedAt, bytes);
}

export function decodeRunningWindow(window: RunningWindow, observedAt: number, bytes: Uint8Array | null, requireUnits = false): DatedResult[] {
  const plan = runningRange(window);
  if (!plan || !validHealthInstant(observedAt)) throw Error("Invalid VO₂ review scope");
  const { query } = plan;
  const dates: string[] = [];
  for (let date = query.startDate; ; date = shiftCalendarDate(date, 1)) {
    dates.push(date);
    if (date === query.endDate) break;
  }
  try {
    if (bytes && bytes.length > 64 * 1024) throw Error("Response limit");
    const { rows } = readGarminDailyResponse(query, bytes);
    // Conservative acceptance contract pending provider qualification. An
    // explicit date, sport and unit must agree on every candidate row.
    if (requireUnits) for (const row of rows) {
      const generic = row.generic as Record<string, unknown> | undefined;
      const units = [generic?.vo2MaxUnit, generic?.unit, row.vo2MaxUnit, row.unit].filter(u => u !== undefined);
      if (!units.length || units.some(u => u !== runningVo2Source.unit)) throw Error("Unconfirmed units");
    }
    const grouped = groupDates(query, rows);
    return dates.map(sourceDate => ({
      sourceDate, result: qualify(query, sourceDate, observedAt, grouped.get(sourceDate) ?? []),
    }));
  } catch {
    return dates.map(sourceDate => ({ sourceDate, result: { status: "failed" } }));
  }
}

/** The new definition requires explicit sport in addition to query scope.
 * Never reinterpret an older policy's generic or query-only cell as H15. */
export const runningVo2Policy = "h15-explicit-running-v1";

type EvidencePort = NonNullable<Parameters<typeof createDailyHealthStore>[0]["readEvidence"]>;

/** Require the same explicit sport and date when the fixture store replays
 * a receipt. The store independently checks owner, scope, clocks and value. */
export function explicitRunningEvidence(read: EvidencePort, firstAuthorizedDate: string): EvidencePort {
  return async (ref, binding) => {
    const evidence = await read(ref, binding);
    if (!evidence || evidence.responses.length !== 1 || !day(firstAuthorizedDate)) return;
    const { query, rows } = evidence.responses[0];
    const { sourceDate, observedAt } = evidence;
    if (query.endpoint !== "runningVo2" || query.startDate < firstAuthorizedDate ||
        sourceDate < query.startDate || sourceDate > query.endDate) return;
    garminDailyPath(query, 3);
    const relevant = groupDates(query, rows).get(sourceDate) ?? [];
    if (qualify(query, sourceDate, observedAt, relevant).status === "measured") return evidence;
  };
}

type FixtureReader = Pick<ReturnType<typeof createDailyHealthStore>, "ownerUid" | "readDay">;

/** Project one verified fixture read, never a producer-supplied day. Keep the
 * original observation clock separate from knowledge and later checks. */
export async function readRunningVo2Projection(store: FixtureReader, uid: string, date: string)
  : Promise<RunningVo2Revision | null> {
  if (!uid || uid !== store.ownerUid || !day(date)) throw Error("Invalid VO₂ scope");
  const result = await store.readDay(date);
  if (result.state !== "ready") return null;
  const projection = result.day;
  if (projection.date !== date || projection.policyVersion !== runningVo2Policy || !projection.metrics.vo2Max) return null;
  const cell = sanitizeCell("vo2Max", date, projection.metrics.vo2Max);
  if (cell.sourceProvider !== "garmin" || cell.lastCheckedAt === undefined ||
      cell.lastCheckedAt > projection.projectedAt) return null;
  const base = {
    ...runningVo2Source, sourceDate: date, observedAt: cell.observedAt ?? cell.lastCheckedAt,
    checkedAt: cell.lastCheckedAt, availableAt: projection.projectedAt, revision: projection.projectionRevision,
    observationRevision: cell.observationRevision ?? null, sourceStale: cell.state === "stale",
  };
  if ((cell.state === "measured" || cell.state === "stale") && cell.qualification) {
    return { ...base, status: "measured", value: cell.value, precision: cell.qualification };
  }
  if (cell.state === "missing" && cell.observationRevision) return { ...base, status: "withdrawn" };
  if (cell.state === "missing" || cell.state === "failed" || cell.state === "unsupported") return { ...base, status: cell.state };
  return null;
}
