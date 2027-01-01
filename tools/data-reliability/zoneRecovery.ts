import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { previewGarminZones } from "../garmin-hosted/d27HrZonePreview.mts";
import { displays, type Snapshot } from "./fieldTrial.ts";
import { pointFixtures, type Pin } from "./pointFixtures.ts";
import { account, digest, owner } from "./synthetic.ts";
import type { GarminHrZones } from "@/utils/garminHrZones";

// Ordered, independently pinned Program 03 fixture. This is not an export
// format. No external owner, source, storage client or selection is accepted.
const selection = "a86bcf7a3ceb4950a13a067686c7f41389f69e954deef26eb3031a4231d6f381";
const fingerprint = (value: unknown) => digest(JSON.stringify(value));
const field = "d27HrZones";
const mode = "synthetic-only";
const limits = { documents: 44, objects: 22, bytes: 32 * 1024 * 1024 };
const deadlineMs = 60_000;

export type RecoveryState = {
  snapshot: Snapshot;
  journal?: { operation: string; field: typeof field; absent: true; value: GarminHrZones; phase: "applied" | "reversed" };
};
export type RecoveryAction = "apply" | "verify" | "reverse";
type Decision =
  | { status: "insert" | "remove"; journal: NonNullable<RecoveryState["journal"]> }
  | { status: "original" | "applied" | "reversed" | "conflict" | "stopped" };

// A proposal is a pure comparison. Private snapshots and authority are never
// refreshed from a conflict. The test adapter also checks database update times.
function proposal(pin: Pin, snapshot: Snapshot, value: GarminHrZones, current: () => boolean) {
  const before: RecoveryState = structuredClone({ snapshot });
  const operation = fingerprint([selection, pin, field, value]);
  const journal = { operation, field, absent: true, value, phase: "applied" } as const;
  const applied: RecoveryState = structuredClone({ snapshot, journal });
  applied.snapshot.parent.data.d27HrZones = structuredClone(value);
  const reversed: RecoveryState = structuredClone({ snapshot, journal: { ...journal, phase: "reversed" } });
  if (Object.hasOwn(snapshot.parent.data, field) || !displays(snapshot, value)) throw Error("Unsafe proposal");

  function compare(grant: typeof mode, action: RecoveryAction, state: RecoveryState, signal: AbortSignal): Decision {
    if (grant !== mode || !(signal instanceof AbortSignal) || signal.aborted || !current()) return { status: "stopped" };
    const status = isDeepStrictEqual(state, before) ? "original" : isDeepStrictEqual(state, applied) ? "applied" :
      isDeepStrictEqual(state, reversed) ? "reversed" : "conflict";
    if (status === "conflict" || (status === "applied" && !displays(state.snapshot, value))) return { status: "conflict" };
    if (action === "verify") return { status };
    if (action === "apply" && status === "original") return { status: "insert", journal: structuredClone(journal) };
    if (action === "reverse" && status === "applied") return { status: "remove", journal: structuredClone(reversed.journal!) };
    if ((action === "apply" && status === "applied") || (action === "reverse" && status === "reversed")) return { status };
    return { status: "conflict" };
  }
  return Object.freeze({ workoutId: pin.workoutId, operation, preimage: () => structuredClone(before), compare });
}

export type ZoneProposal = ReturnType<typeof proposal>;

/** One-use synthetic assessment. Only this closed fixture can supply bytes.
 * Independent of the operational diagnostic and never registered with a writer. */
export function prepareZoneRecovery(requested?: typeof mode) {
  if (requested !== mode) return null;
  const { selected, reader } = pointFixtures();
  const pins = selected.map(({ pin }) => structuredClone(pin));
  const issued = Date.now(), expires = issued + deadlineMs;
  const manifest = JSON.stringify({ schema: "zone-fixture/v1", mode, owner, account, selection, limits,
    issued, expires, nonce: randomUUID(), pins });
  let consumed = false;
  async function assess(input: string, signal: AbortSignal) {
    if (consumed) return null;
    consumed = true;
    let previous = issued;
    let stopped = false;
    const current = () => {
      const now = Date.now();
      stopped ||= !Number.isSafeInteger(now) || now < previous || now >= expires || signal.aborted;
      previous = now;
      return !stopped;
    };
    try {
      if (!(signal instanceof AbortSignal) || !current() || input !== manifest || Buffer.byteLength(input) > 65536 ||
          pins.length !== 22 || fingerprint(pins) !== selection || new Set(pins.map(p => p.workoutId)).size !== 22 ||
          pins.some((p, i) => p.owner !== owner || p.provider !== "garmin" || p.account !== account ||
            p.object.bytes > 8 * 1024 * 1024 || fingerprint(selected[i].context) !== p.contextHash) ||
          pins.reduce((n, p) => n + p.object.bytes + 81920, 0) > limits.bytes) return null;
      const counts = { existing: 0, proposed: 0, edited: 0, unavailable: 0, partial: 0 };
      const usage = { documents: 0, objects: 0, bytes: 0, fieldBytes: 0 };
      const proposals: ZoneProposal[] = [];
      for (const [i, pin] of pins.entries()) {
        const context = structuredClone(selected[i].context);
        if (fingerprint(context) !== pin.contextHash || context.withdrawn || context.membership !== "unique") return null;
        async function get(point: "parent" | "receipt" | "detail", hash: string, limit: number) {
          if (!current()) throw Error("Stopped");
          const key = point === "detail" ? "objects" : "documents";
          if (++usage[key] > limits[key] || usage.bytes + limit > limits.bytes) throw Error("Limit");
          const bytes = await reader.get(point, structuredClone(pin), signal);
          const size = Buffer.byteLength(bytes);
          if (!current() || size > limit || (point === "detail" && size !== limit) || digest(bytes) !== hash)
            throw Error("Unbound point");
          usage.bytes += size;
          return bytes;
        }
        const parent: Snapshot["parent"] = JSON.parse(await get("parent", pin.parentHash, 65536));
        const receipt: Snapshot["receipt"] = JSON.parse(await get("receipt", pin.receiptHash, 16384));
        const raw = await get("detail", pin.object.sha256, pin.object.bytes);
        const data = parent.data;
        if (context.edited) { counts.edited++; continue; }
        const result = previewGarminZones({ ...data, startDate: new Date(data.startDate), endDate: new Date(data.endDate) },
          receipt.data, raw, context.settings, null);
        if (result.status === "unchanged") { counts.existing++; continue; }
        if (result.status === "unavailable") { counts.unavailable++; continue; }
        if (result.status !== "eligible") return null;
        if (result.patch.d27HrZones.coveredMs !== data.durationSeconds * 1000) { counts.partial++; continue; }
        proposals.push(proposal(pin, { parent, receipt, context }, result.patch.d27HrZones, current));
        counts.proposed++;
        usage.fieldBytes += result.bytes;
      }
      if (!current() || fingerprint(selected.map(r => r.pin)) !== selection ||
          selected.some((r, i) => fingerprint(r.context) !== pins[i].contextHash)) return null;
      return Object.freeze({ counts, usage, proposals: Object.freeze(proposals) });
    } catch { return null; }
  }
  return Object.freeze({ manifest, assess });
}
