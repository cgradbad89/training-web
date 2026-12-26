import { standingInventoryMatches, type OwnerInventory } from "./ownerWorkoutInventory.server";
import { isDeepStrictEqual } from "node:util";
import { workoutTarget } from "./workoutTarget.server";
import type { Context } from "@/lib/garmin/routineContracts.server";
import type { createRoutineRead } from "@/lib/garmin/routineRead.server";
import { workoutModelSummary } from "@/utils/workoutModelSummary";
import { garminParentWorkout } from "@/utils/garminWorkout";
import { joinRuns, qualifyRun, type QualifiedRun } from "@/utils/effectiveRunHistory";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import type { Firestore, Transaction, DocumentSnapshot } from "firebase-admin/firestore";
import type { Basis, DerivedStorage } from "./workoutDerived.server";
import { digest, requireR1, exact } from "@/lib/garmin/routineContracts.server";

function stamp(row: DocumentSnapshot) {
  return row.updateTime
    ? row.updateTime.seconds + "." + String(row.updateTime.nanoseconds).padStart(9, "0")
    : "absent";
}
function finite(n: unknown) {
  requireR1(typeof n === "number" && Number.isFinite(n));
  return n;
}
function timestamp(t: unknown) {
  requireR1(t && typeof t === "object" && "toDate" in t && typeof t.toDate === "function");
  const date = t.toDate();
  requireR1(date instanceof Date);
  return date.toISOString();
}

