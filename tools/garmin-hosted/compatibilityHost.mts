import type { DocumentReference, Firestore, Query, Transaction } from "@google-cloud/firestore";
import { GARMIN_FIXTURE_LIMITS, GarminFailure, type GarminScope } from "../../src/lib/garmin/execution";
import { garminDigest } from "../../src/lib/garmin/firestoreState";
import { isGarminManualRequestId } from "../../src/lib/garmin/manualWorkoutStatus";
import { exactGeneration, GARMIN_STAGING_LIMITS, isDigest, scopeKey } from "../../src/lib/garmin/stagingCodec";
import { compatibilityNamespace, compatibilityShapes, type CompatibilityShape } from "./compatibility.mts";

const pilotProject = /^training-web-gar-pilot-[a-z0-9]{6}$/;
const namedDatabase = /^[a-z][a-z0-9-]{2,61}[a-z0-9]$/;
const httpsOrigin = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const bucketName = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

export type CompatibilityHost = Readonly<{
  projectId: string;
  databaseId: string;
  origin: string;
  service: string;
  revision: string;
  uid: string;
  bucket: string;
  readerPrincipal: string;
  writerPrincipal: string;
  shape: CompatibilityShape;
  excludedA1: Readonly<{ projectId: string; origin: string; bucket: string }>;
}>;

function fixturePrincipal(email: string, projectId: string) {
  const [account, domain, extra] = email.split("@");
  return /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(account) && !account.startsWith("gar-live-") &&
    domain === `${projectId}.iam.gserviceaccount.com` && extra === undefined;
}

export function authorizeCompatibilityHost(approved: CompatibilityHost | undefined, env: NodeJS.ProcessEnv,
  runtime: { platform: string; arch: string; versions: { node: string } } = process): CompatibilityHost {
  // The approved record is part of the reviewed image, never supplied by an HTTP caller or environment variable.
  if (!approved || runtime.platform !== "linux" || runtime.arch !== "x64" || runtime.versions.node !== "24.24.0" ||
      !/^[a-z][a-z0-9-]{1,48}$/.test(approved.service) || !approved.revision.startsWith(`${approved.service}-compat-`) ||
      !/^[a-z0-9-]{1,63}$/.test(approved.revision) || !/^[A-Za-z0-9_-]{1,128}$/.test(approved.uid) ||
      !compatibilityShapes.includes(approved.shape) || !pilotProject.test(approved.projectId) ||
      !namedDatabase.test(approved.databaseId) || !httpsOrigin.test(approved.origin) || !bucketName.test(approved.bucket) ||
      !pilotProject.test(approved.excludedA1.projectId) || !httpsOrigin.test(approved.excludedA1.origin) ||
      !bucketName.test(approved.excludedA1.bucket) || approved.projectId === approved.excludedA1.projectId ||
      approved.origin === approved.excludedA1.origin || approved.bucket === approved.excludedA1.bucket ||
      !fixturePrincipal(approved.readerPrincipal, approved.projectId) || !fixturePrincipal(approved.writerPrincipal, approved.projectId) ||
      approved.readerPrincipal === approved.writerPrincipal) {
    throw new GarminFailure("policy");
  }
  const expected = {
    K_SERVICE: approved.service, K_REVISION: approved.revision, NODE_ENV: "production",
    GARMIN_PILOT_ENABLED: "false", GARMIN_PILOT_FIXTURES_ENABLED: "1",
    GARMIN_PILOT_FIREBASE_PROJECT_ID: approved.projectId, GARMIN_PILOT_ORIGIN: approved.origin,
    GARMIN_PILOT_OWNER_UID: approved.uid, GARMIN_PILOT_BUCKET: approved.bucket,
  };
  const forbidden = /^(?:CI|VERCEL|GITHUB_ACTIONS|P08B_LOCAL_FIT_SDK|FIREBASE_CONFIG|CLOUDSDK_CONFIG|NODE_OPTIONS|GOOGLE_APPLICATION_CREDENTIALS|FIRESTORE_EMULATOR_HOST|FIREBASE_AUTH_EMULATOR_HOST|(?:HTTPS?|ALL)_PROXY|GCE_METADATA_.*)$/i;
  if (Object.entries(expected).some(([name, value]) => env[name] !== value) ||
      Object.keys(env).some(name => forbidden.test(name) || (name.startsWith("GARMIN_") && !Object.hasOwn(expected, name)))) {
    throw new GarminFailure("policy");
  }
  return Object.freeze({ ...approved, excludedA1: Object.freeze({ ...approved.excludedA1 }) });
}

function assertCompatibilityScope(scope: GarminScope) {
  if (scope.namespace !== compatibilityNamespace || scope.category !== "workouts" || !/^[A-Za-z0-9_-]{1,128}$/.test(scope.uid) ||
      !compatibilityShapes.some(shape => scope.accountKey === `synthetic-compat-${shape}`)) throw new GarminFailure("policy");
}

type FixtureFirestore = Pick<Firestore, "doc" | "collection" | "runTransaction">;

