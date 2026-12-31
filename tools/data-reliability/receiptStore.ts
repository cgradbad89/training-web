import { digest, exact, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { completion, duration, emptyCounts, validSlot, type Slot, type End, type Outcome } from "./executionReceipts.ts";

export type ReceiptPort = {
  // One scoped, bounded cell. Null means confirmed absence. Uncertainty throws.
  load(key: string): Promise<string | null>;
  exchange(key: string, expected: string | null, next: string): Promise<boolean>;
};
export type ReceiptScope = {
  mode: "isolated-emulator"; ownerDigest: string; sourceDigest: string;
  service: "d27-worker" | "half-marathon-capture";
};
type Delivery = "acknowledged" | "rejected";
type Start = { revision: string; startedAt: number; instance: string };
type Row = { scheduledAt: number; attempt: number; delivery: Delivery | null; start: Start | null; end: End | null };
type Book = { schema: 1; key: string; updatedAt: number; rows: Row[] };
const week = 7 * 86400000;
const maxBytes = 65536;
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const revision = (v: unknown) => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
const time = (n: number) => Number.isSafeInteger(n) && n > 0;
const matches = (a: Pick<Slot, "attempt" | "scheduledAt">, b: Slot) =>
  a.attempt === b.attempt && a.scheduledAt === b.scheduledAt;

// Reject unknown fields or raw causes even on reads from a corrupt store.
// The checksum detects damage. The backing service must authenticate the writer.
function validateEnd(end: End, job: Slot["job"], start: number, last: number) {
  const interrupted = end.status === "interrupted";
  exact(end, "endedAt durationMs responseCode status reason counts" +
    (interrupted ? "" : job === "d27" ? " daily" : " validation"));
  check(time(end.endedAt) && end.endedAt <= last && end.durationMs === end.endedAt - start && end.durationMs >= 0 &&
    (interrupted || end.durationMs < duration(job)));
  const code = end.responseCode;
  check(code === null || (Number.isSafeInteger(code) && code >= 100 && code <= 599));
  const c = end.counts;
  exact(c, Object.keys(emptyCounts()).join(" "));
  check(Object.values(c).every(n => Number.isSafeInteger(n) && n >= 0 && n <= 124));
  check(["succeeded","partial","failed","no-eligible","duplicate","held","interrupted"].includes(end.status));
  check(["verified","none-due","replay","unverified","paused","budget","deferred","daily","checkpoint",
    "abstained","incomplete","in-progress","timeout","cancelled","processing"].includes(end.reason));
  if (interrupted) {
    check(Object.values(c).every(n => n === 0) &&
      end.reason === (end.durationMs >= duration(job) ? "timeout" : "cancelled"));
    return;
  }
  if (job === "d27") {
    check(end.daily && ["verified","nothing-new","not-due","unknown","failed"].includes(end.daily) &&
      (end.daily === "verified") === (c.daysStored > 0) && c.published <= c.imported && c.imported <= 80 &&
      c.duplicates <= c.skipped && c.skipped + c.deferred <= 80 &&
      !(c.persisted || c.checkpoints || c.abstained || c.sourceRetries || c.failed));
  } else {
    check(end.validation && ["off","idle","complete","incomplete","duplicate","in_progress","missed","failed","unverified"]
      .includes(end.validation) && !(c.imported || c.published || c.daysStored || c.skipped) &&
      c.checkpoints <= 32 && c.persisted <= c.checkpoints + 1 && c.abstained <= c.persisted && c.sourceRetries <= 64);
  }
  if (end.status === "succeeded") {
    check(!c.failed && !c.deferred && (end.reason === "verified" || end.reason === "abstained"));
    if (job === "d27") check(c.published === c.imported && c.published + c.daysStored > 0 &&
      end.daily !== "failed" && end.daily !== "unknown" && end.reason === "verified");
    else check(c.persisted > 0 && ["off","idle","complete","duplicate"].includes(end.validation!) &&
      (end.reason === "abstained") === (c.abstained > 0));
  }
}

function validate(book: Book, key: string, job: Slot["job"], now: number) {
  exact(book, "schema key updatedAt rows");
  check(book.key === key && book.schema === 1 && time(book.updatedAt) && book.updatedAt <= now &&
    Array.isArray(book.rows) && book.rows.length <= 32);
  const seen = new Set<string>();
  for (const row of book.rows) {
    exact(row, "scheduledAt attempt delivery start end");
    const id = row.scheduledAt + "/" + row.attempt;
    check(!seen.has(id) && validSlot({ ...row, job }) && row.scheduledAt <= book.updatedAt &&
      row.scheduledAt > book.updatedAt - week && (row.delivery === null ||
      row.delivery === "acknowledged" || row.delivery === "rejected"));
    seen.add(id);
    if (!row.start) { check(row.start === null && row.end === null && row.delivery); continue; }
    exact(row.start, "startedAt revision instance");
    const { startedAt, revision: rev, instance } = row.start;
    check(revision(rev) && hash(instance) && time(startedAt) && row.scheduledAt <= startedAt && startedAt <= book.updatedAt &&
      startedAt - row.scheduledAt < (job === "d27" ? 4 : 1) * 3600000);
    if (row.end !== null) validateEnd(row.end, job, startedAt, book.updatedAt);
  }
}

function unpack(raw: string | null, key: string, job: Slot["job"], now: number): Book {
  if (raw === null) return { key, schema: 1, updatedAt: now, rows: [] };
  check(typeof raw === "string" && Buffer.byteLength(raw) <= maxBytes);
  const decoded = JSON.parse(raw);
  exact(decoded, "book checksum");
  check(raw === JSON.stringify(decoded) && decoded.checksum === digest(decoded.book));
  validate(decoded.book, key, job, now);
  return decoded.book;
}

/** Detached emulator only. Each observation reloads authoritative state once
 * and makes at most one compare-and-swap. A lost response is never replayed. */
export function durableReceipts(scope?: ReceiptScope, port?: ReceiptPort, observe = Date.now) {
  if (scope?.mode !== "isolated-emulator" || !port || !hash(scope.ownerDigest) || !hash(scope.sourceDigest) ||
      !["d27-worker", "half-marathon-capture"].includes(scope.service)) return null;
  const service = scope.service;
  const job = service === "d27-worker" ? "d27" : "half-marathon";
  const key = digest(["synthetic-receipts/v1", scope.ownerDigest, scope.sourceDigest, service]);
  const load = port.load.bind(port);
  const exchange = port.exchange.bind(port);
  let last = 0;
  function clock() {
    const now = observe();
    check(time(now) && now >= last);
    return last = now;
  }
  function allow(slot: Slot, now: number) {
    exact(slot, "job scheduledAt attempt");
    check(slot.job === job && validSlot(slot) && slot.scheduledAt <= now && slot.scheduledAt > now - week);
  }
  async function update(slot: Slot | null, change?: (r: Row, b: Book, now: number) => void) {
    try {
      const point = slot && structuredClone(slot);
      const now = clock();
      if (change) { check(point); allow(point, now); }
      const raw = await load(key);
      const book = unpack(raw, key, job, now);
      book.rows = book.rows.filter(r => r.scheduledAt > now - week);
      if (point && change) {
        let row = book.rows.find(r => matches(r, point));
        if (!row) {
          row = { scheduledAt: point.scheduledAt, attempt: point.attempt, delivery: null, start: null, end: null };
          book.rows.push(row);
        }
        change(row, book, now);
      }
      book.updatedAt = now;
      validate(book, key, job, clock());
      const encoded = JSON.stringify({ book, checksum: digest(book) });
      check(Buffer.byteLength(encoded) <= maxBytes);
      return await exchange(key, raw, encoded) === true ? "recorded" : "conflict";
    } catch { return "unconfirmed"; }
  }
  async function start(slot: Slot, rev: string, instance: string) {
    if (!revision(rev) || !hash(instance)) return "unconfirmed";
    return update(slot, (row, book, now) => {
      check(!row.start && !book.rows.some(r => r.start?.instance === instance));
      if (row.attempt > 1) {
        const prior = book.rows.find(r => r.scheduledAt === row.scheduledAt && r.attempt === row.attempt - 1);
        check(prior?.start && now - prior.start.startedAt >= 600000 && (!prior.end ||
          prior.end.responseCode === 503 || prior.delivery === "rejected" || prior.end.status === "interrupted"));
      }
      row.start = { startedAt: now, revision: rev, instance };
    });
  }
  async function finish(slot: Slot, rev: string, instance: string, outcome: Outcome, responseCode: number | null, endedAt?: number) {
    let result: Outcome;
    try { result = structuredClone(outcome); } catch { return "unconfirmed"; }
    return update(slot, (row, _book, now) => {
      check(row.start && !row.end && row.start.instance === instance && row.start.revision === rev && result.job === job);
      // Preserve handler completion time even when an independent witness
      // or the start CAS resolves after the scheduled response was formed.
      check(endedAt === undefined || (Number.isSafeInteger(endedAt) && endedAt <= now));
      row.end = completion(result, responseCode, row.start.startedAt, endedAt ?? now);
    });
  }
  function delivery(slot: Slot, observed: Delivery) {
    return update(slot, row => {
      check(row.delivery === null && (observed === "acknowledged" || observed === "rejected"));
      row.delivery = observed;
    });
  }
  async function read(slot: Slot) {
    try {
      const point = structuredClone(slot);
      allow(point, clock());
      const raw = await load(key);
      const now = clock();
      allow(point, now);
      const rows = unpack(raw, key, job, now).rows.filter(r => r.scheduledAt > now - week);
      const row = rows.find(r => matches(r, point));
      let lastSuccessAt: number | null = null;
      for (const r of rows) if (r.end?.status === "succeeded")
        lastSuccessAt = Math.max(lastSuccessAt ?? 0, r.end.endedAt);
      const status = row?.end?.status ?? (!row?.start ? "missing" :
        now - row.start.startedAt >= duration(job) ? "unfinished" : "running");
      const c = row?.end?.counts;
      const validation = row?.end?.validation;
      const evaluated = validation && validation !== "off" && validation !== "idle" ? 1 : 0;
      const totals = c && status !== "interrupted" ? {
        processed: job === "d27" ? c.imported + c.deferred + c.skipped + c.daysStored : c.checkpoints + evaluated,
        skipped: c.skipped + (job === "half-marathon" ? c.duplicates : 0),
        updated: c.published + c.persisted + c.daysStored,
      } : null;
      return { synthetic: true, service, job, scheduledAt: point.scheduledAt, attempt: point.attempt,
        delivery: row?.delivery ?? "unknown", startedAt: row?.start?.startedAt, revision: row?.start?.revision,
        ...row?.end, status, totals, lastSuccessAt };
    } catch { return null; }
  }
  // Explicit maintenance for an idle book. Reads never rewrite the cell.
  return Object.freeze({ start, finish, delivery, read, expire: () => update(null) });
}
