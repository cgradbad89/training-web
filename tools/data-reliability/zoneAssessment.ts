import type { KeyObject } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { digest, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { validZoneAnchors, type GarminHrZones } from "@/utils/garminHrZones";
import type { UserSettings } from "@/types/userSettings";
import { previewGarminZones } from "../garmin-hosted/d27HrZonePreview.mts";
import { charge, checkParent, checkReceipt, checkRecording, document, fits, meter,
  type PointRequest, type Target } from "./pointAdapter";
import { bounded, redeemReview, reviewPlan, type Redemption, type Ticket, type Trust } from "./reviewAuthority";

// No URL, credential, list or write method. The injected single-request
// transport maps the fixed resource to its own authenticated destination.
export type SingleGet = (request: Readonly<PointRequest & {
  method: "GET"; redirect: "error"; retries: 0;
}>, signal: AbortSignal) => Promise<Response>;

export type Candidate = {
  approval: string; scope: string; target: Target; settingsStamp: string; anchors: string;
  headChecksum: string; parent: string; value: GarminHrZones;
};

type Admission = {
  trust: Trust; verifier: KeyObject; bank: Redemption; current?: () => void; get: SingleGet; inbox?: ReturnType<typeof privateInbox>["accept"];
};

// Trusted in-memory boundary. The operator receives only assess(). An
// independently authorized custodian can collect the complete batch once.
export function privateInbox() {
  let used = false;
  let take: (() => Candidate[]) | undefined;
  return Object.freeze({
    accept(batch: Candidate[], current: () => void) {
      check(!used);
      used = true;
      take = () => { current(); return batch; };
    },
    take() {
      const release = take;
      take = undefined;
      return release?.();
    },
  });
}

// Serialized for an identity-protected preimage vault only. Timestamps in
// actual parent fields must be losslessly representable by this codec.
export function canonicalParent(data: Record<string, unknown>) {
  function normalize(x: unknown): unknown {
    if (x instanceof Date) return ["timestamp", x.toISOString()];
    if (Array.isArray(x)) return ["array", x.map(normalize)];
    if (x && typeof x === "object") {
      check(Object.getPrototypeOf(x) === Object.prototype);
      return ["map", Object.entries(x).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([k,v]) => [k, normalize(v)])];
    }
    check(x === null || typeof x === "string" || typeof x === "boolean" || Number.isFinite(x));
    return x;
  }
  return JSON.stringify(normalize(data));
}

export function verifyHead(data: Record<string, unknown>, owner: string, checksum: string) {
  check(typeof data.body === "string" && data.checksum === checksum && digest(data.body) === checksum);
  const h = JSON.parse(data.body);
  check(h.ownerID === owner && h.epoch === "garmin-d27" && h.policyRevision === 3 &&
    Number.isSafeInteger(h.lease) && h.lease >= 0 && h.lease <= Date.now() && h.draining === 0 &&
    Number.isSafeInteger(h.count) && h.count > 0 && h.count <= 3200 &&
    Array.isArray(h.chunks) && h.chunks.length === Math.ceil(h.count / 100) && Array.isArray(h.decisions) &&
    [...h.chunks, ...h.decisions].every(x => typeof x === "string" && /^[0-9a-f]{64}$/.test(x)) &&
    Number.isSafeInteger(h.version) && h.version > 0 && Number.isSafeInteger(h.history) && h.history > 0);
}

export function verifySettings(prefs: Record<string, unknown>, owner: string, anchors: string) {
  const { maxHeartRate, restingHeartRate } = prefs;
  check(prefs.uid === owner && typeof maxHeartRate === "number" && typeof restingHeartRate === "number" &&
    validZoneAnchors({ maxHr: maxHeartRate, restingHr: restingHeartRate }) &&
    digest([owner, maxHeartRate, restingHeartRate]) === anchors);
}