// Re-read every input in the same single-attempt transaction
// as the update. A removed parent can never be recreated by a cache write.
export function derivedStorage(
  db: Firestore,
  enabled: () => boolean,
  routine?: { membership?: import("@/lib/garmin/routineMembership.server").RoutineMembership; context: Context; read: ReturnType<typeof createRoutineRead> },
  standing?: OwnerInventory,
): DerivedStorage {
  function guard() {
    requireR1(
      enabled() &&
        workoutTarget(db, routine?.context, undefined, standing ?? routine?.membership?.inventory) &&
        ((standing && standingInventoryMatches(standing)) || routine?.membership || routine?.context.trust || process.env.FIRESTORE_EMULATOR_HOST === "127.0.0.1:18743"),
    );
  }
  guard();
  const parent = (uid: string, id: string) => db.doc("users/" + uid + "/healthWorkouts/" + id);
  const receipt = (uid: string, key: string) => db.doc("users/" + uid + "/workoutDerivedReceipts/" + key);
  async function direct(uid: string) {
    const rows: QualifiedRun[] = [];
    if (!routine) return { rows, version: 0 };
    requireR1(uid === routine.context.policy.ownerUid);
    const signal = AbortSignal.timeout(5000);
    let offset = 0,
      version: number | undefined;
    for (;;) {
      const page = await routine.read(signal, { from: 0, through: Number.MAX_SAFE_INTEGER, version, offset });
      version = page.version;
      rows.push(...page.rows.map(qualifyRun));
      if (page.next === null) return { rows, version };
      requireR1(page.next > offset && page.next <= 3200);
      offset = page.next;
    }
  }
  async function load(
    tx: Transaction,
    uid: string,
    id: string,
    extra?: Awaited<ReturnType<typeof direct>>,
  ): Promise<Basis | undefined> {
    guard();
    const ref = parent(uid, id);
    const user = db.doc("users/" + uid);
    const [workout, prefs, override] = await tx.getAll(
      ref,
      user.collection("settings").doc("prefs"),
      user.collection("workoutOverrides").doc(id),
    );
    const row = workout.data();
    if (!row || row.publicationStatus === "withdrawn") return;
    requireR1(!row.workoutId || row.workoutId === id);
    const points: Basis["points"] = [],
      samples: Basis["samples"] = [];
    const versions: string[][] = [["override", stamp(override)]];
    const inventory = standing ?? routine?.membership?.inventory;
    if (inventory) {
      const basis = await inventory.edit(tx, id, enabled);
      requireR1(uid === inventory.session.ownerID && basis.previous?.kind === "native" &&
        basis.previous.workoutID === id);
      versions.push(["owner", String(basis.revision), String(basis.previous.generation)]);
    }
    const splitDocs: NonNullable<Basis["splitDocs"]> = [];
    let history: Basis["history"];
    if (extra) {
      const rows: HealthWorkout[] = [],
        overrides: Record<string, WorkoutOverride> = Object.create(null);
      for (const name of ["healthWorkouts", "workoutOverrides"]) {
        let cursor: DocumentSnapshot | undefined;
        for (let page = 0; ; page++) {
          const collection = user.collection(name).limit(200);
          const data = await tx.get(cursor ? collection.startAfter(cursor) : collection);
          requireR1(page < 16 || data.empty);
          for (const doc of data.docs) {
            versions.push([name, doc.id, stamp(doc)]);
            if (name === "workoutOverrides") {
              if (doc.get("publicationStatus") !== "withdrawn") overrides[doc.id] = doc.data() as WorkoutOverride;
              continue;
            }
            const raw = doc.data();
            if (raw.publicationStatus === "withdrawn") continue;
            requireR1((!raw.sourceProvider || (standing && raw.sourceProvider === "garmin")) &&
              (!raw.workoutId || raw.workoutId === doc.id));
            if (raw.sourceProvider === "garmin") {
              rows.push(garminParentWorkout(doc.id, raw));
              continue;
            }
            rows.push({
              ...workoutModelSummary(doc.id, raw),
              avgSpeedMPS: null,
              hrDriftPct: null,
              cadenceSPM: null,
              calories: null,
              efficiencyRaw: null,
              efficiencyScore: null,
            });
          }
          if (data.size < 200) break;
          cursor = data.docs.at(-1);
        }
      }
      history = { rows: joinRuns(rows, extra.rows), overrides, version: extra.version };
    }
    for (const [name, maximum] of [
      ["route", 25000],
      ["hrStream", 500],
      ["mileSplits", 150],
    ] as const) {
      if ((name === "route" && !row.hasRoute) || (name === "hrStream" && (!row.hasHRStream || row.hasRoute)))
        continue;
      const snap = await tx.get(ref.collection(name).limit(maximum + 1));
      requireR1(snap.size <= maximum);
      for (const item of snap.docs) {
        versions.push([name, item.id, stamp(item)]);
        const d = item.data();
        if (name === "mileSplits" && Number.isFinite(d.mile)) splitDocs.push({ ...d, id: item.id });
        if (name === "route")
          points.push({
            index: finite(d.index),
            lat: finite(d.lat),
            lng: finite(d.lng),
            altitude: finite(d.altitude),
            timestamp: timestamp(d.timestamp),
            speed: d.speed == null ? null : finite(d.speed),
            hr: d.hr == null ? null : finite(d.hr),
          });
        if (name === "hrStream") {
          requireR1(Array.isArray(d.samples) && item.id === String(finite(d.chunkIndex)).padStart(4, "0"));
          for (const sample of d.samples) {
            requireR1(samples.length < 25000);
            samples.push({ timestamp: timestamp(sample.t), hr: finite(sample.hr) });
          }
        }
      }
    }
    points.sort((a, b) => a.index - b.index);
    requireR1(points.every((p, i) => !i || p.index > points[i - 1].index) && (!row.hasRoute || points.length > 0));
    const settings = prefs.exists
      ? {
          uid,
          createdAt: "",
          updatedAt: "",
          weightThresholdGreen: 173,
          weightThresholdYellow: 180,
          defaultTargetPaceSecPerMile: 600,
          thresholdPaceSecPerMile:
            prefs.get("thresholdPaceSecPerMile") == null
              ? undefined
              : finite(prefs.get("thresholdPaceSecPerMile")),
          maxHeartRate: prefs.get("maxHeartRate") == null ? undefined : finite(prefs.get("maxHeartRate")),
          restingHeartRate:
            prefs.get("restingHeartRate") == null ? undefined : finite(prefs.get("restingHeartRate")),
        }
      : null;
    return {
      row,
      history,
      splitDocs,
      overrideRevision: stamp(override),
      basisOverride:
        override.exists &&
        (override.get("distanceMilesOverride") != null || override.get("durationSecondsOverride") != null),
      revision: stamp(workout),
      settingsRevision: stamp(prefs),
      routeRevision: digest(versions),
      sources: versions,
      points,
      samples,
      settings,
    };
  }
  function witness(b: Basis, id: string, patch: Record<string, unknown>) {
    const written = new Set(Array.isArray(patch.splits) ? patch.splits.map((item) => item.docId) : []);
    requireR1(b.sources);
    return digest(
      b.sources.filter(
        ([collection, key]) =>
          !(collection === "mileSplits" && written.has(key)) && !(collection === "healthWorkouts" && key === id),
      ),
    );
  }
  return {
    async read(uid, id, action) {
      if (routine?.membership) await routine.membership.verify(await routine.context.store.read(),AbortSignal.timeout(5000));
      const extra = action === "badges" ? await direct(uid) : undefined;
      return db.runTransaction((tx) => load(tx, uid, id, extra), { readOnly: true });
    },
    async receipt(uid, key) {
      guard();
      const row = await receipt(uid, key).get();
      if (!row.exists) return;
      const hash: unknown = row.get("hash"),
        payload: unknown = row.get("payload");
      requireR1(typeof hash === "string" && typeof payload === "string" && payload.length <= 524288);
      const patch = JSON.parse(payload);
      const id = row.get("workoutId");
      requireR1(typeof id === "string" && /^[\w-]{1,128}$/.test(id));
      const ref = parent(uid, id);
      const [workout, prefs, override] = await db.getAll(
        ref,
        db.doc("users/" + uid + "/settings/prefs"),
        db.doc("users/" + uid + "/workoutOverrides/" + id),
      );
      requireR1(
        workout.exists &&
          stamp(prefs) === row.get("settingsRevision") &&
          stamp(override) === row.get("overrideRevision"),
      );
      if (patch.splits) {
        const splits = await db.getAll(
          ...patch.splits.map((s: { docId: string }) => {
            requireR1(/^[\w-]{1,128}$/.test(s.docId));
            return ref.collection("mileSplits").doc(s.docId);
          }),
        );
        requireR1(
          stamp(workout) === row.get("parentRevision") &&
            splits.every(
              (s, i) =>
                stamp(s) === stamp(row) &&
                Object.entries(patch.splits[i].data).every(([k, v]) => isDeepStrictEqual(s.get(k), v)),
            ),
        );
      } else {
        requireR1(
          stamp(workout) === (Object.keys(patch).length ? stamp(row) : row.get("parentRevision")) &&
            Object.entries(patch).every(([k, v]) => isDeepStrictEqual(workout.get(k), v)),
        );
      }
      const extra = row.get("version") !== null ? await direct(uid) : undefined;
      const b = await db.runTransaction((tx) => load(tx, uid, id, extra), { readOnly: true });
      requireR1(
        b &&
          stamp(workout) === b.revision &&
          b.settingsRevision === row.get("settingsRevision") &&
          witness(b, id, patch) === row.get("inputHash"),
      );
      if (routine && row.get("version") !== null) {
        const fresh = await routine.context.store.read({ controlOnly: true });
        requireR1(!fresh.barrier && fresh.version === row.get("version"));
      }
      guard();
      return { hash, patch };
    },
    async updateOnce(uid, id, b, key, hash, patch, signal) {
      const payload = JSON.stringify(patch);
      requireR1(Buffer.byteLength(payload) <= 524288);
      const extra = b.history ? await direct(uid) : undefined;
      requireR1(extra?.version === b.history?.version);
      await db.runTransaction(
        async (tx) => {
          const current = await load(tx, uid, id, extra);
          requireR1(
            current &&
              current.revision === b.revision &&
              current.settingsRevision === b.settingsRevision &&
              current.routeRevision === b.routeRevision,
          );
          const ref = parent(uid, id);
          if (patch.splits) {
            requireR1(Array.isArray(patch.splits) && patch.splits.length > 0 && patch.splits.length <= 150);
            const ids = new Set<string>();
            for (const split of patch.splits) {
              exact(split, "docId data");
              requireR1(
                typeof split.docId === "string" && /^[\w-]{1,128}$/.test(split.docId) && !ids.has(split.docId),
              );
              ids.add(split.docId);
              const data = split.data;
              exact(
                data,
                "mile distanceMiles paceSecPerMile gapSecPerMile isPartial basisTotalMiles" +
                  ("basisRoutePointCount" in data ? " basisRoutePointCount" : ""),
              );
              requireR1(
                typeof data.isPartial === "boolean" &&
                  Object.keys(data).every((k) => k === "isPartial" || Number.isFinite(data[k])),
              );
              tx.set(ref.collection("mileSplits").doc(split.docId), data, { merge: true });
            }
          } else if (Object.keys(patch).length)
            tx.update(ref, {
              ...JSON.parse(payload),
              ...(extra ? { prBadgesVisibilityVersion: extra.version } : {}),
            });
          tx.create(receipt(uid, key), {
            hash,
            payload,
            workoutId: id,
            parentRevision: b.revision,
            settingsRevision: b.settingsRevision,
            overrideRevision: b.overrideRevision,
            inputHash: witness(b, id, patch),
            version: extra?.version ?? null,
          });
          if (routine?.membership) {
            const state = await routine.context.store.read();
            requireR1(!state.active && !state.barrier && !state.held);
            routine.membership.inventory.guard();
          }
          if (extra && routine) {
            const control = await routine.context.store.read({ controlOnly: true });
            requireR1(!control.barrier && control.version === extra.version);
          }
          guard();
          signal.throwIfAborted();
        },
        { maxAttempts: 1 },
      );
    },
  };
}
