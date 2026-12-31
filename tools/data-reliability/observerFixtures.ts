import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "@/lib/garmin/routineContracts.server";
import type { Binding } from "./receiptGate";
import type { Slot } from "./executionReceipts";
import { receiptCell } from "./receiptCell";
import type { Ledger } from "./reviewTransport";

export const revision = "1".repeat(40);
export const owner = "fixture";
export const when = Date.parse("2027-01-03T14:07:00Z");

// Loaded only for an offline test. No dependency or runtime service setup.
export function observation(job: Slot["job"], source: unknown) {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
    DatabaseSync: new (path: string, opts?: { readOnly: true }) => Ledger & { exec(sql: string): void; close(): void };
  };
  const path = join(mkdtempSync(join(tmpdir(), "synthetic-observer-")), "cell.db");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE evidence(key TEXT PRIMARY KEY, book TEXT NOT NULL)");
  const scope = { mode: "isolated-emulator" as const, service: job === "d27" ? "d27-worker" as const : "half-marathon-capture" as const,
    ownerDigest: digest(owner), sourceDigest: digest(source) };
  const store = receiptCell(scope, db, "observe");
  if (!("port" in store)) throw Error();
  const tasks: Promise<void>[] = [];
  const stop = new AbortController();
  const slot: Slot = { job, attempt: 1, scheduledAt: job === "d27" ? when : Date.parse("2027-01-03T17:00:00Z") };
  const binding: Binding = { slot, scope, revision, instance: digest(slot), stop: stop.signal, port: store.port,
    track(work) { tasks.push(work); } };
  async function reopen(point = slot) {
    await Promise.all(tasks);
    const fresh = new DatabaseSync(path, { readOnly: true });
    try {
      const read = receiptCell(scope, fresh, "read");
      if (!("read" in read)) throw Error();
      return await read.read(point);
    } finally { fresh.close(); }
  }
  return { slot, binding, reopen, tasks, stop, book: store.book, close: () => db.close() };
}
