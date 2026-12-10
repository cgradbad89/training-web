import type { Firestore, Transaction } from "@google-cloud/firestore";
import type { GarminFirestoreConfig } from "../firestoreState";

type Ref = { path: string; get(): Promise<ReturnType<typeof snapshot>> };
function snapshot(value: unknown) {
  return { exists: value !== undefined, data: () => structuredClone(value) };
}

export function mockFirestore() {
  const rows = new Map<string, unknown>();
  let tail: Promise<unknown> = Promise.resolve();
  let loseNextCommit: string | undefined;
  const db = {
    doc: (path: string): Ref => ({ path, get: async () => snapshot(rows.get(path)) }),
    collection: (path: string) => ({
      where: (field: string, _op: "==", value: unknown) => ({
        limit: (limit: number) => ({ get: async () => {
          const docs = [...rows.entries()].filter(([key, row]) => key.startsWith(`${path}/`) &&
            !key.slice(path.length + 1).includes("/") && (row as Record<string, unknown>)[field] === value)
            .sort(([left], [right]) => left.localeCompare(right)).slice(0, limit).map(([, row]) => snapshot(row));
          return { docs, size: docs.length };
        } }),
      }),
    }),
    runTransaction<T>(work: (transaction: Transaction) => Promise<T>) {
      const next = tail.then(async () => {
        const writes: ((draft: Map<string, unknown>) => void)[] = [];
        const read = (ref: Ref) => {
          if (writes.length) throw new Error("Firestore reads precede writes");
          return ref.get();
        };
        const transaction = {
          get: read,
          getAll: (...refs: Ref[]) => Promise.all(refs.map(read)),
          set: (ref: Ref, value: unknown) => { writes.push(draft => draft.set(ref.path, structuredClone(value))); },
          create: (ref: Ref, value: unknown) => {
            writes.push(draft => {
              if (draft.has(ref.path)) throw new Error("Already exists");
              draft.set(ref.path, structuredClone(value));
            });
          },
          delete: (ref: Ref) => { writes.push(draft => { draft.delete(ref.path); }); },
          update: (ref: Ref, value: object) => {
            writes.push(draft => draft.set(ref.path, { ...draft.get(ref.path) as object, ...structuredClone(value) }));
          },
        };
        const result = await work(transaction as unknown as Transaction);
        const draft = new Map(rows);
        writes.forEach(commit => commit(draft));
        const lostPrefix = loseNextCommit;
        const losesAcknowledgement = writes.length && lostPrefix !== undefined &&
          [...draft].some(([key, value]) => key.startsWith(lostPrefix) && rows.get(key) !== value);
        rows.clear();
        for (const [key, value] of draft) rows.set(key, value);
        if (losesAcknowledgement) {
          loseNextCommit = undefined;
          throw new Error("Lost acknowledgement");
        }
        return result;
      });
      tail = next.catch(() => undefined);
      return next;
    },
  };
  return { firestore: db as unknown as (GarminFirestoreConfig["firestore"] & Pick<Firestore, "collection">), rows, loseAck: (pathPrefix = "") => { loseNextCommit = pathPrefix; } };
}
