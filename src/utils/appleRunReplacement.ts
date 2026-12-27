export interface ReplaceEvidence {
  ownerUid: string;
  ownerAccount: string;
  fromDate: string;
  throughDate: string;
  onlyDate: string | null;
}
export type SkipCause = "not_run" | "has_route" | "other_source" | "outside_range" | "race_linked";
type Interval = { workoutId: string; startMs: number; endMs: number };
type Fields = Record<string, unknown>;
type Saved = { id: string; data: Fields };
export interface CandidateRun extends Interval {
  sourceName: string;
  sourceProvider: string | null;
  isRunLike: boolean;
  hasRoute: boolean;
  routePoints: number;
  entrySource?: string;
}
export interface RemovedRun extends Interval {
  inventoryRow: Fields;
  parent: Fields;
  override: Fields | null;
  receipts: Saved[];
  subdocs: { path: string; data: Fields }[];
  manualShoe: { present: boolean; shoeId: string | null };
  automaticShoe: { shoeId: string; ruleId: string } | null;
  automaticRemovedAt?: string | null;
  planEntries: { planId: string; entryId: string }[];
  dismissedPairs: Saved[];
  related?: { path: string; data: Fields }[];
  linkedTo: string | null;
}
export interface ReplacementBackup {
  schema: "apple-run-replacement/v1";
  createdAt: string;
  ownerUid: string;
  runs: RemovedRun[];
}
export type CopyMatch =
  | { state: "matched"; workoutId: string }
  | { state: "missing" }
  | { state: "ambiguous" };

const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});
export const newYorkDay = (ms: number) => eastern.format(ms);

export function skipCause(run: CandidateRun, evidence: ReplaceEvidence,
  raceLinked: ReadonlySet<string>): SkipCause | null {
  if (run.sourceName !== "Connect" || run.sourceProvider === "garmin" || run.sourceProvider === "manual" ||
    run.entrySource === "manual" || /^manual_/i.test(run.workoutId)) return "other_source";
  if (run.isRunLike !== true) return "not_run";
  const date = newYorkDay(run.startMs);
  if (date < evidence.fromDate || date > evidence.throughDate ||
    (evidence.onlyDate !== null && date !== evidence.onlyDate)) return "outside_range";
  if (raceLinked.has(run.workoutId)) return "race_linked";
  if (run.hasRoute === true || run.routePoints !== 0) return "has_route";
  return null;
}

// Include superseded confirmations and the original observations they preserve.
export function raceWorkoutIds(races: readonly Fields[]) {
  const ids = new Set<string>();
  function collect(value: unknown) {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (["actualRunId", "linkedWorkoutId", "workoutId"].includes(key) && typeof child === "string")
        ids.add(child);
      else collect(child);
    }
  }
  races.forEach(collect);
  return ids;
}

export function matchGarminCopy(removed: Pick<RemovedRun, "startMs" | "endMs">,
  garmin: readonly Interval[]): CopyMatch {
  const hits = garmin.filter(row => Math.abs(row.startMs - removed.startMs) <= 300_000 &&
    row.startMs < removed.endMs && removed.startMs < row.endMs);
  if (hits.length === 0) return { state: "missing" };
  if (hits.length > 1) return { state: "ambiguous" };
  return { state: "matched", workoutId: hits[0].workoutId };
}

// The SDK constructor is supplied at the file boundary. Plain maps with the
// tag key are escaped, including maps that look exactly like timestamps.
const tag = "$appleBackup";
type MakeTimestamp = (seconds: number, nanoseconds: number) => unknown;
function invalid(): never { throw Error("Unsupported or corrupt backup value"); }
function checkTime(s: number, ns: number) {
  if (!Number.isInteger(s) || s < -62135596800 || s > 253402300799 ||
    !Number.isInteger(ns) || ns < 0 || ns >= 1e9) invalid();
}

function convert(value: unknown, make?: MakeTimestamp): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value))) return value;
  if (!value || typeof value !== "object") invalid();
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype ||
      Reflect.ownKeys(value).length !== value.length + 1 || Object.keys(value).length !== value.length ||
      Object.keys(value).some((k, i) => k !== String(i) || !("value" in Object.getOwnPropertyDescriptor(value, k)!)))
      invalid();
    return value.map(child => convert(child, make));
  }
  const proto = Object.getPrototypeOf(value);
  if (!make && proto?.constructor?.name === "Timestamp" && typeof proto.toMillis === "function") {
    const { seconds, nanoseconds } = value as { seconds: number; nanoseconds: number };
    checkTime(seconds, nanoseconds);
    return { [tag]: [seconds, nanoseconds] };
  }
  if (proto !== Object.prototype || Reflect.ownKeys(value).some(k => {
    const field = Object.getOwnPropertyDescriptor(value, k);
    return typeof k !== "string" || !field?.enumerable || !("value" in field);
  })) invalid();
  const tagged = Object.hasOwn(value, tag);
  let map = value as Fields;
  if (make && tagged) {
    const payload = map[tag];
    if (Object.keys(map).length !== 1) invalid();
    if (Array.isArray(payload)) {
      if (payload.length !== 2) invalid();
      checkTime(payload[0], payload[1]);
      return make(payload[0], payload[1]);
    }
    if (!payload || typeof payload !== "object" || !Object.hasOwn(payload, tag)) invalid();
    map = payload as Fields;
  }
  const result = Object.fromEntries(Object.entries(map).map(([k, v]) => [k, convert(v, make)]));
  return !make && tagged ? { [tag]: result } : result;
}

export function encodeBackupValue(value: unknown): unknown {
  return convert(value);
}
export function decodeBackupValue(value: unknown,
  make: MakeTimestamp = (seconds, nanoseconds) => ({ seconds, nanoseconds })): unknown {
  return convert(value, make);
}
