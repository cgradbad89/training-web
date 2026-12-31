import { digest, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { durableReceipts, type ReceiptPort, type ReceiptScope } from "./receiptStore";
import type { Ledger } from "./reviewTransport";

// One separately provisioned cell per service and owner/source lineage.
// The reader gets only SELECT and never provisions, prunes or repairs a cell.
export function receiptCell(scope: ReceiptScope, db: Ledger, access: "observe" | "read") {
  check(scope.mode === "isolated-emulator" && ["observe","read"].includes(access));
  const key = digest(["synthetic-receipts/v1", scope.ownerDigest, scope.sourceDigest, scope.service]);
  const port: ReceiptPort = Object.freeze({
    async load(id: string) {
      check(id === key && !db.isTransaction);
      const row = db.prepare("SELECT book FROM evidence WHERE key=?").get(key);
      if (row === undefined) return null;
      check(typeof row.book === "string" && Buffer.byteLength(row.book) <= 65536);
      return row.book;
    },
    async exchange(id: string, prior: string | null, next: string) {
      check(access === "observe" && id === key && !db.isTransaction && Buffer.byteLength(next) <= 65536);
      const change = prior === null ?
        db.prepare("INSERT INTO evidence(key,book) VALUES (?,?) ON CONFLICT(key) DO NOTHING").run(key, next) :
        db.prepare("UPDATE evidence SET book=? WHERE key=? AND book=?").run(next, key, prior);
      return change.changes === 1;
    },
  });
  const book = durableReceipts(scope, port);
  check(book);
  return access === "read" ? Object.freeze({ read: book.read }) : Object.freeze({ port, book });
}
