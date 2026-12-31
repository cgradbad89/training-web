// Only the generated review namespace exists. No SDK, transport, storage or writes.
import { buildDeployment } from "@/lib/deployment";
import { fixtureUid, generateRecords, unavailable } from "./records";

const database = Symbol("generated-review database");
export const db = database;
const idKey = "__fixtureDocumentId";
type Fields = Record<string, unknown>;
type Constraint =
  | { type: "where"; field: string; operator: string; value: unknown }
  | { type: "order"; field: string; direction: "asc" | "desc" }
  | { type: "limit"; count: number }
  | { type: "cursor"; id: string };

type Reference = { path: string; constraints: readonly Constraint[] };
let rows: ReadonlyMap<string, Fields> | undefined;
let deniedWrites = 0;
let generation = 0;

let failCorrectionsOnce = false;

export function startRecords() {
  generation++;
  const preview = buildDeployment() === "preview";
  const scenario = preview ? new URLSearchParams(location.search).get("history") : null;
  const records = generateRecords(new Date(), preview);
  failCorrectionsOnce = scenario === "recover";
  if (scenario === "incomplete") {
    // Fill the raw query with tombstones. No additional visible activities.
    const prefix = `users/${fixtureUid}/healthWorkouts/`;
    const count = [...records.keys()].filter(path => path.startsWith(prefix)).length;
    for (let i = count; i < 1000; i++) {
      records.set(prefix + "withdrawn-" + i, {
        startDate: "2000-01-01T00:00:00.000Z", publicationStatus: "withdrawn",
      });
    }
  }
  rows = records;
  deniedWrites = 0;
}

export function stopRecords() {
  rows = undefined;
  failCorrectionsOnce = false;
  deniedWrites = 0;
}

export const fixtureWriteAttempts = () => deniedWrites;
const metadata = { fromCache: false, hasPendingWrites: false };

export class Timestamp {
  constructor(private readonly millis: number) {}
  static fromDate(value: Date) { return new Timestamp(+value); }
  static fromMillis(value: number) { return new Timestamp(value); }
  static now() { return Timestamp.fromMillis(Date.now()); }
  toDate() { return new Date(this.millis); }
  toMillis() { return this.millis; }
}

function reference(connection: unknown, ...parts: string[]): Reference {
  if (connection !== database) throw new Error(unavailable);
  const path = parts.join("/");
  return { path, constraints: [] };
}
export const collection = reference;
export const doc = reference;
export const documentId = () => idKey;
export const where = (field: string, operator: string, value: unknown): Constraint => ({ type: "where", field, operator, value });
export const orderBy = (field: string, direction: "asc" | "desc" = "asc"): Constraint => ({ type: "order", field, direction });
export const limit = (count: number): Constraint => ({ type: "limit", count });
export const startAfter = ({ id }: { id: string }): Constraint => ({ type: "cursor", id });
export const query = (ref: Reference, ...constraints: Constraint[]): Reference => ({ path: ref.path, constraints });

function source(path: string) {
  if (!rows) throw new Error(unavailable);
  const parts = path.split("/");
  // Legacy global collections legitimately resolve to empty fixture history.
  if (path === "stravaActivities") return new Map<string, Fields>();
  if (parts[0] !== "users" || parts[1] !== fixtureUid || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(unavailable);
  }
  return rows;
}

function snapshot(path: string, value?: Fields) {
  return {
    generation, path,
    id: path.split("/").at(-1) ?? "",
    exists: () => value !== undefined,
    data: () => value && structuredClone(value),
    metadata,
  };
}
type Snapshot = ReturnType<typeof snapshot>;

// Generated records are immutable within a session. Never equate a new session's
// document with the previous one, even when the synthetic IDs are reused.
export function snapshotEqual(a: Snapshot, b: Snapshot) {
  return a.generation === b.generation && a.path === b.path;
}

function scalar(value: unknown): string | number | boolean | undefined {
  if (value instanceof Date) return +value;
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return value;
}

function field(row: Snapshot, name: string) {
  return name === idKey ? row.id : scalar(row.data()?.[name]);
}

