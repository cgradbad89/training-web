import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { d27Prefix, matchesPublication, parseStoredDetail, workoutSummary, type StoredDetail } from "@/lib/garmin/d27Detail.server";
import { exact, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { classifyGarminRunKind } from "@/lib/garmin/activityKinds";
import { ownerRoot } from "@/lib/garmin/routineStore.server";
import { firestoreRevisionInstant } from "@/lib/garmin/routineFirestoreTime.server";
import { garminParentWorkout } from "@/utils/garminWorkout";
import type { GarminWire } from "@/utils/garminWorkout";
import type { Claim } from "@/lib/garmin/scheduledSyncStore.server";

// No deployment target or SDK. An isolated harness pins the two database roles
// and supplies a single-shot reader. The sealed selection is independent of
// operator input. It attests account linkage and unique, unwithdrawn membership.
export type Source = {
  owner: string; account: string; accountDigest: string; namespace: string;
  bindingRevision: string; claimVersion: string; provider: "garmin";
};
export type Target = {
  id: string; startMs: number; sourceRevision: string; type: string; claim: string; workoutId: string;
  parentStamp: string; receiptStamp: string; claimStamp: string; membershipRevision: string;
  publicationRevision: number; object: StoredDetail; settlement: string; fingerprint: string;
};
export type Meter = { documents: number; objects: number; bytes: number; micros: number };
export type Selection = {
  version: 1; project: string; bucket: string; source: Source; targets: Target[];
  issued: number; expires: number; nonce: string; caps: Meter;
  rates: { document: number; object: number; startedKiB: number };
};
export type Authority = {
  mode: "isolated-emulator"; source: Source; manifestHash: string;
  project: string; bucket: string; revoked: AbortSignal;
};
type DocumentPoint = { kind: "document"; name: string; limit: number };
type ObjectPoint = { kind: "object"; name: string; generation: string; limit: number };
export type PointRequest = Readonly<DocumentPoint | ObjectPoint>;
export type PointReader = {
  // Return exactly one response. Enforce the supplied streaming byte limit,
  // disable redirects/retries and echo resource metadata from the response.
  get(point: PointRequest, signal: AbortSignal): Promise<{
    name: string; generation?: string; body: Uint8Array;
  }>;
};

// In-process replay guard only. Admission must become durable and atomic
// outside this adapter before any separately authorized operational use.
const used = new Set<string>();
const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const hex = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const label = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const positive = (v: number) => Number.isSafeInteger(v) && v > 0;
const maximum: Meter = { documents: 132, objects: 22, bytes: 32 * 1024 * 1024, micros: 50000 };
export const meter = (): Meter => ({ documents: 0, objects: 0, bytes: 0, micros: 0 });
export const fits = (bill: Meter, limit: Meter) => (Object.keys(maximum) as (keyof Meter)[])
  .every(k => positive(limit[k]) && limit[k] <= maximum[k] && Number.isSafeInteger(bill[k]) && bill[k] <= limit[k]);

export function validate(s: Selection, authority: Authority) {
  exact(s, "version project bucket source targets issued expires nonce caps rates");
  exact(s.source, "owner account accountDigest namespace bindingRevision claimVersion provider");
  const a = s.source;
  check(s.version === 1 && hex(s.nonce) && s.project === authority.project && s.bucket === authority.bucket &&
    /^demo-d18-[a-f0-9]{12}$/.test(s.project) && s.bucket === s.project + ".invalid" &&
    positive(s.issued) && positive(s.expires) && s.issued < s.expires && s.expires - s.issued <= 60000);
  check(isDeepStrictEqual(a, authority.source) && a.provider === "garmin" && hex(a.accountDigest) &&
    [a.owner, a.account, a.namespace, a.bindingRevision, a.claimVersion].every(label));
  exact(s.rates, "document object startedKiB");
  exact(s.caps, "documents objects bytes micros");
  check(Object.values(s.rates).every(n => positive(n) && n <= 1000));
  check(Array.isArray(s.targets) && s.targets.length > 0 && s.targets.length <= 22);
  for (const t of s.targets) {
    exact(t, "id startMs sourceRevision type claim workoutId parentStamp receiptStamp claimStamp membershipRevision publicationRevision object settlement fingerprint");
    const { claim: c, object: o } = t;
    check(positive(t.startMs) && t.startMs <= s.issued && label(t.sourceRevision) && positive(t.publicationRevision) &&
      label(t.type) && classifyGarminRunKind(t.type) &&
      typeof t.id === "string" && /^[1-9]\d{0,18}$/.test(t.id) && hex(c) && hex(t.settlement) && hex(t.fingerprint));
    check(t.workoutId === c.slice(0, 8) + "-" + c.slice(8, 12) + "-4" + c.slice(13, 16) +
      "-8" + c.slice(17, 20) + "-" + c.slice(20, 32));
    for (const stamp of [t.parentStamp, t.receiptStamp, t.claimStamp, t.membershipRevision]) {
      const ns = firestoreRevisionInstant(stamp);
      check(ns !== undefined && ns > BigInt(0) && ns <= BigInt(s.issued) * BigInt(1000000));
    }
    check(o.key === d27Prefix + c + ".json" && hex(o.sha256) && positive(o.bytes) && o.bytes <= 8388608 &&
      typeof o.generation === "string" && /^[1-9]\d{0,29}$/.test(o.generation) &&
      matchesPublication(t, t.fingerprint, t.settlement));
  }
  for (const k of ["id", "claim", "workoutId"] as const)
    check(new Set(s.targets.map(t => t[k])).size === s.targets.length);
}

export function points(s: Selection, t: Target) {
  const doc = (db: string, path: string, limit: number): DocumentPoint => ({
    kind: "document", name: "projects/" + s.project + "/databases/" + db + "/documents/" + path, limit,
  });
  const user = "users/" + s.source.owner + "/";
  const pair = [
    doc("r1-fixture", ownerRoot(s.source.owner) + "/d27Claims/" + t.claim, 8192),
    doc("(default)", user + "healthWorkouts/" + t.workoutId, 65536),
    doc("(default)", user + "ownerWorkoutControl/d27-pub-" + t.workoutId, 32768),
  ];
  const object: ObjectPoint = { kind: "object", name: s.bucket + "/" + t.object.key,
    limit: t.object.bytes, generation: t.object.generation };
  return [...pair, object, ...pair];
}

export function charge(bill: Meter, p: PointRequest, rates: Selection["rates"]) {
  if (p.kind === "document") bill.documents++;
  else bill.objects++;
  bill.bytes += p.limit;
  bill.micros += rates[p.kind] + rates.startedKiB * Math.ceil(p.limit / 1024);
}

// Firestore REST document values. Never round a revision to JS milliseconds.
// Refuse unknown types, unsafe integers and ambiguous tagged values.
type Fields = Record<string, Record<string, unknown>>;
function unpack(fields: Fields, depth = 0): Record<string, unknown> {
  check(depth < 16 && fields && Object.getPrototypeOf(fields) === Object.prototype);
  return Object.fromEntries(Object.entries(fields).map(([key, tag]) => {
    const names = Object.keys(tag);
    check(names.length === 1);
    const type = names[0], value = tag[type];
    if (type === "arrayValue") {
      const entries = (value as { values?: Fields[string][] }).values ?? [];
      check(Array.isArray(entries) && entries.length <= 1024);
      return [key, entries.map(item => unpack({ item }, depth + 1).item)];
    }
    if (type === "mapValue") return [key, unpack((value as { fields: Fields }).fields, depth + 1)];
    if (type === "timestampValue") {
      const ns = firestoreRevisionInstant(value);
      check(ns !== undefined && ns % BigInt(1000000) === BigInt(0));
      return [key, new Date(Number(ns / BigInt(1000000)))];
    }
    if (type === "integerValue") {
      check(typeof value === "string" && Number.isSafeInteger(Number(value)) && String(Number(value)) === value);
      return [key, Number(value)];
    }
    check((type === "nullValue" && value === null) || (type === "booleanValue" && typeof value === "boolean") ||
      (type === "doubleValue" && Number.isFinite(value)) || (type === "stringValue" && typeof value === "string"));
    return [key, value];
  }));
}

export function document(text: string, name: string, stamp: string) {
  const doc = JSON.parse(text);
  check(doc.name === name && doc.updateTime === stamp);
  return unpack(doc.fields);
}

export function checkParent(t: Target, p: Record<string, unknown>) {
  const w = garminParentWorkout(t.workoutId, p);
  check(p.workoutId === t.workoutId && p.source === "garmin" && !p.sourceBundle && !p.entrySource &&
    p.publicationRevision === t.publicationRevision && p.activeGeneration === t.object.sha256 &&
    p.startDate instanceof Date && +p.startDate === t.startMs && +w.startDate === t.startMs &&
    p.endDate instanceof Date && +p.endDate === +w.endDate && w.isRunLike && p.isRunLike === true &&
    p.sourceName === w.sourceName && p.activityType === w.activityType && p.displayType === w.displayType &&
    p.durationSeconds === w.durationSeconds && p.distanceMeters === w.distanceMeters && p.distanceMiles === w.distanceMiles);
  return w;
}

export function checkReceipt(t: Target, p: Record<string, unknown>, r: Record<string, unknown>) {
  check(r.outcome === "published" && r.claim === t.claim && r.id === t.id && r.startMs === t.startMs &&
    r.fingerprint === t.fingerprint && isDeepStrictEqual(r.object, t.object) && isDeepStrictEqual(r.summary, p.d27Summary));
}

export function checkRecording(t: Target, r: Record<string, unknown>, bytes: Uint8Array) {
  check(sha(bytes) === t.object.sha256);
  const stored = parseStoredDetail(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { id: t.id, startMs: t.startMs });
  const summary = r.summary as GarminWire;
  check(classifyGarminRunKind(t.type) === (summary.kind ?? "outdoor_run"));
  check(isDeepStrictEqual(workoutSummary(stored, t.workoutId, t.object.sha256,
    t.publicationRevision, summary.importedMs, true), summary));
}

type Reason = "denied" | "consumed" | "budget" | "interrupted" | "expired" | "unavailable" | "conflict";
export function pointAdapter(authority?: Authority, reader?: PointReader) {
  if (authority?.mode !== "isolated-emulator" || !(authority.revoked instanceof AbortSignal) ||
      !reader || typeof reader.get !== "function" || !hex(authority.manifestHash)) return null;
  const seal = structuredClone({ ...authority, revoked: undefined });
  const revoked = authority.revoked;
  const read = reader.get.bind(reader);
  async function assess(manifest: unknown, signal: AbortSignal) {
    const attempted = meter();
    let receivedBytes = 0;
    const stop = (reason: Reason) => ({ synthetic: true, status: "stopped", reason, attempted, receivedBytes } as const);
    if (used.has(seal.manifestHash)) return stop("consumed");
    if (used.size >= 1024) return stop("denied");
    used.add(seal.manifestHash);
    let reason: Reason = "denied";
    try {
      check(typeof manifest === "string" && Buffer.byteLength(manifest) <= 65536 && sha(manifest) === seal.manifestHash);
      const s: Selection = JSON.parse(manifest);
      check(JSON.stringify(s) === manifest && signal instanceof AbortSignal);
      validate(s, { ...seal, revoked });
      const plan = s.targets.map(t => points(s, t));
      const reserved = meter();
      for (const point of plan.flat()) charge(reserved, point, s.rates);
      if (!fits(reserved, s.caps)) return stop("budget");
      let previous = s.issued;
      const guard = () => {
        const now = Date.now();
        if (!positive(now) || now < previous || now >= s.expires) { reason = "expired"; throw Error(); }
        previous = now;
        if (signal.aborted || revoked.aborted) { reason = "interrupted"; throw Error(); }
      };
      guard();
      const deadline = AbortSignal.timeout(s.expires - previous);
      const active = AbortSignal.any([signal, revoked, deadline]);
      async function get(point: PointRequest) {
        guard();
        if (deadline.aborted) { reason = "expired"; throw Error(); }
        reason = "budget";
        charge(attempted, point, s.rates);
        check(fits(attempted, s.caps));
        reason = "unavailable";
        const response = await new Promise<Awaited<ReturnType<PointReader["get"]>>>((resolve, reject) => {
          const cancel = () => reject(Error());
          active.addEventListener("abort", cancel, { once: true });
          read(Object.freeze({ ...point }), active).then(resolve, reject)
            .finally(() => active.removeEventListener("abort", cancel));
        }).finally(() => {
          guard();
          if (deadline.aborted) { reason = "expired"; throw Error(); }
        });
        reason = "conflict";
        check(response.body instanceof Uint8Array);
        receivedBytes += response.body.byteLength;
        check(response.name === point.name && response.body.byteLength <= point.limit);
        if (point.kind === "object") check(response.generation === point.generation && response.body.byteLength === point.limit);
        return response.body;
      }
      const counts = { existing: 0, absent: 0, unavailable: 0 };
      const decode = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(b);
      for (const [i, t] of s.targets.entries()) {
        const req = plan[i];
        const claim = document(decode(await get(req[0])), req[0].name, t.claimStamp) as Claim;
        check(claim.id === t.id && claim.state === "imported" && claim.type === t.type && claim.startMs === t.startMs);
        const p = document(decode(await get(req[1])), req[1].name, t.parentStamp);
        const w = checkParent(t, p);
        const r = document(decode(await get(req[2])), req[2].name, t.receiptStamp);
        checkReceipt(t, p, r);
        const bytes = await get(req[3]);
        checkRecording(t, r, bytes);
        for (const [j, prior] of [claim, p, r].entries()) {
          const next = req[j + 4];
          const stamp = [t.claimStamp, t.parentStamp, t.receiptStamp][j];
          check(isDeepStrictEqual(document(decode(await get(next)), next.name, stamp), prior));
        }
        if (!Object.hasOwn(p, "d27HrZones")) counts.absent++;
        else {
          check(w.garminHrZones);
          if ("reason" in w.garminHrZones) counts.unavailable++;
          else counts.existing++;
        }
      }
      guard();
      return { synthetic: true, status: "complete", reserved, attempted, receivedBytes, counts } as const;
    } catch { return stop(reason); }
  }
  return Object.freeze({ assess });
}
