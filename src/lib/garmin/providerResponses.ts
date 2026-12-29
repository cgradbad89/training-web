import { Buffer } from "node:buffer";

import { GarminFailure } from "./execution";

export type GarminActivityId = string & { readonly garminActivityId: unique symbol };

export function activityId(value: unknown): GarminActivityId {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,18}$/.test(value) ||
      BigInt(value) > BigInt("9223372036854775807")) throw new GarminFailure("input");
  return value as GarminActivityId;
}

export function utf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new GarminFailure("response");
  }
}

export function readToken(bytes: Uint8Array, now: number): { text: string; expiresAt: number } {
  try {
    const text = utf8(bytes).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
    const parts = text.split(".");
    if (parts.length !== 3) throw new Error();
    const decoded = parts.map(part => {
      if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error();
      const bytes = Buffer.from(part, "base64url");
      if (bytes.toString("base64url") !== part) throw new Error();
      return bytes;
    });
    const header = providerObject(parseProviderJson(utf8(decoded[0])));
    const claims = providerObject(parseProviderJson(utf8(decoded[1])));
    const expiresAt = typeof claims.exp === "number" ? claims.exp * 1000 : NaN;
    if (typeof header.alg !== "string" || !/^[A-Za-z0-9_-]{2,32}$/.test(header.alg) ||
        header.alg.toLowerCase() === "none" || !Number.isSafeInteger(expiresAt) || expiresAt <= now) throw new Error();
    return { text, expiresAt };
  } catch {
    throw new GarminFailure("token");
  }
}

// JSON.parse by itself rounds int64 IDs and silently accepts duplicate keys.
// This parser decodes JSON tokens with native primitives and keeps the exact
// numeric lexeme for activityId. All containers are depth- and byte-bounded.
// nullableActivityId names the one place an activityId may be null, as keys from
// the root with "[]" for a list item. Without it every activityId must be an ID.
export function parseProviderJson(text: string, nullableActivityId?: readonly string[], activityDetail = false): unknown {
  const token = /[ \t\r\n]*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null|[\[\]{},:])/y;
  let position = 0;
  let current = "";
  const advance = () => {
    token.lastIndex = position;
    const match = token.exec(text);
    current = match?.[1] ?? "";
    if (match) position = token.lastIndex;
  };
  const take = () => {
    const value = current;
    advance();
    return value;
  };
  const expect = (value: string) => {
    if (take() !== value) throw new GarminFailure("response");
  };
  // rest is what remains of nullableActivityId below this value, if it lies on it.
  const step = (rest: readonly string[] | undefined, key: string) => rest?.[0] === key ? rest.slice(1) : undefined;
  const valueAt = (depth: number, key?: string, rest?: readonly string[], energy = false): unknown => {
    if (depth > 48 || !current) throw new GarminFailure("response");
    if (current === "{") {
      const result: Record<string, unknown> = Object.create(null);
      advance();
      if (currentAt() !== "}") {
        do {
          if (!current.startsWith('"')) throw new GarminFailure("response");
          const name: string = JSON.parse(take());
          if (Object.hasOwn(result, name)) throw new GarminFailure("response");
          expect(":");
          result[name] = valueAt(depth + 1, name, step(rest, name), energy ||
            (activityDetail && depth === 1 && key === "summaryDTO" && (name === "calories" || name === "bmrCalories")));
        } while (comma());
      }
      expect("}");
      return result;
    }
    if (current === "[") {
      const result: unknown[] = [];
      advance();
      if (currentAt() !== "]") {
        do { result.push(valueAt(depth + 1, undefined, step(rest, "[]"), energy)); } while (comma());
      }
      expect("]");
      return result;
    }
    const raw = take();
    if (key === "activityId" && !energy) {
      if (raw === "null" && rest?.length === 0) return null;
      try {
        return activityId(raw);
      } catch {
        throw new GarminFailure("response");
      }
    }
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value === "number" && !Number.isFinite(value)) {
        if (energy) return null;
        throw new Error();
      }
      return value;
    } catch {
      throw new GarminFailure("response");
    }
  };
  const currentAt = () => current;
  const comma = () => {
    if (current !== ",") return false;
    advance();
    return true;
  };

  advance();
  const result = valueAt(0, undefined, nullableActivityId);
  if (current || /[^ \t\r\n]/.test(text.slice(position))) throw new GarminFailure("response");
  return result;
}

export function providerObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new GarminFailure("response");
  return value as Record<string, unknown>;
}

function rows(bytes: Uint8Array): Record<string, unknown>[] {
  const json = parseProviderJson(utf8(bytes));
  if (!Array.isArray(json)) throw new GarminFailure("response");
  return json.map(providerObject);
}

export function day(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

function timestamp(value: unknown, separator: " " | "T"): string {
  if (typeof value !== "string" || value[10] !== separator || !day(value.slice(0, 10)) ||
      !(separator === " " ? /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/ : /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{1,9}$/)
        .test(value.slice(11))) throw new GarminFailure("response");
  return value;
}

function typeKey(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_]{1,96}$/.test(value)) throw new GarminFailure("response");
  return value;
}

export type GarminActivityCandidate = Readonly<{
  activityId: GarminActivityId;
  startTimeLocal: string;
  startTimeGMT: string;
  typeKey: string;
}>;