function compare(a: ReturnType<typeof scalar>, b: ReturnType<typeof scalar>) {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  return a < b ? -1 : 1;
}

function matches(row: Snapshot, clause: Extract<Constraint, { type: "where" }>) {
  const stored = field(row, clause.field);
  if (stored === undefined) return false;
  // Generated workout timestamps are ISO strings. Date-bounded readers use
  // millisecond comparisons. Keep calendar-only keys as strings.
  const actual = (clause.value instanceof Date || clause.value instanceof Timestamp) &&
    typeof stored === "string" && /^\d{4}-\d{2}-\d{2}T/.test(stored)
    ? Date.parse(stored) : stored;
  const expected = scalar(clause.value);
  const difference = compare(actual, expected);
  switch (clause.operator) {
    case "==": return actual === expected;
    case ">": return difference > 0;
    case ">=": return difference >= 0;
    case "<": return difference < 0;
    case "<=": return difference <= 0;
    case "in": return Array.isArray(clause.value) && clause.value.includes(actual);
    default: throw new Error("Unsupported generated fixture query.");
  }
}

export async function getDocs(ref: Reference) {
  const prefix = `${ref.path}/`;
  let docs = [...source(ref.path)]
    .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
    .map(([path, value]) => snapshot(path, value));
  const ordering = ref.constraints.filter((rule) => rule.type === "order");
  for (const clause of ref.constraints) {
    if (clause.type === "where") docs = docs.filter((row) => matches(row, clause));
  }
  if (ordering.length) {
    docs = docs.filter((row) => ordering.every(({ field: name }) => field(row, name) !== undefined));
    docs.sort((a, b) => {
      for (const { field: name, direction } of ordering) {
        const difference = compare(field(a, name), field(b, name));
        if (difference) return direction === "desc" ? -difference : difference;
      }
      return compare(a.id, b.id);
    });
  }
  for (const clause of ref.constraints) {
    if (clause.type === "cursor") {
      const index = docs.findIndex(({ id }) => id === clause.id);
      if (index < 0) throw new Error("Unknown generated fixture cursor.");
      docs = docs.slice(index + 1);
    }
    if (clause.type === "limit") docs = docs.slice(0, clause.count);
  }
  return { docs, empty: !docs.length, size: docs.length, metadata, forEach: (fn: (row: Snapshot) => void) => docs.forEach(fn) };
}
export async function getDocsFromServer(ref: Reference) {
  const session = generation;
  const result = await getDocs(ref);
  if (session === generation && failCorrectionsOnce && ref.path === `users/${fixtureUid}/workoutOverrides`) {
    failCorrectionsOnce = false;
    return { ...result, metadata: { ...metadata, fromCache: true } };
  }
  return result;
}
export async function getDoc(ref: Reference) {
  return snapshot(ref.path, source(ref.path).get(ref.path));
}
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
export async function getCountFromServer(ref: Reference) {
  const { size } = await getDocs(ref);
  return { data: () => ({ count: size }) };
}
export function onSnapshot(ref: Reference, options: object | ((value: Awaited<ReturnType<typeof getDocs>>) => void),
  next?: (value: Awaited<ReturnType<typeof getDocs>>) => void, onError?: (error: unknown) => void) {
  let listening = true;
  void getDocs(ref).then(
    (value) => { if (listening) (typeof options === "function" ? options : next)?.(value); },
    (error: unknown) => { if (listening) onError?.(error); },
  );
  return () => { listening = false; };
}
const rejectWrite = () => {
  deniedWrites += 1;
  throw new Error(unavailable);
};
export const setDoc = async () => rejectWrite();
export const deleteDoc = setDoc;
export const updateDoc = setDoc;
export const runTransaction = setDoc;
export const writeBatch = () => ({
  set: rejectWrite, update: rejectWrite, delete: rejectWrite, commit: setDoc,
});
export const deleteField = () => Symbol("unavailable delete field");
export const serverTimestamp = Timestamp.now;

export const auth = { currentUser: null };
