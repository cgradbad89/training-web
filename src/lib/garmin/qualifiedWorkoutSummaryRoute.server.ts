import { createHash, verify, type KeyObject } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { runLimits } from "./runLimits";
import { activityId } from "./providerResponses";
import { qualifiedWorkoutMetrics, type QualifiedWorkoutMetric, type QualifiedWorkoutSummary, type QualifiedWorkoutSummaryResponse } from "./qualifiedWorkoutSummary";
import type { createQualifiedPrivateWorkoutSummary } from "../../../tools/garmin-private-worker/qualifiedPrivateWorkoutSummary.mts";
import type { Generation, ImportPin, ImportStatus } from "../../../tools/garmin-private-worker/durableImport.mts";

const path = "/api/garmin/workouts/qualified-summary";
const headers = { "cache-control": "private, no-store, max-age=0", "x-content-type-options": "nosniff", vary: "Authorization" };
const empty = (status: number) => Response.json({ summary: null } satisfies QualifiedWorkoutSummaryResponse, { status, headers });
const ordinarySteps = ["associated", "detail", "fit", "token"] as const;
const opaque = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const from = Date.UTC(2000, 0, 1);
const cutoff = Date.UTC(2100, 0, 1);
export type QualifiedWorkoutDisplayApproval = Readonly<{
  workoutRef: string;
  pin: ImportPin;
  startMs: number;
  fields: readonly QualifiedWorkoutMetric[];
  generation: Generation;
  notBefore: number;
  observeUntil: number;
}>;

type Selection = Readonly<{ pin: ImportPin; startMs: number }>;
type Visible = Readonly<{ status: ImportStatus; generation?: Generation }>;
type Signed = Readonly<{ record: QualifiedWorkoutDisplayApproval; signature: Uint8Array }>;
type ApprovalAndPorts = Readonly<{
  /** Only an immutable, independently reviewed server composition supplies this key. */
  anchor: KeyObject;
  /** Read fresh approved scope through privileged server composition; never from client data or flags. */
  readApproval(signal: AbortSignal): Promise<Signed | undefined>;
  /** Production wiring must use exact owner-ingress/durable published evidence, never an import acknowledgment. */
  readVisible(selection: Selection, signal: AbortSignal): Promise<Visible>;
  /** Wire the exact reviewed projection in the worker, not this Next.js bundle. */
  project: typeof createQualifiedPrivateWorkoutSummary;
  /** Must enforce cap during transport and read only the approved immutable generation. */
  readExact(generation: Generation, limit: 512, signal: AbortSignal): Promise<Uint8Array | undefined>;
}>;

const fields = (obj: object, names: readonly string[]) => !!obj && Object.getPrototypeOf(obj) === Object.prototype &&
  Object.keys(obj).length === names.length && names.every(name => Object.hasOwn(obj, name));