export function readActivityPage(bytes: Uint8Array, startDate: string, endDate: string, limit: number): GarminActivityCandidate[] {
  const list = rows(bytes);
  if (list.length > limit) throw new GarminFailure("response");
  return list.map(row => {
    const startTimeLocal = timestamp(row.startTimeLocal, " ");
    if (startTimeLocal.slice(0, 10) < startDate || startTimeLocal.slice(0, 10) > endDate ||
        typeof row.activityId !== "string") throw new GarminFailure("response");
    return {
      activityId: activityId(row.activityId),
      startTimeLocal,
      startTimeGMT: timestamp(row.startTimeGMT, " "),
      typeKey: typeKey(providerObject(row.activityType).typeKey),
    };
  });
}

export type GarminActivityType = Readonly<{ key: string; parent: string | null }>;

export function readActivityTypes(bytes: Uint8Array): GarminActivityType[] {
  return rows(bytes).map(row => ({ key: typeKey(row.key), parent: row.parent === null ? null : typeKey(row.parent) }));
}

function documentedNumbers<Key extends string>(record: Record<string, unknown>, keys: readonly Key[]) {
  const result: Partial<Record<Key, number>> = {};
  for (const key of keys) {
    const value = record[key];
    if (value == null) continue;
    if (typeof value !== "number") {
      if (key === "calories" || key === "bmrCalories") continue;
      throw new GarminFailure("response");
    }
    result[key] = value;
  }
  return result;
}

const detailNumbers = [
  "distance", "duration", "movingDuration", "elapsedDuration", "elevationGain", "elevationLoss",
  "averageSpeed", "averageMovingSpeed", "averageHR", "maxHR", "calories", "bmrCalories",
  "averageRunCadence", "maxRunCadence", "averagePower", "maxPower", "strideLength",
  "verticalOscillation", "verticalRatio", "groundContactTime",
] as const;

export type GarminActivityDetail = Readonly<{
  activityId: GarminActivityId;
  startTimeLocal: string;
  startTimeGMT: string;
  typeKey: string;
  timeZone?: string;
  lastUpdateDate?: string;
  isOriginal?: boolean;
  manualActivity?: boolean;
  energyUnverified?: true;
  summaryDTO: Readonly<Partial<Record<(typeof detailNumbers)[number], number>>>;
}>;

export function readActivityDetail(bytes: Uint8Array, expected: GarminActivityId): GarminActivityDetail {
  const row = providerObject(parseProviderJson(utf8(bytes), undefined, true));
  if (row.activityId !== expected) throw new GarminFailure("response");
  const summary = providerObject(row.summaryDTO);
  const metadata = row.metadataDTO == null ? undefined : providerObject(row.metadataDTO);
  const zone = row.timeZoneUnitDTO == null ? undefined : providerObject(row.timeZoneUnitDTO).timeZone;
  return {
    activityId: expected,
    startTimeLocal: timestamp(summary.startTimeLocal, "T"),
    startTimeGMT: timestamp(summary.startTimeGMT, "T"),
    typeKey: typeKey(providerObject(row.activityTypeDTO).typeKey),
    timeZone: typeof zone === "string" ? zone : undefined,
    lastUpdateDate: metadata?.lastUpdateDate == null ? undefined : timestamp(metadata.lastUpdateDate, "T"),
    isOriginal: typeof metadata?.isOriginal === "boolean" ? metadata.isOriginal : undefined,
    manualActivity: typeof metadata?.manualActivity === "boolean" ? metadata.manualActivity : undefined,
    ...((["calories", "bmrCalories"].some(key => Object.hasOwn(summary, key) && !Number.isFinite(summary[key])) ||
      metadata?.isEdited === true || metadata?.edited === true || row.isEdited === true)
      ? { energyUnverified: true as const } : {}),
    summaryDTO: documentedNumbers(summary, detailNumbers),
  };
}

const stepNumbers = ["durationValue", "targetValue", "targetValueLow", "targetValueHigh", "exerciseWeightValue"] as const;
const stepKinds = ["intensity", "durationType", "targetType", "equipmentType", "exerciseCategory", "exerciseName", "weightDisplayUnit"] as const;

export type GarminWorkoutStep = Readonly<{ stepIndex: number } &
  Partial<Record<(typeof stepNumbers)[number], number>> & Partial<Record<(typeof stepKinds)[number], string>>>;

export type GarminAssociatedWorkout = Readonly<{
  index: number;
  sport?: string;
  steps: readonly GarminWorkoutStep[];
}>;

function index(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) {
    throw new GarminFailure("response");
  }
  return value;
}

export function readAssociatedWorkouts(bytes: Uint8Array): GarminAssociatedWorkout[] {
  return rows(bytes).map(row => {
    if (!Array.isArray(row.steps)) throw new GarminFailure("response");
    return {
      index: index(row.index),
      sport: row.sport == null ? undefined : typeKey(row.sport),
      steps: row.steps.map(value => {
        const step = providerObject(value);
        const result: GarminWorkoutStep = { stepIndex: index(step.stepIndex), ...documentedNumbers(step, stepNumbers) };
        return Object.assign(result, Object.fromEntries(
          stepKinds.filter(key => step[key] != null).map(key => [key, typeKey(step[key])]),
        ));
      }),
    };
  });
}
