import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { d27Prefix, matchesPublication } from "@/lib/garmin/d27Detail.server";
import { previewGarminZones } from "../garmin-hosted/d27HrZonePreview.mts";
import { digest as fingerprint } from "@/lib/garmin/routineContracts.server";
import { syncLimits } from "@/lib/garmin/scheduledSync.server";
import { account, digest, fixtureCount, owner, type Point } from "./synthetic.ts";
import { pointFixtures, type Pin, type Recording } from "./pointFixtures.ts";
import { fieldTrial, type Snapshot } from "./fieldTrial.ts";

// Illustrative integer micro-units, not a tariff. Bound whole documents
// independently from the exact immutable object length. No metadata probe.
const rates = { document: 2, object: 5, started8KiB: 1 };
const sequence = ["parent", "receipt", "detail", "parent", "receipt"] as const;
const ceiling = { requests: 110, documents: 88, objects: 22, bytes: 32 * 1024 * 1024, micros: 5000 };
type Meter = typeof ceiling;
type Stop = "manifest" | "budget" | "expired" | "interrupted" | "unavailable" | "conflict" | "consumed";
const empty = (): Meter => ({ requests: 0, documents: 0, objects: 0, bytes: 0, micros: 0 });

function debit(meter: Meter, point: Point, pin: Pin) {
  const bytes = point === "detail" ? pin.object.bytes : point === "parent" ? 65536 : 16384;
  meter.requests++;
  if (point === "detail") meter.objects++;
  else meter.documents++;
  meter.bytes += bytes;
  meter.micros += (point === "detail" ? rates.object : rates.document) + rates.started8KiB * Math.ceil(bytes / 8192);
  return bytes;
}

function within(caps: Meter, bill: Meter) {
  return (Object.keys(ceiling) as (keyof Meter)[]).every(key =>
    Number.isSafeInteger(caps[key]) && caps[key] >= bill[key] && caps[key] <= ceiling[key]);
}

function bound(pin: Pin, context: Recording["context"]) {
  const { claim, object, workoutId, id, startMs, sourceRevision } = pin;
  const { imported } = context;
  return pin.owner === owner && pin.account === account && pin.provider === "garmin" &&
    sourceRevision === "fixture-v1" && typeof id === "string" && /^[1-9]\d{0,18}$/.test(id) && Number.isSafeInteger(startMs) &&
    claim === fingerprint([owner, account, id, sourceRevision]) &&
    workoutId === claim.slice(0, 8) + "-" + claim.slice(8, 12) + "-4" + claim.slice(13, 16) +
      "-8" + claim.slice(17, 20) + "-" + claim.slice(20, 32) &&
    pin.receiptId === "d27-pub-" + workoutId && object.key === d27Prefix + claim + ".json" &&
    typeof object.generation === "string" && /^[1-9]\d{0,29}$/.test(object.generation) && /^[a-f0-9]{64}$/.test(object.sha256) &&
    Number.isSafeInteger(object.bytes) && object.bytes > 0 && object.bytes <= syncLimits.bytesPerAcquisition &&
    [pin.publicationRevision, pin.parentVersion, pin.receiptVersion, context.settingsVersion, context.overrideVersion]
      .every(version => Number.isSafeInteger(version) && version > 0) &&
    [pin.parentHash, pin.receiptHash, pin.receiptFingerprint].every(v => /^[a-f0-9]{64}$/.test(v)) &&
    fingerprint(context) === pin.contextHash && context.owner === owner && context.account === account &&
    context.settings.uid === owner && context.claim === claim && context.workoutId === workoutId &&
    context.sourceRevision === sourceRevision && context.generation === object.sha256 &&
    context.membership === "unique" && context.withdrawn === false && typeof context.edited === "boolean" &&
    imported.state === "imported" && imported.type === "running" && imported.id === id && imported.startMs === startMs &&
    context.settlement === fingerprint(object);
}

function verifyPair(pin: Pin, { parent, receipt, context }: Snapshot) {
  const p = parent.data, r = receipt.data;
  if (parent.version !== pin.parentVersion || receipt.version !== pin.receiptVersion ||
      p.sourceProvider !== "garmin" || p.source !== "garmin" || p.publicationStatus !== "published" ||
      p.workoutId !== pin.workoutId || p.activeGeneration !== pin.object.sha256 ||
      p.publicationRevision !== pin.publicationRevision || r.outcome !== "published" ||
      r.id !== pin.id || r.startMs !== pin.startMs || r.claim !== pin.claim ||
      r.fingerprint !== pin.receiptFingerprint || !isDeepStrictEqual(r.object, pin.object) ||
      !matchesPublication(r, r.fingerprint, context.settlement) ||
      !isDeepStrictEqual(r.summary, p.d27Summary)) throw Error("Unbound publication");
}

function evaluate({ parent: { data }, context, receipt }: Snapshot, raw: string) {
  const result = previewGarminZones({ ...data, startDate: new Date(data.startDate), endDate: new Date(data.endDate) },
    receipt.data, raw, context.settings, null);
  if (result.status === "conflict" || result.status === "missing") throw Error("Inconsistent publication");
  if (context.edited || result.status === "excluded") return { state: "edited" } as const;
  if (result.status === "unchanged") return { state: "existing" } as const;
  if (result.status === "unavailable") return { state: "unqualified" } as const;
  const zones = result.patch.d27HrZones;
  if (zones.coveredMs !== data.durationSeconds * 1000) return { state: "partial" } as const;
  return { state: "proposed", zones } as const;
}

