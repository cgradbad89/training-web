import { createHash } from "node:crypto";
import { opaque } from "./execution";
import type { PrivateLinkDocuments, PrivateLinkDocumentTransaction } from "./privateHealthKitLinkPersistence.server";

const base = "projects/malignant-metro/databases/training-garmin-private/documents";
const origin = "https://firestore.googleapis.com/v1/" + base;
const byteCap = 24 * 1024;
const updateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const fail = () => Error("Private link REST transaction unavailable");
const aborted = Symbol("known Firestore ABORTED");

function serverMillis(stamp: unknown): number {
  if (typeof stamp !== "string" || !updateTime.test(stamp)) throw fail();
  const time = Date.parse(stamp);
  if (!Number.isSafeInteger(time) || new Date(time).toISOString().slice(0, 19) !== stamp.slice(0, 19)) throw fail();
  return time;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
  return value as Record<string, unknown>;
}

function bounded<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(fail());
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

async function boundedJson(response: Response, signal: AbortSignal, empty: boolean) {
  const reader = response.body?.getReader();
  if (!reader) {
    if (empty) return {};
    throw fail();
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      signal.throwIfAborted();
      const item = await bounded(reader.read(), signal);
      signal.throwIfAborted();
      if (item.done) break;
      bytes += item.value.byteLength;
      if (bytes > byteCap) throw fail();
      text += decoder.decode(item.value, { stream: true });
    }
    return empty && !text.trim() ? {} : JSON.parse(text + decoder.decode()) as unknown;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Detached single-attempt REST transport. Caller must supply a reviewed owner
 * pin, explicit short-lived credentials, fetch without implicit retries, and abort. */
export function createPrivateHealthKitLinkFirestore(config: {
  ownerUid: string;
  deadline: number;
  token: (signal: AbortSignal) => Promise<string>;
  request: typeof fetch;
  signal: AbortSignal;
  now?: () => number;
}): PrivateLinkDocuments {
  if (!opaque(config.ownerUid) || !Number.isSafeInteger(config.deadline) || config.deadline <= 0) throw fail();
  const ownerHash = createHash("sha256").update(JSON.stringify(["owner-v1", config.ownerUid])).digest("hex");
  const prefix = base + "/garminPrivateLinkOwners/" + ownerHash + "/";
  const { deadline, token: issue, request, signal: callerSignal, now = Date.now } = config;

  function kind(name: string) {
    if (typeof name !== "string" || !name.startsWith(prefix) || name.length > 300) throw fail();
    const [collection, id, extra] = name.slice(prefix.length).split("/");
    if (!id || extra !== undefined) throw fail();
    if (collection === "authority" && id === "account") return collection;
    if ((collection === "nativeHeads" || collection === "verifiedNative") && uuid.test(id)) return collection;
    if ((collection === "reverseClaims" || collection === "journal" || collection === "verifiedDirect") && digest.test(id)) return collection;
    throw fail();
  }

  return {
    async transact<T>(run: (tx: PrivateLinkDocumentTransaction) => Promise<T>): Promise<T> {
      const remaining = deadline - now();
      if (!Number.isFinite(remaining) || remaining <= 0) throw fail();
      const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(Math.min(5000, Math.ceil(remaining)))]);
      function open() {
        const current = now();
        if (signal.aborted || !Number.isSafeInteger(current) || current >= deadline) throw fail();
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        let transaction: string | undefined;
        let commitDispatched = false;
        let done = false;
        let finishStarted = false;
        const reads = new Map<string, string | null>();
        let inFlight = false;
        async function rest(method: "beginTransaction" | "batchGet" | "commit" | "rollback", body: object) {
          const json = JSON.stringify(body);
          if (Buffer.byteLength(json) > byteCap) throw fail();
          open();
          const token = await bounded(issue(signal), signal);
          if (typeof token !== "string" || token.length > 8192 || !/^[A-Za-z0-9._~-]+$/.test(token)) throw fail();
          open();
          if (method === "commit") {
            if (commitDispatched) throw fail();
            commitDispatched = true;
          }
          const url = origin + ":" + method;
          const response = await bounded(request(url, {
            method: "POST", redirect: "error", cache: "no-store", signal,
            headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: json,
          }), signal);
          if (response.redirected || (response.url && response.url !== url)) {
            void response.body?.cancel().catch(() => {});
            throw fail();
          }
          const data = await boundedJson(response, signal, method === "rollback");
          if (response.ok) return data;
          if (response.status === 409 && object(object(data).error).status === "ABORTED") throw aborted;
          throw fail();
        }
        try {
          const start = object(await rest("beginTransaction", { options: { readWrite: {} } })).transaction;
          if (typeof start !== "string" || !/^[A-Za-z0-9+/=]{1,1024}$/.test(start)) throw fail();
          transaction = start;
          const result = await run({
            async get(name) {
              kind(name);
              if (finishStarted || inFlight || reads.has(name) || reads.size >= 8) throw fail();
              inFlight = true;
              try {
                const data = await rest("batchGet", { documents: [name], transaction });
                if (!Array.isArray(data) || data.length !== 1) throw fail();
                const row = object(data[0]);
                if (row.missing === name && row.found === undefined) {
                  reads.set(name, null);
                  return null;
                }
                const doc = object(row.found);
                const payload = object(object(doc.fields).payload).stringValue;
                if (row.missing !== undefined || doc.name !== name || typeof doc.updateTime !== "string" ||
                    !updateTime.test(doc.updateTime) || typeof payload !== "string") throw fail();
                const fields = JSON.parse(payload) as unknown;
                reads.set(name, doc.updateTime);
                return { name, version: doc.updateTime, fields };
              } finally { inFlight = false; }
            },
            async finish(changes) {
              if (finishStarted || inFlight) throw fail();
              finishStarted = true;
              if (changes.length === 0) {
                await rest("rollback", { transaction });
                open();
                done = true;
                return;
              }
              if (changes.length !== 3) throw fail();
              const kinds = new Set<string>();
              const writes = changes.map(change => {
                const collection = kind(change.name);
                if (kinds.has(collection) || !reads.has(change.name) ||
                    reads.get(change.name) !== change.expectedVersion ||
                    !["nativeHeads", "reverseClaims", "journal"].includes(collection) ||
                    (collection === "journal" && (change.expectedVersion !== null || change.fields === null)) ||
                    (change.fields === null && (collection !== "reverseClaims" || change.expectedVersion === null))) throw fail();
                kinds.add(collection);
                const currentDocument = change.expectedVersion === null ? { exists: false } : { updateTime: change.expectedVersion };
                if (change.fields === null) return { delete: change.name, currentDocument };
                return { update: { name: change.name, fields: { payload: { stringValue: JSON.stringify(change.fields) } } }, currentDocument };
              });
              const ack = object(await rest("commit", { transaction, writes }));
              if (!Array.isArray(ack.writeResults) || ack.writeResults.length !== writes.length ||
                  serverMillis(ack.commitTime) >= deadline) throw fail();
              open();
              done = true;
            },
          });
          if (!done) throw fail();
          return result;
        } catch (error) {
          // After an uncertain commit do not even roll back the handle. Reconcile
          // via the immutable journal in a later, separately initiated operation.
          if (transaction && !done && (!commitDispatched || error === aborted)) {
            try { await rest("rollback", { transaction }); } catch { /* server expiry is the fallback */ }
          }
          if (error !== aborted || attempt === 1) throw fail();
        }
      }
      throw fail();
    },
  };
}