const ts = (n: number) => Number.isSafeInteger(n) && n >= from && n < cutoff;
const pinKeys = ["owner", "account", "workout", "command", "dispatch", "cutoff", "acquisition"] as const;
function validPin(p: ImportPin) {
  return fields(p, pinKeys) &&
    typeof p.owner === "string" && opaque.test(p.owner) && !/^__.*__$/.test(p.owner) &&
    typeof p.account === "string" && opaque.test(p.account) &&
    activityId(p.workout) === p.workout &&
    typeof p.command === "string" && uuid.test(p.command) && typeof p.dispatch === "string" && uuid.test(p.dispatch) &&
    ts(p.cutoff) && !!p.acquisition && fields(p.acquisition, ["authorityDigest", "steps"]) &&
    typeof p.acquisition.authorityDigest === "string" && digest.test(p.acquisition.authorityDigest) &&
    Array.isArray(p.acquisition.steps) && p.acquisition.steps.length === ordinarySteps.length &&
    ordinarySteps.every((step, i) => p.acquisition!.steps[i] === step);
}
function validGeneration(g: Generation) {
  return fields(g, ["key", "generation", "digest", "created"]) &&
    typeof g.key === "string" && /^private-import\/[a-f0-9]{64}$/.test(g.key) &&
    typeof g.generation === "string" && /^[1-9][0-9]{0,29}$/.test(g.generation) &&
    typeof g.digest === "string" && digest.test(g.digest) && fields(g.created, ["seconds", "nanoseconds"]) &&
    Number.isSafeInteger(g.created.seconds) && g.created.seconds > 0 &&
    Number.isSafeInteger(g.created.nanoseconds) && g.created.nanoseconds >= 0 && g.created.nanoseconds < 1e9;
}
function copySummary(summary: QualifiedWorkoutSummary, record: QualifiedWorkoutDisplayApproval): QualifiedWorkoutSummary | undefined {
  if (!summary || Object.getPrototypeOf(summary) !== Object.prototype) return;
  const expected = ["source", "sport", ...record.fields];
  const keys = Reflect.ownKeys(summary);
  if (keys.length !== expected.length || keys.some(k => typeof k !== "string" || !expected.includes(k))) return;
  const output = Object.create(null) as Record<string, string | number>;
  for (const name of expected) {
    const d = Object.getOwnPropertyDescriptor(summary, name);
    // Never evaluate an accessor or retain a projector-owned object.
    if (!d || !d.enumerable || !Object.hasOwn(d, "value")) return;
    const value: unknown = d.value;
    if (name === "source") { if (value !== "Garmin") return; }
    else if (name === "sport") { if (value !== "outdoor-running") return; }
    else if (name === "startUtc") { if (value !== new Date(record.startMs).toISOString()) return; }
    else {
      const max = name === "recordedDistanceM" ? runLimits.distanceMeters : runLimits.elapsedSeconds;
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > max) return;
    }
    output[name] = value as string | number;
  }
  return Object.freeze(output) as QualifiedWorkoutSummary;
}
function sameGeneration(a: Generation | undefined, b: Generation) {
  return !!a && validGeneration(a) && a.key === b.key && a.generation === b.generation && a.digest === b.digest &&
    a.created.seconds === b.created.seconds && a.created.nanoseconds === b.created.nanoseconds;
}

/** Domain-separated authorization binds presentation reference, durable selection, exact evidence and fields. */
export function qualifiedWorkoutDisplayApprovalBytes(r: QualifiedWorkoutDisplayApproval) {
  const { pin, generation } = r;
  return Buffer.from(JSON.stringify(["training-web-garmin-qualified-display-v1", path, "GET", r.workoutRef,
    pin.owner, pin.account, pin.workout, pin.command, pin.dispatch, pin.cutoff,
    pin.acquisition?.authorityDigest, pin.acquisition?.steps, r.startMs, r.fields, generation.key, generation.generation,
    generation.digest, generation.created.seconds, generation.created.nanoseconds, r.notBefore, r.observeUntil]));
}
function validated(approval: Signed | undefined, anchor: KeyObject, uid: string, ref: string, time: number) {
  if (!approval || anchor.type !== "public" || anchor.asymmetricKeyType !== "ed25519" ||
      !(approval.signature instanceof Uint8Array) || approval.signature.byteLength !== 64) return;
  const r = approval.record;
  if (!fields(r, ["workoutRef", "pin", "startMs", "fields", "generation", "notBefore", "observeUntil"]) ||
      r.workoutRef !== ref || !validPin(r.pin) || r.pin.owner !== uid || !ts(r.startMs) || r.startMs >= r.pin.cutoff ||
      !validGeneration(r.generation) || !ts(r.notBefore) || !ts(r.observeUntil) ||
      r.observeUntil <= r.notBefore ||
      time < r.notBefore || time >= r.observeUntil ||
      !Array.isArray(r.fields) || !r.fields.length || r.fields.length > qualifiedWorkoutMetrics.length ||
      new Set(r.fields).size !== r.fields.length || r.fields.some(f => !qualifiedWorkoutMetrics.includes(f)) ||
      !verify(null, qualifiedWorkoutDisplayApprovalBytes(r), anchor, approval.signature)) return;
  // Do not hold caller-owned mutable nested policy or evidence across the read.
  return structuredClone(r);
}

