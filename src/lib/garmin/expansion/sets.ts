/** Already scaled SDK messages. Weight is kilograms even when the device displays pounds.
 * Neither workoutStep nor a session's structured flag proves performed exercise. */
export type Message = Record<string, unknown>;
export function message(value: unknown): value is Message {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function integer(value: unknown, maximum = 65534): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}
export function milliseconds(seconds: unknown) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return;
  const ms = Math.round(seconds * 1000);
  if (Number.isSafeInteger(ms) && ms / 1000 === seconds) return ms;
}
export function fitTime(value: unknown) {
  if (integer(value, 0xfffffffe)) return Date.UTC(1989, 11, 31) + value * 1000;
}

export type DeviceSet = {
  offsetMs: number;
  durationMs: number;
  index?: number;
  stepIndex?: number;
} & ({ type: "rest" } | {
  type: "active";
  exercise?: string;
  category?: number;
  subtype?: number;
  repetitions?: number;
  weightKg?: number;
});
export type RecordedSets =
  | { status: "absent" | "conflict" }
  | { status: "available"; rows: DeviceSet[]; workMs?: number; restMs?: number; uncoveredMs: number };

const one = (value: unknown) => Array.isArray(value) ? value.length === 1 ? value[0] : undefined : value;

function exerciseTitles(rows: unknown) {
  const names = new Map<string, string | undefined>();
  if (!Array.isArray(rows) || rows.length > 256) return names;
  for (const row of rows) {
    if (!message(row) || !integer(row.exerciseCategory) || !integer(row.exerciseName)) continue;
    const key = row.exerciseCategory + "/" + row.exerciseName;
    // A device title may be free text. Keep it inside this private fixture view only.
    const name = row.wktStepName;
    const safe = typeof name === "string" && name.length <= 64 && name.trim() &&
      !/[\p{Cc}\p{Cf}]/u.test(name) ? name.trim() : undefined;
    names.set(key, names.has(key) && names.get(key) !== safe ? undefined : safe);
  }
  return names;
}

export function readDeviceSets(raw: unknown, titles: unknown, startMs: number, elapsedMs: number): RecordedSets {
  if (raw === undefined || (Array.isArray(raw) && !raw.length)) return { status: "absent" };
  const conflict = { status: "conflict" } as const;
  if (!Array.isArray(raw) || raw.length > 512 || !Number.isSafeInteger(startMs) ||
      !Number.isSafeInteger(elapsedMs) || elapsedMs <= 0) return conflict;
  const names = exerciseTitles(titles);
  let end = startMs, work = 0, rest = 0;
  const indices = new Set<number>();
  const rows: DeviceSet[] = [];
  for (const set of raw) {
    if (!message(set)) return conflict;
    const { setType, messageIndex, wktStepIndex, repetitions, weight } = set;
    const at = fitTime(set.startTime), durationMs = milliseconds(set.duration);
    if (at === undefined || at < end || !durationMs || at + durationMs > startMs + elapsedMs ||
        (set.timestamp !== undefined && fitTime(set.timestamp) !== at + durationMs) ||
        (messageIndex !== undefined && (!integer(messageIndex, 4095) || indices.has(messageIndex))) ||
        (wktStepIndex !== undefined && !integer(wktStepIndex, 4095))) return conflict;
    end = at + durationMs;
    if (messageIndex !== undefined) indices.add(messageIndex);
    const timing = { offsetMs: at - startMs, durationMs, index: messageIndex, stepIndex: wktStepIndex };
    if (setType === 0) {
      if ((repetitions !== undefined && repetitions !== 0) || (weight !== undefined && weight !== 0)) return conflict;
      rest += durationMs;
      rows.push({ ...timing, type: "rest" });
    } else if (setType === 1) {
      const category = one(set.category), subtype = one(set.categorySubtype);
      const id = integer(category) && integer(subtype) ? { category, subtype } : undefined;
      work += durationMs;
      rows.push({ ...timing, type: "active", ...id,
        exercise: id && names.get(id.category + "/" + id.subtype),
        repetitions: integer(repetitions) ? repetitions : undefined,
        weightKg: typeof weight === "number" && integer(weight * 16) ? weight : undefined });
    } else return conflict;
  }
  // Absence of rest messages is not evidence of zero rest. Gaps stay unassigned.
  return { status: "available", rows, workMs: work || undefined, restMs: rest || undefined,
    uncoveredMs: elapsedMs - work - rest };
}