// Separate admission consumes an administrative permit. The returned
// assessment has no control-store capabilities and no mutable database port.
export async function admitReview(input: Admission | undefined, ticket: Ticket, signal: AbortSignal) {
  if (!input || typeof input.get !== "function") return null;
  const send = input.get;
  const session = await redeemReview(input.trust, ticket, input.verifier, input.bank, signal);
  if (!session) return null;
  const { grant, abort } = session;
  const guard = input.current;
  const current = () => { session.current(); guard?.(); };
  const { selection: s, controls: c } = grant;
  const { plan, reserved } = reviewPlan(grant);
  const scope = digest([s.project, s.bucket, s.source, grant.revision, grant.approval]);
  let consumed = false;
  const retain = input.inbox;

  async function assess() {
    if (consumed) return { status: "denied" } as const;
    consumed = true;
    const attempted = meter();
    let receivedBytes = 0, cursor = 0;
    const utf8 = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    async function next(stamp?: string | null) {
      current();
      const p = plan[cursor++];
      charge(attempted, p, s.rates);
      check(fits(attempted, s.caps));
      const response = await bounded(send(Object.freeze({ ...p, method: "GET", redirect: "error", retries: 0 }), abort), abort);
      const reader = response.body?.getReader();
      let complete = false;
      try {
        current();
        check(reader && !response.redirected && (response.status === 200 || (stamp === null && response.status === 404)));
        const length = response.headers.get("content-length");
        check(length === null || (/^\d+$/.test(length) && Number(length) <= p.limit));
        if (p.kind === "object") check(response.headers.get("x-goog-generation") === p.generation);
        const bytes = new Uint8Array(p.limit);
        let used = 0;
        while (true) {
          const chunk = await bounded(reader.read(), abort);
          current();
          if (chunk.done) break;
          check(chunk.value instanceof Uint8Array && chunk.value.length > 0 && used + chunk.value.length <= p.limit);
          bytes.set(chunk.value, used);
          used += chunk.value.length;
          receivedBytes += chunk.value.length;
        }
        complete = true;
        check(length === null || used === Number(length));
        const raw = bytes.subarray(0, used);
        if (p.kind === "object") { check(used === p.limit && stamp === undefined); return { raw }; }
        if (stamp === null) {
          const error = JSON.parse(utf8(raw)).error;
          check(response.status === 404 && error?.code === 404 && error.status === "NOT_FOUND");
          return { absent: true };
        }
        check(stamp);
        return { data: document(utf8(raw), p.name, stamp) };
      } finally {
        if (reader && !complete) void reader.cancel().catch(() => {});
      }
    }
    const doc = async (stamp: string) => {
      const { data } = await next(stamp);
      check(data);
      return data;
    };
    try {
      const head = await doc(c.head), settings = await doc(c.settings);
      verifyHead(head, s.source.owner, c.checksum);
      verifySettings(settings, s.source.owner, c.anchors);
      const counts = { existing: 0, proposed: 0, edited: 0, unavailable: 0, partial: 0 };
      const proposed: Candidate[] = [];
      for (const [i, t] of s.targets.entries()) {
        const claim = await doc(t.claimStamp);
        check(claim.id === t.id && claim.state === "imported" && claim.type === t.type && claim.startMs === t.startMs);
        const parent = await doc(t.parentStamp);
        check(parent.sourceProvider === "garmin" && parent.publicationStatus === "published");
        checkParent(t, parent);
        const receipt = await doc(t.receiptStamp);
        checkReceipt(t, parent, receipt);
        const correction = await next(c.members[i].override);
        if (correction.data) check(correction.data.workoutId === t.workoutId &&
          correction.data.userId === s.source.owner && correction.data.publicationStatus !== "withdrawn");
        const { raw } = await next();
        check(raw);
        checkRecording(t, receipt, raw);
        check(isDeepStrictEqual(parent, await doc(t.parentStamp)));
        if (!correction.absent) { counts.edited++; continue; }
        const result = previewGarminZones(parent, receipt as Parameters<typeof previewGarminZones>[1],
          utf8(raw), settings as unknown as UserSettings, null);
        if (result.status === "unchanged") counts.existing++;
        else if (result.status === "excluded") counts.edited++;
        else if (result.status === "unavailable") counts.unavailable++;
        else {
          check(result.status === "eligible" && !Object.hasOwn(parent, "d27HrZones"));
          const value = result.patch.d27HrZones;
          check(!("reason" in value));
          if (value.coveredMs !== Number(parent.durationSeconds) * 1000) { counts.partial++; continue; }
          proposed.push({ approval: grant.approval, scope, target: t, settingsStamp: c.settings, anchors: c.anchors,
            headChecksum: c.checksum, parent: canonicalParent(parent), value });
          counts.proposed++;
        }
      }
      check(isDeepStrictEqual(head, await doc(c.head)) && isDeepStrictEqual(settings, await doc(c.settings)));
      check(cursor === plan.length && isDeepStrictEqual(attempted, reserved));
      current();
      retain?.(proposed, current);
      return { status: "complete", synthetic: true, counts, attempted, reserved, receivedBytes } as const;
    } catch {
      return { status: "stopped", synthetic: true, attempted, receivedBytes,
        reason: abort.aborted ? "interrupted" : Date.now() >= s.expires ? "expired" : "unverified" } as const;
    }
  }

  return Object.freeze({ assess });
}