export function compatibilityFirestore(scope: GarminScope, firestore: FixtureFirestore): FixtureFirestore {
  assertCompatibilityScope(scope);
  const root = `garminPrivate/${scope.uid}/`;
  const scopeDigest = garminDigest([scope.accountKey, scope.namespace, scope.category]);
  const binding = `bindings/${scopeDigest}`;
  const scopedSingletons = new Set([binding, `retryState/${scopeDigest}`, "syncState/workouts", "manualStatus/workouts"]);
  const digestCollections = new Set(["manualCommands", "manualJobs", "jobs", "stagingReceipts", "stagedGenerations",
    "publicationJobs", "publicationJournal"]);
  const uuidCollections = new Set(["executionUsage", "workoutClaims", "workoutSuppressions", "workouts"]);
  const documents = new WeakMap<object, DocumentReference>();
  const queries = new WeakMap<object, Query>();

  function subpath(path: string) {
    if (!path.startsWith(root)) throw new GarminFailure("policy");
    return path.slice(root.length);
  }

  function docRef(handle: object) {
    const ref = documents.get(handle);
    if (!ref) throw new GarminFailure("policy");
    return ref;
  }

  return {
    doc(path) {
      const relative = subpath(path);
      const [collection, id, nested, child, extra] = relative.split("/");
      const allowed = scopedSingletons.has(relative) || (nested === undefined && (
        (digestCollections.has(collection) && isDigest(id)) || (uuidCollections.has(collection) && isGarminManualRequestId(id)) ||
        (collection === "activityMappings" && /^(?:alias-)?[0-9a-f]{64}$/.test(id)))) ||
        (collection === "jobs" && isDigest(id) && ["pages", "candidates", "stageRefs"].includes(nested) && isDigest(child) && extra === undefined);
      if (!allowed) throw new GarminFailure("policy");
      const ref = firestore.doc(path);
      const handle = Object.freeze({ path, get: () => ref.get() });
      documents.set(handle, ref);
      return handle as DocumentReference;
    },
    collection(path) {
      if (!/^jobs\/[0-9a-f]{64}\/candidates$/.test(subpath(path))) throw new GarminFailure("policy");
      const ref = firestore.collection(path);
      return Object.freeze({ where(field: string, operator: "==", state: string) {
        if (field !== "state" || operator !== "==" || !["queued", "held", "published"].includes(state)) throw new GarminFailure("policy");
        const query = ref.where(field, operator, state);
        return Object.freeze({ limit(count: number) {
          if (!Number.isSafeInteger(count) || count < 1 || count > GARMIN_FIXTURE_LIMITS.pageSize + 1) throw new GarminFailure("policy");
          const handle = Object.freeze({});
          queries.set(handle, query.limit(count));
          return handle;
        } });
      } }) as unknown as ReturnType<FixtureFirestore["collection"]>;
    },
    runTransaction(work, options) {
      return firestore.runTransaction(tx => {
        const write = (method: "create" | "set" | "update") => (handle: object, ...args: unknown[]) => {
          const ref = docRef(handle);
          if (ref.path === root + binding || ref.path.startsWith(root + "workoutSuppressions/")) throw new GarminFailure("policy");
          Reflect.apply(tx[method], tx, [ref, ...args]);
          return fixtureTx;
        };
        const fixtureTx = Object.freeze({
          get(handle: object) {
            const query = queries.get(handle);
            return query ? tx.get(query) : tx.get(docRef(handle));
          },
          getAll: (...handles: object[]) => tx.getAll(...handles.map(docRef)),
          create: write("create"), set: write("set"), update: write("update"),
          delete() { throw new GarminFailure("policy"); },
        }) as unknown as Transaction;
        return work(fixtureTx);
      }, options);
    },
  };
}

export function compatibilityStorageRequest(scope: GarminScope, bucket: string, request: typeof fetch): typeof fetch {
  assertCompatibilityScope(scope);
  const prefix = `p08c/${scopeKey(scope)}/`;
  const collection = `/storage/v1/b/${bucket}/o`;
  // Staging is serial within each execution. A 412 grants one metadata lookup for the same object and signal.
  const conflicts = new WeakMap<AbortSignal, string>();
  return async (url, init) => {
    if (!(url instanceof URL) || url.origin !== "https://storage.googleapis.com" || url.username || url.password ||
        url.hash || init?.redirect !== "error" || !init.signal || init.signal.aborted) throw new GarminFailure("policy");
    const { signal } = init;
    const upload = init.method === "POST" && url.pathname === `/upload${collection}`;
    const read = init.method === "GET" && url.pathname.startsWith(`${collection}/`);
    const objectKey = upload ? url.searchParams.get("name") : read ? decodeURIComponent(url.pathname.slice(collection.length + 1)) : null;
    const ordinal = objectKey?.startsWith(prefix) && /^[0-9a-f]{64}\/([0-9]{4})\.gz$/.exec(objectKey.slice(prefix.length));
    if (!objectKey || !ordinal || Number(ordinal[1]) >= GARMIN_STAGING_LIMITS.parts) {
      throw new GarminFailure("policy");
    }
    const conflict = conflicts.get(signal);
    conflicts.delete(signal);
    const keys = [...url.searchParams.keys()];
    if (upload) {
      if (keys.length !== 3 || url.searchParams.get("ifGenerationMatch") !== "0" || url.searchParams.get("uploadType") !== "media") {
        throw new GarminFailure("policy");
      }
      const reply = await request(url, init);
      if (reply.status === 412 && !signal.aborted) conflicts.set(signal, objectKey);
      return reply;
    }
    const generation = url.searchParams.get("generation");
    const pinned = exactGeneration(generation) && (keys.length === 1 || (keys.length === 2 && url.searchParams.get("alt") === "media"));
    if ((!pinned && !(keys.length === 0 && conflict === objectKey)) || new Set(keys).size !== keys.length) throw new GarminFailure("policy");
    return request(url, init);
  };
}
