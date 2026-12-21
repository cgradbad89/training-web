import { requireR1, supervisedTarget } from "../../src/lib/garmin/routineContracts.server";
import { ownerRoot, type Broker, type Row } from "../../src/lib/garmin/routineStore.server";
import { firestoreRevisionInstant } from "../../src/lib/garmin/routineFirestoreTime.server";
import type { Transport } from "./routineTransport.mts";

// Every batch (including missing and unchanged documents) participates in the
// same Firestore transaction. Never replay a transaction on conflict or timeout.
export function routineFirestore(uid: string, project: string, database: string, send: Transport): Broker {
  requireR1(
    /^[\w-]{1,128}$/.test(uid) &&
      ((project === "demo-training" && database === "r1-fixture") ||
        (project === "malignant-metro" && database === "training-garmin-private") ||
        (project === supervisedTarget.project && database === supervisedTarget.database)),
  );
  const base = "projects/" + project + "/databases/" + database + "/documents";
  function name(path: string) {
    const parts = path.split("/");
    const [root, owner, collection, id] = parts;
    requireR1(
      parts.every((x) => /^[\w-]{1,128}$/.test(x)) &&
        ((parts.length === 2 && root === "garminDirectClaims" && /^[a-f0-9]{64}$/.test(owner)) ||
          (parts.length === 4 &&
            ((root === "garminPrivate" &&
              owner === uid &&
              [
                "intervalPages",
                "publicationJournal",
                "activityMappings",
                "activityAliases",
                "workoutClaims",
                "workouts",
                "publicationJobs",
                "visibility",
                "withdrawals",
              ].includes(collection)) ||
              (root + "/" + owner === ownerRoot(uid) &&
                ((collection === "authority" && ["control", "active", "operationalGuard"].includes(id)) ||
                  [
                    "epochs",
                    "days",
                    "intents",
                    "discoveryDays",
                    "discoveryUsage",
                    "discoveryReceipts",
                    "commands",
                    "claims",
                    "searchEpochs",
                    "selections",
                    "completions",
                    ...(database==="training-garmin-private" ? ["eligibility","rejections"] : []),
                    "recoveryJournal",
                    "recoveryReceipts",
                    "publications",
                    "tombstones",
                    "transitions",
                  ].includes(collection)))))),
    );
    return base + "/" + path;
  }
  return {
    database,
    async transact(write, run) {
      const signal = AbortSignal.timeout(15000);
      async function call(method: string, body: unknown, guard?: () => void) {
        const bytes = Buffer.from(JSON.stringify(body));
        requireR1(bytes.length <= 8 * 1024 * 1024);
        const response = await send({
          url: "https://firestore.googleapis.com/v1/" + base + ":" + method,
          method: "POST",
          contentType: "application/json",
          bytes,
          cap: 16 * 1024 * 1024,
          signal,
          guard,
        });
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response));
      }
      const { transaction } = await call("beginTransaction", { options: { readWrite: {} } });
      requireR1(typeof transaction === "string" && transaction.length > 0 && transaction.length <= 2048);
      let closed = false;
      const read = new Map<string, string | undefined>();
      try {
        return await run({
          async get(paths) {
            requireR1(!closed && paths.length <= 64 && paths.length > 0 && read.size + paths.length <= 640);
            const documents = paths.map(name);
            const pending = new Set(documents);
            const rows = await call("batchGet", { documents, transaction });
            const result = new Map<string, Row>();
            requireR1(Array.isArray(rows) && rows.length === pending.size);
            for (const item of rows) {
              const found = item.found,
                full = found?.name ?? item.missing;
              requireR1(pending.delete(full) && !!found !== !!item.missing);
              const path = full.slice(base.length + 1);
              requireR1(!read.has(path));
              if (found) {
                const value = found.fields?.payload?.stringValue,
                  revision = found.updateTime;
                requireR1(
                  Object.keys(found.fields).length === 1 &&
                    typeof value === "string" &&
                    firestoreRevisionInstant(revision) !== undefined,
                );
                result.set(path, { value, revision });
              }
              read.set(path, found?.updateTime);
            }
            return result;
          },
          async commitOnce(changes, before) {
            requireR1(
              write &&
                !closed &&
                changes.length <= 48 &&
                new Set(changes.map((w) => w.path)).size === changes.length,
            );
            const writes = changes.map(({ path, value, expected }) => {
              requireR1(read.has(path) && read.get(path) === expected && Buffer.byteLength(value) <= 196608);
              return {
                update: { name: name(path), fields: { payload: { stringValue: value } } },
                currentDocument: expected ? { updateTime: expected } : { exists: false },
              };
            });
            if (!writes.length) {
              before();
              return;
            }
            const result = await call("commit", { transaction, writes }, () => {
              before();
              closed = true;
            });
            requireR1(
              closed &&
                result.writeResults?.length === writes.length &&
                firestoreRevisionInstant(result.commitTime) !== undefined,
            );
          },
        });
      } finally {
        if (!closed) {
          closed = true;
          await call("rollback", { transaction });
        }
      }
    },
  };
}
