import { createHash } from "node:crypto";
import { PRIVATE_IMPORT_TARGET, validPrivateImportRetry, validPrivateRetryPredecessor, type PrivateImportRetry, type Doc, type ImportPin, type PrivateImportStore, type PrivateImportTransaction,
  type Receipt, type Stamp, type Witness } from "./durableImport.mts";

import type { AcquisitionBudgetRow } from "./durableImportBudget.mts";

type Fields = { payload: { stringValue: string } };
type RemoteDoc = { name: string; fields: Fields; createTime: string; updateTime: string };
type Write = { update: { name: string; fields: Fields }; currentDocument: { exists: boolean } };
const maxBytes = 128 * 1024;
const stamp = (s: string): Stamp => {
  const m = typeof s === "string" && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(s);
  if (!m) throw Error("invalid server timestamp");
  const ms = Date.parse(m[1] + "Z");
  if (!Number.isSafeInteger(ms)) throw Error("invalid server timestamp");
  return { seconds: ms / 1000, nanoseconds: Number((m[2] ?? "").padEnd(9, "0")) };
};

export function decodePrivateImportFirestoreDoc<T>(doc: RemoteDoc): Doc<T> {
  if (typeof doc.fields?.payload?.stringValue !== "string") throw Error("invalid private state");
  return { data: JSON.parse(doc.fields.payload.stringValue) as T, create: stamp(doc.createTime), update: stamp(doc.updateTime) };
}

async function responseJson(response: Response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error("private Firestore response unavailable");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let json = "";
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(json + decoder.decode()) as unknown;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw Error("private Firestore response too large");
      }
      json += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

// Explicit REST only; no SDK retry, ambient credentials, redirect or default DB fallback.
// Nothing in application/worker composition constructs this detached adapter.
export function createPrivateImportFirestore(config: {
  token: () => Promise<string>;
  fetch: typeof fetch; now?: () => number; retry?: Readonly<{ pin: ImportPin; prior: PrivateImportRetry }>;
}): PrivateImportStore {
  if ("project" in config || "database" in config) throw Error("private Firestore target cannot be overridden");
  const retry = config.retry;
  if (retry !== undefined && (!validPrivateImportRetry(retry.prior) || !retry.pin?.acquisition)) throw Error("invalid retry scope");
  const base = "projects/" + PRIVATE_IMPORT_TARGET.project + "/databases/" + PRIVATE_IMPORT_TARGET.database + "/documents";
  const now = config.now ?? Date.now;
  const transport = config.fetch;
  const issueToken = config.token;
  return {
    async run(owner, write, fn, commitBefore, operationSignal) {
      if (write && (!Number.isSafeInteger(commitBefore) || commitBefore! <= 0)) throw Error("private write requires cutoff");
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(owner)) throw Error("invalid private receipt owner");
      const ownerKey = createHash("sha256").update(owner).digest("hex");
      if (retry && retry.pin.owner !== owner) throw Error("invalid retry owner");
      const root = base + "/garminPrivateImportOwners/" + ownerKey + "/";
      const siblings = ["receipt", "dispatch", "publication", "acquisitionBudget"];
      const names = siblings.map(n => root + (retry ? "oneTimeRetry/" : "oneTime/") + n);
      const readNames = retry ? [...names, ...siblings.map(n => root + "oneTime/" + n)] : names;
      const timeout = AbortSignal.timeout(5000);
      const signal = operationSignal ? AbortSignal.any([timeout, operationSignal]) : timeout;
      let commitDispatched = false;
      async function request(method: "beginTransaction" | "batchGet" | "commit" | "rollback", body: object) {
        const token = await issueToken();
        if (typeof token !== "string" || token.length > 8192 || !/^[A-Za-z0-9._~-]+$/.test(token)) throw Error("private Firestore token unavailable");
        const encoded = JSON.stringify(body);
        if (signal.aborted || encoded.length > maxBytes) throw Error("private Firestore transport closed");
        if (method === "commit") {
          const t = now();
          if (commitDispatched || (commitBefore !== undefined &&
              (!Number.isSafeInteger(t) || t < 0 || t >= commitBefore))) throw Error("private Firestore commit closed");
          commitDispatched = true;
        }
        // No await, token fallback, redirects or explicit retries after final check.
        return responseJson(await transport("https://firestore.googleapis.com/v1/" + base + ":" + method, {
          method: "POST", redirect: "error", cache: "no-store", signal,
          headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: encoded,
        }));
      }

      let transaction: string | undefined;
      try {
        const begun = await request("beginTransaction", { options: { readWrite: {} } }) as { transaction?: string };
        transaction = begun?.transaction;
        if (typeof transaction !== "string" || !/^[A-Za-z0-9+/=]{1,1024}$/.test(transaction)) throw Error("invalid private transaction");
        const rows = await request("batchGet", { documents: readNames, transaction }) as { found?: RemoteDoc; missing?: string }[];
        if (!Array.isArray(rows) || rows.length !== readNames.length) throw Error("incomplete private snapshot");
        const docs = new Map<string, RemoteDoc | undefined>();
        for (const row of rows) {
          const name = row.found?.name ?? row.missing;
          if (!name || !readNames.includes(name) || docs.has(name) || Boolean(row.found) === Boolean(row.missing)) {
            throw Error("invalid private snapshot binding");
          }
          docs.set(name, row.found);
        }
        function read<T>(index: number) {
          const doc = docs.get(readNames[index]);
          if (!doc) return undefined;
          return decodePrivateImportFirestoreDoc<T>(doc);
        }
        if (retry && !validPrivateRetryPredecessor(retry.pin, retry.prior,
          [read<Receipt>(4), read<ImportPin>(5), read<Witness>(6), read<AcquisitionBudgetRow>(7)], now())) {
          await request("rollback", { transaction });
          throw Error("ineligible retry predecessor");
        }
        const writes: Write[] = [];
        function put(index: number, data: Receipt | ImportPin | Witness | AcquisitionBudgetRow, exists: boolean) {
          const name = names[index];
          if (!write || writes.some(w => w.update.name === name)) throw Error("invalid private mutation");
          writes.push({ update: { name, fields: { payload: { stringValue: JSON.stringify(data) } } }, currentDocument: { exists } });
        }
        const api: PrivateImportTransaction = {
          readAcquisitionBudget: async () => read<AcquisitionBudgetRow>(3),
          createAcquisitionBudget: data => put(3, data, false),
          putAcquisitionBudget: data => put(3, data, true),
          readReceipt: async () => read<Receipt>(0),
          readDispatch: async () => read<ImportPin>(1),
          readWitness: async () => read<Witness>(2),
          createReceipt: data => put(0, data, false),
          createDispatch: data => put(1, data, false),
          createWitness: data => put(2, data, false),
          putReceipt: data => put(0, data, true),
        };
        const result = await fn(api);
        if (writes.length) {
          const committed = await request("commit", { transaction, writes }) as { commitTime?: string };
          if (writes.some(w => w.update.name === names[3])) {
            const committedAt = stamp(committed?.commitTime ?? "");
            const deadline = commitBefore!;
            const seconds = Math.floor(deadline / 1000);
            if (committedAt.seconds > seconds || (committedAt.seconds === seconds &&
                committedAt.nanoseconds >= (deadline % 1000) * 1e6)) throw Error("budget commit too late");
          }
        } else {
          await request("rollback", { transaction });
        }
        return result;
      } catch {
        // Do not retry a fire-and-forget/ambiguous Commit or repeat BeginTransaction.
        // Uncommitted transaction IDs expire server-side.
        throw Error("private Firestore transaction unavailable");
      }
    },
  };
}
