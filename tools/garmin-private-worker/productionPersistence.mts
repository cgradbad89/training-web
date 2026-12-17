// Detached production persistence wiring. Nothing here starts a worker or loads a credential.
import { createHash } from "node:crypto";
import { createPrivateObjectWitness } from "./privateObjectWitness.mts";
import { createRunsPilot, type PilotAuthority, type PilotGrant } from "./runsPilot.mts";
import type { LocalOwnerWorkerCandidate } from "./localOwnerWorkerFactory.mts";
import { createPrivateImportFirestore } from "./durableImportFirestore.mts";
import { privateImportObjectKey, PRIVATE_IMPORT_TARGET, type ImportPin, type PrivateImportRetry, type PrivateImportStore } from "./durableImport.mts";
import { createSingleAttemptWrite, NativeStorageWriteError } from "./singleAttemptWrite.mts";

const fsBase = "https://firestore.googleapis.com/v1/projects/" + PRIVATE_IMPORT_TARGET.project +
  "/databases/" + PRIVATE_IMPORT_TARGET.database + "/documents";
const gcsOrigin = "https://storage.googleapis.com";
const gcsBucket = "malignant-metro-training-garmin-private";
const gcsUpload = "/upload/storage/v1/b/" + gcsBucket + "/o";
const gcsRead = "/storage/v1/b/" + gcsBucket + "/o/";
const denied = () => Error("Private persistence transport closed");
const transaction = /^[A-Za-z0-9+/=]{1,1024}$/;
const generation = /^[1-9][0-9]{0,29}$/;
const objectPath = /^private-import%2F[a-f0-9]{64}$/;
const siblings = ["receipt", "dispatch", "publication", "acquisitionBudget"] as const;
const ownerDocument = new RegExp("^" + fsBase.slice(fsBase.indexOf("/v1/") + 4) +
  "/garminPrivateImportOwners/([a-f0-9]{64})/(oneTime|oneTimeRetry)/receipt$");

type GcsToken = (signal: AbortSignal) => Promise<string>;
type Config = Readonly<{
  cutoff: number;
  now?: () => number;
  shutdown?: AbortSignal;
  getFirestoreToken: () => Promise<string>;
  getGcsCreateToken: GcsToken;
  getGcsReadToken: GcsToken;
  readRequest?: typeof fetch;
  retry?: Readonly<{ pin: ImportPin; prior: PrivateImportRetry }>;
}>;
type Valid = Readonly<{ url: URL; init: RequestInit; signal: AbortSignal }>;

function pinRequest(input: Parameters<typeof fetch>[0], init: RequestInit | undefined, shutdown?: AbortSignal): Valid {
  if (typeof input !== "string" || !init?.signal || init.signal.aborted || shutdown?.aborted || init.redirect !== "error" ||
      init.cache !== "no-store") throw denied();
  const url = new URL(input);
  if (url.href !== input || url.protocol !== "https:" || url.username || url.password || url.hash) throw denied();
  const signal = shutdown ? AbortSignal.any([shutdown, init.signal]) : init.signal;
  return { url, init: { ...init, signal }, signal };
}

function readOnlyFirestore(url: URL, init: RequestInit, retry?: Config["retry"], names?: string[]) {
  if (init.method !== "POST" || typeof init.body !== "string" || init.body.length > 128 * 1024) return false;
  const body: unknown = JSON.parse(init.body);
  if (!body || Object.getPrototypeOf(body) !== Object.prototype) return false;
  const b = body as Record<string, unknown>;
  if (url.href === fsBase + ":beginTransaction") return JSON.stringify(body) === '{"options":{"readWrite":{}}}' ||
    (!!names && JSON.stringify(body) === '{"options":{"readOnly":{}}}');
  if (typeof b.transaction !== "string" || !transaction.test(b.transaction)) return false;
  if (url.href === fsBase + ":rollback") return Object.keys(b).length === 1;
  const docs = b.documents;
  if (names) return url.href === fsBase + ":batchGet" && Object.keys(b).length === 2 &&
    Array.isArray(docs) && docs.length === names.length && names.every((name,i) => docs[i] === name);
  if (url.href !== fsBase + ":batchGet" || Object.keys(b).length !== 2 || !Array.isArray(docs) ||
      docs.length !== siblings.length * (retry ? 2 : 1) || typeof docs[0] !== "string") return false;
  const matched = ownerDocument.exec(docs[0]);
  if (!matched || matched[2] !== (retry ? "oneTimeRetry" : "oneTime")) return false;
  const root = docs[0].slice(0, -"receipt".length);
  if (!siblings.every((name, i) => docs[i] === root + name)) return false;
  const priorRoot = root.slice(0, -"oneTimeRetry/".length) + "oneTime/";
  return !retry || siblings.every((name, i) => docs[i + siblings.length] === priorRoot + name);
}

