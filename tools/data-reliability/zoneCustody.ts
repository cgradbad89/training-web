import { isDeepStrictEqual } from "node:util";
import { FieldValue, Firestore, Timestamp, type DocumentSnapshot } from "@google-cloud/firestore";
import { digest, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { firestoreRevisionInstant } from "@/lib/garmin/routineFirestoreTime.server";
import { validGarminZones } from "@/utils/garminHrZones";
import { checkParent, checkReceipt, type Source } from "./pointAdapter";
import { canonicalParent, verifySettings, verifyHead, type Candidate } from "./zoneAssessment";
import { isolatedHost, type Ledger } from "./reviewTransport";

// The custodian is a separate principal. Retain full typed preimage plus
// proposed field outside the journal. Reject duplicate or uncertain deposits.
export function deposit(db: Ledger, candidate: Candidate) {
  const body = JSON.stringify(candidate);
  const seal = digest(candidate);
  check(!db.isTransaction && Buffer.byteLength(body) <= 256 * 1024);
  check(db.prepare("INSERT INTO vault(id,body) VALUES (?,?)").run(seal, body).changes === 1);
  check(recover(db, seal).parent === candidate.parent);
  return seal;
}

export function recover(db: Ledger, seal: string): Candidate {
  const body = db.prepare("SELECT body FROM vault WHERE id=?").get(seal)?.body;
  check(typeof body === "string" && Buffer.byteLength(body) <= 256 * 1024);
  const item = JSON.parse(body);
  check(digest(item) === seal && JSON.stringify(item) === body);
  return item;
}

type Action = "apply" | "reverse" | "verify";
export type Mandate = {
  mode: "isolated-emulator"; project: string; revision: string; source: Source; approval: string;
  seal: string; action: Action; issued: number; expires: number; fenceStamp: string; stop: AbortSignal;
};
const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
function pinned(row: DocumentSnapshot, stamp: string) {
  const t = row.updateTime;
  check(t && firestoreRevisionInstant(stamp) === BigInt(t.seconds) * BigInt(1000000000) + BigInt(t.nanoseconds));
}

function restoreDates(v: unknown): unknown {
  if (v instanceof Timestamp) {
    check(v.nanoseconds % 1000000 === 0);
    return v.toDate();
  }
  if (Array.isArray(v)) return v.map(restoreDates);
  if (v && typeof v === "object") {
    check(Object.getPrototypeOf(v) === Object.prototype);
    return Object.fromEntries(Object.entries(v).map(([k,x]) => [k, restoreDates(x)]));
  }
  return v;
}

// Independently supplied mandate and writer exclusion. The fence authority
// must also hold private-claim and immutable generation writers until verified.
// Never assume a Firestore transaction locks another database or store.
export async function custody(mandate: Mandate | undefined, vault: Ledger, guard?: () => void) {
  let db: Firestore | undefined;
  let dispatched = false;
  try {
    check(mandate?.mode === "isolated-emulator");
    const { stop } = mandate;
    const { project, revision, source, approval, seal, action, issued, expires, fenceStamp } =
      structuredClone({ ...mandate, stop: undefined });
    const host = isolatedHost(project);
    check(stop instanceof AbortSignal && hash(seal) && hash(approval) && /^[0-9a-f]{40}$/.test(revision) &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(source.owner) && source.provider === "garmin" &&
      ["verify","apply","reverse"].includes(action) && Number.isSafeInteger(issued) &&
      Number.isSafeInteger(expires) && expires > issued && expires - issued <= 60000);
    let last = issued;
    const current = () => {
      guard?.();
      const now = Date.now();
      check(now >= last && now < expires && !stop.aborted && host === isolatedHost(project));
      last = now;
    };
    current();
    const c = recover(vault, seal);
    const scope = digest([project, project + ".invalid", source, revision, approval]);
    const t = c.target;
    check(c.scope === scope && c.approval === approval && /^[0-9a-f-]{36}$/.test(t.workoutId));
    const key = digest(["zone-custody/v1", scope, t.workoutId]);
    const root = "users/" + source.owner + "/";
    const client = db = new Firestore({ projectId: project, databaseId: "(default)", host, ssl: false, preferRest: false });
    const refs = [root + "healthWorkouts/" + t.workoutId, root + "ownerWorkoutControl/d27-pub-" + t.workoutId,
      root + "workoutOverrides/" + t.workoutId, root + "settings/prefs", root + "ownerWorkoutControl/d27",
      "syntheticZoneFences/" + key, "syntheticZoneJournal/" + key].map(path => client.doc(path));
    const inspect = (docs: DocumentSnapshot[]) => {
      current();
      const [row, receipt, override, prefs, head, fence, journal] = docs;
      check(row.exists && !override.exists);
      pinned(receipt, t.receiptStamp);
      pinned(prefs, c.settingsStamp);
      pinned(head, t.membershipRevision);
      pinned(fence, fenceStamp);
      check(isDeepStrictEqual(fence.data(), { scope, seal, issued, expires, action,
        exclusive: true, withdrawn: false, claimCurrent: true, generationCurrent: true }));
      verifyHead(head.data()!, source.owner, c.headChecksum);
      verifySettings(prefs.data()!, source.owner, c.anchors);
      const parent = restoreDates(row.data()) as Record<string, unknown>;
      const w = checkParent(t, parent);
      checkReceipt(t, parent, receipt.data()!);
      check(validGarminZones(c.value, w) && !("reason" in c.value) &&
        c.value.coveredMs === w.durationSeconds * 1000 &&
        digest([source.owner, c.value.maxHr, c.value.restingHr]) === c.anchors);
      const phase = journal.exists ? journal.get("phase") : "original";
      if (!journal.exists) pinned(row, t.parentStamp);
      else {
        check((phase === "applied" || phase === "reversed") && journal.updateTime && row.updateTime?.isEqual(journal.updateTime) &&
          isDeepStrictEqual(journal.data(), { key, seal, phase, before: t.parentStamp }));
      }
      if (phase === "applied") {
        check(isDeepStrictEqual(parent.d27HrZones, c.value) && isDeepStrictEqual(w.garminHrZones, c.value));
        delete parent.d27HrZones;
      } else check(!Object.hasOwn(parent, "d27HrZones"));
      check(canonicalParent(parent) === c.parent);
      return phase as "original" | "applied" | "reversed";
    };

    current();
    if (action === "verify") {
      const phase = await client.runTransaction(async tx => inspect(await tx.getAll(...refs)), { readOnly: true });
      current();
      return phase;
    }
    await client.runTransaction(async tx => {
      const docs = await tx.getAll(...refs);
      const phase = inspect(docs);
      const apply = action === "apply";
      check(phase === (apply ? "original" : "applied"));
      const [parent,,,,,, journal] = refs;
      tx.update(parent, { d27HrZones: apply ? c.value : FieldValue.delete() }, { lastUpdateTime: docs[0].updateTime! });
      if (apply) tx.create(journal, { key, seal, phase: "applied", before: t.parentStamp });
      else tx.update(journal, { phase: "reversed" }, { lastUpdateTime: docs[6].updateTime! });
      current();
      dispatched = true;
    }, { maxAttempts: 1 });
    current();
    // A commit reply is not an independent verification. A fresh read-only
    // mandate is required after either an acknowledgement or a lost reply.
    return "verify-required" as const;
  } catch { return dispatched ? "unknown" as const : "held" as const; }
  finally { await db?.terminate().catch(() => {}); }
}
