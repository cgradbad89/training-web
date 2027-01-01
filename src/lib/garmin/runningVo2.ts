import { toLocalIsoDate } from "@/utils/dates";

/** Proposed H15 read model. Independent of both the replacement daily document
 * and Apple vo2_max. availableAt is publication time, never measurement time. */
export const runningVo2Source = {
  schema: "garmin-running-vo2/v1", source: "garmin", endpoint: "runningVo2",
  sport: "RUNNING", unit: "mL/kg/min",
} as const;

type Observation = { status: "measured"; value: number; precision: "precise" | "rounded" };
type Gap = "missing" | "unsupported" | "invalid" | "conflict" | "failed";
export type RunningVo2Result = Observation | { status: Gap | "withdrawn" };
export type RunningVo2Revision = Readonly<typeof runningVo2Source & RunningVo2Result & {
  sourceDate: string;
  observedAt: number;
  availableAt: number;
  observationRevision: number | null;
  checkedAt: number;
  sourceStale: boolean;
  revision: number;
}>;
export type RunningVo2History = Readonly<{
  uid: string;
  events: readonly RunningVo2Revision[];
  truncated?: boolean;
}>;
export type RunningVo2Feed = { uid: string; epoch: number } & (
  | { state: "loading" | "failed" | "unsupported" }
  | { state: "retired"; refresh(): void }
  | { state: "ready"; history: RunningVo2History; staleAfterDays: number | null }
);

export type RunningVo2Reading = RunningVo2Revision & Observation;

// Fail closed on an oversized or truncated fixture. Future paginated storage
// must prove completeness through the cutoff before supplying this model.
export const runningVo2Limit = 128;
const msDay = 86_400_000;
function validDate(date: unknown): date is string {
  if (typeof date !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) return false;
  const t = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === date;
}

function validRevision(event: RunningVo2Revision) {
  if (!event || typeof event !== "object" || Array.isArray(event)) return false;
  const keys = ["sourceDate", "observedAt", "availableAt", "observationRevision", "checkedAt", "sourceStale", "revision", "status",
    ...Object.keys(runningVo2Source), ...(event.status === "measured" ? ["precision", "value"] : [])];
  if (Object.keys(event).length !== keys.length || !keys.every(k => Object.hasOwn(event, k)) ||
      !Object.entries(runningVo2Source).every(([key, value]) => event[key as keyof typeof runningVo2Source] === value) ||
      !validDate(event.sourceDate) || typeof event.sourceStale !== "boolean" ||
      (event.observationRevision !== null && (!Number.isSafeInteger(event.observationRevision) || event.observationRevision < 1)) ||
      !Number.isSafeInteger(event.checkedAt) || event.checkedAt < event.observedAt ||
      !Number.isSafeInteger(event.revision) || event.revision < 1 ||
      !Number.isSafeInteger(event.observedAt) || event.observedAt <= 0 ||
      !Number.isSafeInteger(event.availableAt) || event.availableAt < event.checkedAt ||
      event.availableAt >= Date.UTC(10000, 0, 1) ||
      // A watch can be ahead of UTC by up to fourteen hours.
      event.observedAt < Date.parse(event.sourceDate) - 14 * 3_600_000) return false;
  if (event.status !== "measured") {
    return !event.sourceStale && typeof event.status === "string" &&
      ["missing", "unsupported", "invalid", "failed", "conflict", "withdrawn"].includes(event.status);
  }
  // Mirror the server's qualifiedGarminValue bounds without importing the
  // Node-only acquisition graph into a browser bundle.
  return event.observationRevision !== null && Number.isFinite(event.value) && event.value >= 1 && event.value <= 150 &&
    (event.precision === "precise" || (event.precision === "rounded" && Number.isInteger(event.value)));
}

/** A projection may recheck an older observation. A restore may recover the
 * original observedAt, but never an earlier revision or availability clock. */
export function orderedRunningVo2(history: RunningVo2History, uid: string) {
  if (!history || !uid || history.uid !== uid || !Array.isArray(history.events) ||
      history.events.length > runningVo2Limit) return null;
  const dates = new Map<string, RunningVo2Revision[]>();
  for (const event of history.events) {
    if (!validRevision(event)) return null;
    const rows = dates.get(event.sourceDate) ?? [];
    rows.push(event);
    dates.set(event.sourceDate, rows);
  }
  for (const rows of dates.values()) {
    rows.sort((a, b) => a.revision - b.revision);
    for (const [index, event] of rows.entries()) {
      const prior = rows[index - 1];
      if (event.revision !== index + 1) return null;
      if (!prior) continue;
      if (event.checkedAt < prior.checkedAt || event.availableAt <= prior.availableAt ||
          (event.observationRevision ?? 0) < (prior.observationRevision ?? 0)) return null;
      if (prior.observationRevision === event.observationRevision && event.status === "measured" &&
          (prior.status !== "measured" || event.value !== prior.value || event.precision !== prior.precision ||
           event.observedAt !== prior.observedAt)) return null;
    }
  }
  return dates;
}

export type RunningVo2Selection = {
  readings: readonly RunningVo2Reading[];
  ageDays: number | null;
  stale: boolean | null;
  issue: Gap | "withdrawn" | null;
};

/** Measurement days are provider calendar labels. Knowledge is limited by
 * both the current instant and the report's local closing day, including DST.
 * There is intentionally no lower report bound and no carried daily value. */
export function selectRunningVo2(history: RunningVo2History, uid: string, end: string, now: Date,
  staleAfterDays: number | null): RunningVo2Selection | null {
  if (!validDate(end) || !Number.isFinite(+now) || end > toLocalIsoDate(now) ||
      (staleAfterDays !== null && (!Number.isSafeInteger(staleAfterDays) || staleAfterDays < 0))) return null;
  const dates = orderedRunningVo2(history, uid);
  if (!dates) return null;
  const readings: RunningVo2Reading[] = [];
  let issue: RunningVo2Selection["issue"] = null;
  for (const date of [...dates.keys()].sort().reverse()) {
    if (date > end) continue;
    const rows = dates.get(date)!;
    let value: RunningVo2Reading | undefined;
    let lastIssue: RunningVo2Selection["issue"] = null;
    for (const row of rows) {
      if (row.availableAt > +now || toLocalIsoDate(new Date(row.availableAt)) > end) break;
      if (row.status === "measured") {
        value = row;
        lastIssue = null;
      } else {
        // Failed/missing attempts never delete a previous measurement.
        if (row.status === "withdrawn" || row.status === "conflict") value = undefined;
        lastIssue = row.status;
      }
    }
    // A later empty check must not hide a dispute over the best candidate.
    if (!readings.length && (!issue || (issue === "missing" && lastIssue))) issue = lastIssue;
    if (value) readings.push(value);
  }
  const ageDays = readings.length ? (Date.parse(end) - Date.parse(readings[0].sourceDate)) / msDay : null;
  return { readings, ageDays, issue, stale: readings[0]?.sourceStale ? true :
    ageDays === null || staleAfterDays === null ? null : ageDays > staleAfterDays };
}
