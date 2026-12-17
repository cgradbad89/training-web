import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { PRIVATE_IMPORT_TARGET, validPrivateImportRetry, validPrivateRetryPredecessor, type PrivateImportRetry, type Doc, type ImportPin, type PrivateImportStore, type PrivateImportTransaction,
  type PriorRetrySnapshot, type Receipt, type Stamp, type Witness } from "./durableImport.mts";

import type { AcquisitionBudgetRow } from "./durableImportBudget.mts";

type Fields = { payload: { stringValue: string } };
type RemoteDoc = { name: string; fields: Fields; createTime: string; updateTime: string };
type Write = { update: { name: string; fields: Fields }; currentDocument: { exists: boolean } | { updateTime: string } };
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
type Config = {
  token: () => Promise<string>;
  fetch: typeof fetch; now?: () => number; retry?: Readonly<{ pin: ImportPin; prior: PrivateImportRetry }>;
};

export function createPrivateImportFirestore(config: Config): PrivateImportStore {
  return scopedStore(config);
}


// This port is separate from both historical modes. The caller cannot choose a
// path or supply a transaction body. A withdrawal can only update the fifth row.
type Pilot = {
  pin: ImportPin;
  binding: string;
  checkHistory(original: PriorRetrySnapshot, retry: PriorRetrySnapshot): boolean;
  admit(signal: AbortSignal): Promise<boolean>;
};
type Head = { binding: string; revision: 1 | 2; visible: boolean };
type Inspection = (rows: PriorRetrySnapshot, head: Doc<Head> | undefined) => boolean;
export function createPilotFirestore(config: Omit<Config, "retry"> & {
  withdrawal?: (deadline: number) => typeof fetch;
}, pilot: Pilot) {
  if ("retry" in config) throw Error("conflicting slots");
  const store = scopedStore(config, pilot);
  return {
    store,
    inspect(check: Inspection, signal: AbortSignal) {
      return scopedStore(config, pilot, check).run(pilot.pin.owner, false, async () => true, undefined, signal);
    },
    withdraw(check: Inspection, deadline: number, signal: AbortSignal) {
      if (!config.withdrawal) throw Error("no withdrawal capability");
      return scopedStore({ ...config, fetch: config.withdrawal(deadline) }, pilot, check).run(pilot.pin.owner, true, async () => true, deadline, signal);
    },
  };
}

function scopedStore(config: Config, pilot?: Pilot, inspect?: Inspection): PrivateImportStore {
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
      if (pilot && (owner !== pilot.pin.owner || (write && !inspect && commitBefore !== pilot.pin.cutoff))) {
        throw Error("invalid pilot scope");
      }
      const names = siblings.map(n => root + (pilot ? "runsPilot/" : retry ? "oneTimeRetry/" : "oneTime/") + n);
      const readNames = pilot ? [...names] : retry ? [...names, ...siblings.map(n => root + "oneTime/" + n)] : names;
      if (pilot) readNames.push(...siblings.map(n => root + "oneTime/" + n),
        ...siblings.map(n => root + "oneTimeRetry/" + n), root + "runsPilot/visibility");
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
        const begun = await request("beginTransaction", { options: pilot && !write ? { readOnly: {} } : { readWrite: {} } }) as { transaction?: string };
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
        const snapshot = (i: number): PriorRetrySnapshot => [read<Receipt>(i), read<ImportPin>(i + 1),
          read<Witness>(i + 2), read<AcquisitionBudgetRow>(i + 3)];
        const head = pilot ? read<Head>(12) : undefined;
        if (pilot && (!pilot.checkHistory(snapshot(4), snapshot(8)) ||
            (!head && read<Witness>(2)) ||
            (inspect ? !inspect(snapshot(0), head) : head && (head.data.binding !== pilot.binding ||
              head.data.revision !== 1 || head.data.visible !== true)))) throw Error("closed pilot");
        const writes: Write[] = [];
        function visibility(data: Head, updateTime?: string) {
          writes.push({ update: { name: readNames[12], fields: { payload: { stringValue: JSON.stringify(data) } } },
            currentDocument: updateTime ? { updateTime } : { exists: false } });
        }
        if (pilot && inspect && write) {
          const revision = docs.get(readNames[12])?.updateTime;
          if (!revision || !head || head.data.revision !== 1 || head.data.binding !== pilot.binding ||
              head.data.visible !== true) throw Error("closed withdrawal");
          visibility({ binding: pilot.binding, revision: 2, visible: false }, revision);
        }
        function put(index: number, data: Receipt | ImportPin | Witness | AcquisitionBudgetRow, exists: boolean) {
          if (pilot && (inspect || head || !isDeepStrictEqual("pin" in data ? data.pin : data, pilot.pin))) {
            throw Error("wrong pilot pin");
          }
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
          createWitness: data => {
            put(2, data, false);
            if (pilot) visibility({ binding: pilot.binding, revision: 1, visible: true });
          },
          putReceipt: data => put(0, data, true),
        };
        const result = await fn(api);
        if (writes.length) {
          if (pilot && !inspect && writes.some(w => (w.update.name === names[0] || w.update.name === names[2]) &&
              "exists" in w.currentDocument && !w.currentDocument.exists) && !await pilot.admit(signal)) {
            throw Error("ineligible pilot");
          }
          const committed = await request("commit", { transaction, writes }) as { commitTime?: string };
          if (pilot && inspect) {
            const t = stamp(committed?.commitTime ?? "");
            if (t.seconds * 1000 + Math.floor(t.nanoseconds / 1e6) >= commitBefore!) throw Error("late withdrawal");
          }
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