/** Closed, one-use, synthetic selection. No authority from callers, settings,
 * dates, environment variables or an adapter supplied by the caller. */
export function preparePointReview(mode?: "synthetic-only") {
  if (mode !== "synthetic-only") return null;
  const { selected, reader } = pointFixtures();
  const issued = Date.now(), expires = issued + 60000;
  const pins = structuredClone(selected.map(row => row.pin));
  const scope = { version: 2, mode, issued, expires, grant: randomUUID(), owner, account, pins, rates };
  const manifest = JSON.stringify({ ...scope, caps: ceiling });
  const estimate = empty();
  for (const pin of pins) for (const point of sequence) debit(estimate, point, pin);
  let consumed = false;

  async function inspect(input: unknown, signal: AbortSignal) {
    const attempted = empty();
    let receivedBytes = 0;
    function stop(reason: Stop) {
      return { status: "stopped", synthetic: true, reason, attempted, receivedBytes } as const;
    }
    if (consumed) return stop("consumed");
    consumed = true;
    let previous = issued;
    let reason: Stop = "manifest";
    try {
      if (typeof input !== "string" || Buffer.byteLength(input) > 65536) return stop("manifest");
      const caps: Meter = JSON.parse(input).caps;
      if (!caps || !isDeepStrictEqual(Object.keys(caps), Object.keys(ceiling)) ||
          input !== JSON.stringify({ ...scope, caps })) return stop("manifest");
      reason = "conflict";
      if (pins.length !== fixtureCount || !pins.every((p, i) => bound(p, selected[i].context))) return stop("conflict");
      for (const key of ["workoutId", "id", "claim", "receiptId"] as const)
        if (new Set(pins.map(p => p[key])).size !== pins.length) return stop("conflict");
      if (!within(caps, estimate)) return stop("budget");

      function guard() {
        const now = Date.now();
        if (!Number.isSafeInteger(now) || now < previous || now >= expires) {
          reason = "expired";
          throw Error();
        }
        previous = now;
        if (signal?.aborted !== false) { reason = "interrupted"; throw Error(); }
      }
      guard();
      const deadline = AbortSignal.timeout(expires - previous);
      const active = AbortSignal.any([signal, deadline]);
      async function get(point: Point, pin: Pin) {
        guard();
        reason = "budget";
        const limit = debit(attempted, point, pin);
        if (!within(caps, attempted)) throw Error();
        reason = "unavailable";
        let raw: string;
        try {
          // The caller can stop even when an in-flight port never settles.
          // No second attempt or partial findings after an uncertain charge.
          raw = await new Promise<string>((resolve, reject) => {
            const cancel = () => reject(Error("Stopped"));
            active.throwIfAborted();
            active.addEventListener("abort", cancel, { once: true });
            reader.get(point, structuredClone(pin), active).then(resolve, reject)
              .finally(() => active.removeEventListener("abort", cancel));
          });
        } catch {
          guard();
          if (deadline.aborted) reason = "expired";
          throw Error();
        }
        if (typeof raw !== "string") throw Error();
        const size = Buffer.byteLength(raw);
        receivedBytes += size;
        guard();
        if (deadline.aborted) { reason = "expired"; throw Error(); }
        reason = "conflict";
        const hash = point === "detail" ? pin.object.sha256 : point === "parent" ? pin.parentHash : pin.receiptHash;
        if (size > limit || (point === "detail" && size !== limit) || digest(raw) !== hash) throw Error();
        return raw;
      }
      const counts = { existing: 0, proposed: 0, unqualified: 0, partial: 0, edited: 0 };
      const stillSelected = () => pins.every((p, i) => bound(p, selected[i].context));
      let createPilot: (() => ReturnType<typeof fieldTrial>) | undefined;
      for (const [i, pin] of pins.entries()) {
        const context = selected[i].context;
        const parent = JSON.parse(await get("parent", pin));
        const receipt = JSON.parse(await get("receipt", pin));
        const snapshot: Snapshot = { parent, receipt, context };
        verifyPair(pin, snapshot);
        const raw = await get("detail", pin);
        await get("parent", pin);
        await get("receipt", pin);
        if (!bound(pin, context)) return stop("conflict");
        const result = evaluate(snapshot, raw);
        counts[result.state]++;
        // The issued order names exactly the first pin for rehearsal. Never
        // silently substitute another eligible record for an ineligible first.
        if (i === 0 && result.state === "proposed") {
          createPilot = () => fieldTrial(snapshot, result.zones, issued, expires, previous, signal, stillSelected);
        }
      }
      guard();
      if (!stillSelected()) return stop("conflict");
      const pilot = createPilot?.();
      return { status: "complete", synthetic: true, attempted, receivedBytes, counts, pilot } as const;
    } catch {
      return stop(reason);
    }
  }
  return Object.freeze({ manifest, estimate: Object.freeze(estimate), inspect });
}
