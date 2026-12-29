import { vi } from "vitest";
import type { CollectionReference, DocumentReference, Firestore, Query } from "@google-cloud/firestore";
import { digest } from "@/lib/garmin/routineContracts.server";
import { standingOwnerInventory } from "../ownerWorkoutInventory.server";
import { historicalRow } from "../ownerWorkoutParent.server";

// Holds documents in memory, but validates and serializes every write with the
// deployed client's own WriteBatch, as its transactions do.
export function memoryStore(firestore: Pick<typeof import("@google-cloud/firestore"), "Firestore" | "Timestamp">,
  uid: string, parents: { id: string; data: Record<string, unknown> }[]) {
  const { Firestore: Client, Timestamp } = firestore;
  const user = "users/" + uid;
  const db = new Client({ projectId: "malignant-metro" }) as Firestore;
  const docs = new Map<string, Record<string, unknown>>();
  const snapshot = (path: string) => {
    const data = docs.get(path);
    return { id: path.split("/").at(-1)!, exists: !!data, data: () => data, get: (key: string) => data?.[key],
      updateTime: data && { seconds: 1798000000, nanoseconds: 123456789 } };
  };
  const query = (path: string) => {
    const found = [...docs.keys()].filter(k => k.startsWith(path + "/") && !k.slice(path.length + 1).includes("/"))
      .sort().map(snapshot);
    return { docs: found, size: found.length, empty: !found.length };
  };
  const paths = new WeakMap<object, string>();
  const collection = db.collection.bind(db);
  vi.spyOn(db, "collection").mockImplementation(path => track(collection(path), path));
  const doc = db.doc.bind(db);
  vi.spyOn(db, "doc").mockImplementation(path => {
    const ref = doc(path), inner = ref.collection.bind(ref);
    ref.listCollections = async () => {
      const names = new Set([...docs.keys()].filter(key => key.startsWith(path + "/"))
        .map(key => key.slice(path.length + 1).split("/")[0]));
      return [...names].map(name => {
        const nested = ref.collection(name);
        nested.listDocuments = async () => {
          const prefix = nested.path + "/";
          const ids = new Set([...docs.keys()].filter(key => key.startsWith(prefix))
            .map(key => key.slice(prefix.length).split("/")[0]));
          return [...ids].map(id => db.doc(prefix + id));
        };
        return nested;
      });
    };
    ref.collection = name => track(inner(name), path + "/" + name);
    return ref;
  });
  const filters = new WeakMap<object, { field: string; value: unknown }>();
  function track(source: CollectionReference, path: string) {
    source.doc = ((id: string) => db.doc(path + "/" + id)) as CollectionReference["doc"];
    const where = source.where.bind(source);
    source.where = ((field: string, op: "==", value: unknown) => {
      if (op !== "==") throw Error("Unsupported fixture query");
      const result = where(field, op, value);
      paths.set(result, path);
      filters.set(result, { field, value });
      return result;
    }) as CollectionReference["where"];
    paths.set(source, path);
    const limit = source.limit.bind(source);
    source.limit = n => { const q = limit(n); paths.set(q, path); return q; };
    return source;
  }
  vi.spyOn(db, "runTransaction").mockImplementation(async run => {
    const batch = db.batch();
    const apply: (() => void)[] = [];
    const write = (method: "set" | "update" | "create") => (ref: DocumentReference, ...args: unknown[]) => {
      (batch[method] as (...all: unknown[]) => unknown)(ref, ...args);
      apply.push(() => {
        const deleted = Object.entries(args[0] as object).filter(([, v]) => v?.constructor?.name === "DeleteTransform");
        const fields = Object.entries(args[0] as object).filter(([, v]) => !/Transform$/.test(v?.constructor?.name ?? ""))
          // Firestore returns every stored instant as a Timestamp.
          .map(([k, v]) => [k, v instanceof Date ? Timestamp.fromDate(v) : v]);
        docs.set(ref.path, { ...(method === "create" || !args[1] && method === "set" ? {} : docs.get(ref.path)),
          ...Object.fromEntries(fields) });
        for (const [key] of deleted) delete docs.get(ref.path)![key];
      });
    };
    const result = await run({
      get: async (target: DocumentReference | Query) => {
        if (!paths.has(target)) return snapshot((target as DocumentReference).path);
        const found = query(paths.get(target)!);
        const filter = filters.get(target);
        if (!filter) return found;
        const matches = found.docs.filter(d => filter.field.split(".").reduce<unknown>(
          (row, key) => (row as Record<string, unknown>)?.[key], d.data()) === filter.value);
        return { docs: matches, size: matches.length, empty: !matches.length };
      },
      getAll: async (...refs: DocumentReference[]) => refs.map(ref => ({ ...snapshot(ref.path), ref })),
      delete: (ref: DocumentReference) => {
        batch.delete(ref);
        apply.push(() => { docs.delete(ref.path); });
      },
      set: write("set"), update: write("update"), create: write("create"),
    } as never);
    apply.forEach(commit => commit());
    return result;
  });
  for (const { id, data } of parents) docs.set(user + "/healthWorkouts/" + id, data);
  const page = JSON.stringify(parents.map(({ id, data }) => historicalRow(uid, id, data, 1)));
  const body = JSON.stringify({ ownerID: uid, epoch: "garmin-d27", policyRevision: 3, version: 2, history: 1,
    lease: 0, draining: 0, decisions: [], count: parents.length, chunks: [digest(page)] });
  docs.set(user + "/ownerWorkoutInventoryD27/00", { body: page });
  docs.set(user + "/ownerWorkoutControl/d27", { body, checksum: digest(body) });
  return { db, docs, inventory: standingOwnerInventory(db, uid, () => true) };
}