function readOnlyGcs(url: URL, init: RequestInit) {
  if (url.origin !== gcsOrigin || !url.pathname.startsWith(gcsRead) ||
      !objectPath.test(url.pathname.slice(gcsRead.length)) || init.method !== "GET" || init.body != null) return false;
  const q = url.searchParams;
  const g = q.get("generation");
  return g !== null && generation.test(g) && q.get("ifGenerationMatch") === g &&
    (q.size === 2 || (q.size === 3 && q.get("alt") === "media"));
}

export function createProductionPersistence(config: Config) {
  const { store, gcs } = scopedPersistence(config);
  return Object.freeze({ store, gcs });
}

export type PilotRelease = PilotAuthority & Readonly<{ grant: PilotGrant; signature: Uint8Array }>;
type WriteFactory = typeof createSingleAttemptWrite;

export function composeRunsPilot(candidate: Omit<LocalOwnerWorkerCandidate, "store" | "gcs">,
  release: PilotRelease, config: Config, write: WriteFactory = createSingleAttemptWrite) {
  if (config.retry || candidate.retry || config.cutoff !== candidate.pin.cutoff) throw denied();
  const { firestore, gcs } = scopedPersistence(config, candidate.pin, write);
  const witness = createPrivateObjectWitness({ ...gcs, signal: config.shutdown,
    key: privateImportObjectKey(candidate.pin), cutoff: config.cutoff, reconcileUntil: candidate.observeUntil,
    maxNormalizedBytes: 512, now: config.now });
  const pilot = createRunsPilot(release.grant, release.signature, {
    anchor: candidate.importPublicKey, nativeAnchor: release.nativeAnchor, current: release.current,
    firestore, readExact: witness.readExact,
  });
  const worker = pilot.worker({ ...candidate,
    canReportCompletion: async signal => !!await pilot.read(candidate.pin.owner, signal),
    gcs: { ...gcs, signal: config.shutdown } });
  return Object.freeze({ worker, read: pilot.read, withdraw: pilot.withdraw });
}