async function bounded<T>(signal: AbortSignal, get: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const aborted = () => reject(new Error("Summary unavailable"));
    signal.addEventListener("abort", aborted, { once: true });
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return get();
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

/** GET-only route factory. The actual shipped route deliberately has no private drivers. */
export function createQualifiedWorkoutSummaryGET(options: {
  ports?: ApprovalAndPorts;
  verifyOwner?: typeof verifyHubOwner;
  now?: () => number;
} = {}) {
  const { ports, verifyOwner = verifyHubOwner, now = Date.now } = options;
  return async function GET(request: Request): Promise<Response> {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(4000)]);
    try {
      if (request.method !== "GET") return empty(405);
      const owner = await bounded(signal, () => verifyOwner(request));
      if (!owner.ok) return empty(owner.status);
      const url = new URL(request.url);
      const args = [...url.searchParams];
      if (url.pathname !== path || args.length !== 1 || args[0][0] !== "workoutId" ||
          !opaque.test(args[0][1]) || url.search !== "?workoutId=" + args[0][1]) return empty(400);
      if (!ports) return empty(404);
      const at = now();
      if (!ts(at)) return empty(404);
      const approval = await bounded(signal, () => ports.readApproval(signal));
      const record = validated(approval, ports.anchor, owner.uid, args[0][1], at);
      if (!record) return empty(404);
      const fresh = () => {
        const t = now();
        return !signal.aborted && ts(t) && t >= at && t >= record.notBefore && t < record.observeUntil;
      };
      if (!fresh()) return empty(404);
      const acquisition = record.pin.acquisition!;
      const selection: Selection = Object.freeze({
        pin: Object.freeze({ ...record.pin, acquisition: Object.freeze({
          authorityDigest: acquisition.authorityDigest, steps: Object.freeze([...acquisition.steps]),
        }) }),
        startMs: record.startMs,
      });
      let checkedVisible = false;
      let checkedBytes = false;
      const project = ports.project({
        readVisible: async chosen => {
          if (!fresh() || !isDeepStrictEqual(chosen, selection)) return { status: "missing" };
          const read = await bounded(signal, () => ports.readVisible(selection, signal));
          checkedVisible = read.status === "published" && sameGeneration(read.generation, record.generation);
          return checkedVisible ? { status: "published", generation: structuredClone(record.generation) } : { status: "missing" };
        },
        readExact: async (generation, cap) => {
          if (!checkedVisible || checkedBytes || !fresh() || cap !== 512 || !sameGeneration(generation, record.generation)) return;
          const raw = await bounded(signal, () => ports.readExact(generation, 512, signal));
          if (!(raw instanceof Uint8Array) || raw.byteLength < 1 || raw.byteLength > 512 || !fresh()) return;
          const bytes = Uint8Array.from(raw);
          if (createHash("sha256").update(bytes).digest("hex") !== record.generation.digest) return;
          checkedBytes = true;
          return bytes;
        },
      });
      const summary = await bounded(signal, () => project({ ownerUid: owner.uid, selection, qualification: {
        schema: "garmin-compact-outdoor-v1", owner: owner.uid, account: record.pin.account, fields: Object.freeze([...record.fields]),
      } }));
      const dto = summary && checkedVisible && checkedBytes && copySummary(summary, record);
      if (!dto || !fresh()) return empty(404);
      const confirmed = await bounded(signal, () => ports.readVisible(selection, signal));
      if (!fresh() || confirmed.status !== "published" || !sameGeneration(confirmed.generation, record.generation)) return empty(404);
      const confirmApproval = await bounded(signal, () => ports.readApproval(signal));
      const still = validated(confirmApproval, ports.anchor, owner.uid, record.workoutRef, now());
      if (!fresh() || !still || !qualifiedWorkoutDisplayApprovalBytes(still).equals(qualifiedWorkoutDisplayApprovalBytes(record))) return empty(404);
      return Response.json({ summary: dto } satisfies QualifiedWorkoutSummaryResponse, { status: 200, headers });
    } catch { return empty(404); }
  };
}
