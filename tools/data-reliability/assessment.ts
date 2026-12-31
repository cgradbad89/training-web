import { randomUUID } from "node:crypto";
import { countRun, type Counts, type StageEvidence } from "./gaps.ts";
import { account, digest, fixtureCount, owner, syntheticCase, type Point, type Target } from "./synthetic.ts";

// Synthetic metering only. Integer micro-units, including each started KiB.
// Fees deliberately nonzero so an omitted cost cannot authorize a free read.
const rates = { document: 2, object: 5, perKiB: 1 };
const ceiling = { runs: 22, requests: 110, documents: 88, objects: 22, bytes: 450_560, micros: 1_000 };
type Caps = typeof ceiling;
const pointLimit = 4_096;
const sequence = ["parent", "receipt", "detail", "parent", "receipt"] as const;

function emptyMeter() {
  return { requests: 0, documents: 0, objects: 0, bytes: 0, micros: 0 };
}
type Meter = ReturnType<typeof emptyMeter>;

function debit(meter: Meter, point: Point, target: Target) {
  const object = point === "detail";
  const bytes = object ? target.objectBytes : pointLimit;
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > pointLimit) throw Error("Invalid size");
  meter.requests++;
  if (object) meter.objects++;
  else meter.documents++;
  meter.bytes += bytes;
  meter.micros += (object ? rates.object : rates.document) + rates.perKiB * Math.ceil(bytes / 1024);
  return bytes;
}

function within(caps: Caps, runs: number, meter: Meter) {
  const needed = { runs, ...meter };
  return (Object.keys(ceiling) as (keyof Caps)[]).every(k =>
    Number.isSafeInteger(caps[k]) && caps[k] >= needed[k] && caps[k] <= ceiling[k]);
}

// Verify the recording inside the pinned bytes independently of the outer
// object checksum. A valid digest alone cannot identify the recording.
function matchesSource(source: unknown, target: Target) {
  const { owner, account, provider, workoutId, sourceId, sourceRevision,
    claim, publicationRevision, objectKey, storageGeneration, receiptId } = target;
  return JSON.stringify(source) === JSON.stringify({
    owner, account, provider, workoutId, sourceId, sourceRevision,
    claim, publicationRevision, objectKey, storageGeneration, receiptId,
  });
}

type Reason = "manifest" | "budget" | "expired" | "interrupted" | "conflict" | "unavailable" | "consumed";
type Report = {
  synthetic: true;
  attempted: Meter;
  receivedBytes: number;
} & (
  | { status: "stopped"; reason: Reason }
  | { status: "complete"; runs: number; counts: Counts }
);

// No CLI, environment switch, injected transport, or application caller.
// The closed fixture issues a single-use, owner-bound simulation authority.
// Only caps may be tightened. A new preparation never resumes a failed read.
export function prepareReview(mode?: "synthetic-only") {
  if (mode !== "synthetic-only") return null;
  const { targets, reader, contexts } = syntheticCase();
  const issued = Date.now();
  const expires = issued + 60_000;
  const scope = {
    version: 1, mode, grant: randomUUID(), owner, account, issued, expires, targets, rates,
  };
  const manifest = JSON.stringify({ ...scope, caps: ceiling });
  const estimate = emptyMeter();
  for (const { target } of targets) {
    for (const point of sequence) debit(estimate, point, target);
  }

  let consumed = false;
  async function assess(input: unknown, signal: AbortSignal): Promise<Report> {
    const attempted = emptyMeter();
    let receivedBytes = 0;
    let reason: Reason = "manifest";
    function stop(why: Reason): Report {
      return { synthetic: true, status: "stopped", reason: why, attempted, receivedBytes };
    }
    if (consumed) return stop("consumed");
    consumed = true;
    let previous = issued;
    function guard() {
      const now = Date.now();
      if (!Number.isSafeInteger(now) || now < previous || now >= expires) {
        reason = "expired";
        throw Error();
      }
      previous = now;
      if (signal?.aborted !== false) {
        reason = "interrupted";
        throw Error();
      }
    }

    try {
      guard();
      // Exact canonical bytes also reject duplicated JSON keys, coercions,
      // alternate scopes, extra controls, reordered targets, and missing pins.
      if (typeof input !== "string" || input.length > 32_768) return stop("manifest");
      const caps: Caps = JSON.parse(input).caps;
      if (!caps || JSON.stringify(Object.keys(caps)) !== JSON.stringify(Object.keys(ceiling)) ||
          input !== JSON.stringify({ ...scope, caps })) return stop("manifest");
      if (targets.length !== fixtureCount || !within(caps, targets.length, estimate)) return stop("budget");
      for (const key of ["workoutId", "sourceId", "claim", "receiptId", "objectKey"] as const) {
        const ids = new Set(targets.map(({ target }) => target[key]));
        if (ids.size !== targets.length || ids.has("")) return stop("conflict");
      }

      const counts = {} as Counts;
      for (const [index, pin] of targets.entries()) {
        const { target } = pin;
        async function get(point: Point, hash: string) {
          guard();
          reason = "budget";
          const limit = debit(attempted, point, target);
          if (!within(caps, targets.length, attempted)) throw Error();
          reason = "unavailable";
          const value = await reader.get(point, target);
          if (typeof value !== "string") throw Error();
          const size = Buffer.byteLength(value);
          receivedBytes += size;
          guard();
          reason = "conflict";
          if (size > limit || (point === "detail" && size !== limit) || digest(value) !== hash) throw Error();
          return JSON.parse(value);
        }

        if (target.owner !== owner || target.account !== account) return stop("conflict");
        const parent = await get("parent", pin.parentHash);
        if (parent.status !== "published" || parent.membership !== "unique" ||
            JSON.stringify(parent.target) !== JSON.stringify(target)) return stop("conflict");
        const receipt = await get("receipt", pin.receiptHash);
        if (receipt.outcome !== "published" ||
            JSON.stringify(receipt.target) !== JSON.stringify(target)) return stop("conflict");
        const context = contexts[index];
        if (digest(JSON.stringify(context)) !== pin.contextHash ||
            JSON.stringify(context.target) !== JSON.stringify(target)) return stop("conflict");

        const detail = await get("detail", target.activeGeneration);
        if (!matchesSource(detail.source, target)) return stop("conflict");
        // Revalidate both snapshots including their versions after the object.
        await get("parent", pin.parentHash);
        await get("receipt", pin.receiptHash);
        countRun(counts, {
          acquisition: receipt.acquisition as StageEvidence,
          retention: detail.retention as StageEvidence,
          publication: parent.publication as StageEvidence,
          reader: context.reader, qualification: context.qualification, presentation: context.presentation,
        });
      }
      guard();
      return { synthetic: true, status: "complete", runs: targets.length, attempted, receivedBytes, counts };
    } catch {
      // Do not return partial findings, identifiers or underlying exceptions.
      return stop(reason);
    }
  }
  return Object.freeze({ manifest, estimate: Object.freeze({ ...estimate }), assess });
}