function scopedPersistence(config: Config, pin?: ImportPin, write: WriteFactory = createSingleAttemptWrite) {
  const { cutoff, now = Date.now, shutdown, getFirestoreToken, getGcsCreateToken, getGcsReadToken,
    readRequest = fetch, retry } = config;
  if (Object.keys(config).some(k => !["cutoff", "now", "shutdown", "getFirestoreToken", "getGcsCreateToken",
    "getGcsReadToken", "readRequest", "retry"].includes(k)) || typeof now !== "function" ||
    typeof readRequest !== "function" || (shutdown !== undefined && !(shutdown instanceof AbortSignal)) ||
    typeof getFirestoreToken !== "function" ||
    typeof getGcsCreateToken !== "function" || typeof getGcsReadToken !== "function" ||
    getGcsCreateToken === getGcsReadToken) throw denied();
  const singleWrite = write(cutoff, now);
  const root = pin && fsBase.split("/v1/")[1] + "/garminPrivateImportOwners/" +
    createHash("sha256").update(pin.owner).digest("hex") + "/";
  const names = root ? [...["runsPilot", "oneTime", "oneTimeRetry"].flatMap(slot =>
    siblings.map(n => root + slot + "/" + n)), root + "runsPilot/visibility"] : undefined;
  const object = pin && privateImportObjectKey(pin);

  const sendRead = async ({ url, init, signal }: Valid) => {
    const headers = new Headers(init.headers);
    const authorization = headers.get("authorization");
    if (!authorization || !/^Bearer [A-Za-z0-9._~-]{1,8192}$/.test(authorization) ||
        (init.method === "POST" && headers.get("content-type") !== "application/json")) throw denied();
    signal.throwIfAborted();
    const response = await readRequest(url.href, {
      method: init.method, redirect: "error", cache: "no-store", credentials: "omit", signal,
      headers: { authorization, "accept-encoding": "identity", ...(init.method === "POST" ?
        { "content-type": "application/json" } : {}) },
      ...(init.method === "POST" ? { body: init.body } : {}),
    });
    if (signal.aborted || response.redirected || (response.url && response.url !== url.href)) {
      void response.body?.cancel().catch(() => undefined);
      throw denied();
    }
    return response;
  };
  const firestoreRequest = (withdrawUntil?: number): typeof fetch => async (input, args) => {
    try {
      const packet = pinRequest(input, args, shutdown);
      if (packet.url.href === fsBase + ":commit") {
        if (names) {
          const body = JSON.parse(String(packet.init.body));
          if (!transaction.test(body.transaction) || !Array.isArray(body.writes) || !body.writes.length) throw denied();
          if (withdrawUntil !== undefined) {
            const [w] = body.writes;
            const row = JSON.parse(w.update.fields.payload.stringValue);
            if (body.writes.length !== 1 || w.update.name !== names[12] || !w.currentDocument.updateTime ||
                row.visible !== false || row.revision !== 2) throw denied();
            return await write(withdrawUntil, now)(packet.url, packet.init);
          }
          for (const w of body.writes) {
            const index = names.indexOf(w.update.name);
            if (index === 12) {
              const head = JSON.parse(w.update.fields.payload.stringValue);
              if (head.revision !== 1 || head.visible !== true || w.currentDocument.exists !== false) throw denied();
            } else if (index < 0 || index > 3) throw denied();
          }
        }
        return await singleWrite(packet.url, packet.init);
      }
      if (!readOnlyFirestore(packet.url, packet.init, retry, names)) throw denied();
      return await sendRead(packet);
    } catch { throw denied(); }
  };
  const objectRequest: typeof fetch = async (input, args) => {
    try {
      const packet = pinRequest(input, args, shutdown);
      if (packet.url.origin === gcsOrigin && packet.url.pathname === gcsUpload) {
        if (object && (packet.url.searchParams.get("name") !== object ||
            packet.url.searchParams.get("ifGenerationMatch") !== "0")) throw denied();
        return await singleWrite(packet.url, packet.init);
      }
      if (object && packet.url.pathname !== gcsRead + encodeURIComponent(object)) throw denied();
      if (!readOnlyGcs(packet.url, packet.init)) throw denied();
      return await sendRead(packet);
    } catch (error) {
      if (error instanceof NativeStorageWriteError) throw error;
      throw denied();
    }
  };
  const firestore = { now, async token() {
    if (shutdown?.aborted) throw denied();
    const token = await getFirestoreToken();
    if (shutdown?.aborted) throw denied();
    return token;
  }, fetch: firestoreRequest(), withdrawal: firestoreRequest };
  const ordinaryStore = createPrivateImportFirestore({ now, retry, token: firestore.token, fetch: firestore.fetch });
  const store: PrivateImportStore = {
    run(owner, write, work, commitBefore, signal) {
      if (shutdown?.aborted || signal?.aborted) return Promise.reject(denied());
      const operationSignal = shutdown && signal ? AbortSignal.any([shutdown, signal]) : shutdown ?? signal;
      if (write) {
        const current = now();
        if (commitBefore !== cutoff || !Number.isSafeInteger(current) || current < 0 || current >= cutoff) {
          return Promise.reject(denied());
        }
      }
      return ordinaryStore.run(owner, write, work, commitBefore, operationSignal);
    },
  };
  const scopedToken = (issue: GcsToken): GcsToken => async signal => {
    if (shutdown?.aborted || signal.aborted) throw denied();
    const operationSignal = shutdown ? AbortSignal.any([shutdown, signal]) : signal;
    const token = await issue(operationSignal);
    if (operationSignal.aborted) throw denied();
    return token;
  };
  return Object.freeze({
    firestore, store: Object.freeze(store),
    gcs: Object.freeze({ issueCreateToken: scopedToken(getGcsCreateToken), issueReadToken: scopedToken(getGcsReadToken),
      request: objectRequest }),
  });
}
