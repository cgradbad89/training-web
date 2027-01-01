import { isDeepStrictEqual } from "node:util";
import { d27Prefix, encodeRunDetail, parseStoredDetail, workoutSummary,
  type detailObjects } from "@/lib/garmin/d27Detail.server";
import { deriveGarminZones } from "@/lib/garmin/d27HrZones.server";
import { normalizeRunKind } from "@/lib/garmin/fitNormalization";
import { digest as fingerprint } from "@/lib/garmin/routineContracts.server";
import type { Claim } from "@/lib/garmin/scheduledSyncStore.server";
import type { UserSettings } from "@/types/userSettings";
import { qualifyGarminWorkout } from "@/utils/garminWorkout";
import { account, digest, fixtureCount, owner, type Point } from "./synthetic.ts";

// Invented source attestations. Do not reconstruct the historical cohort from
// a date range, a gap count, a workout title or the current set of parents.
function makeRecording(index: number) {
  const startMs = Date.UTC(2026, 10, 9 + 2 * index, 15);
  const startTime = (startMs - Date.UTC(1989, 11, 31)) / 1000;
  const normalized = normalizeRunKind({
    manual: false, reportedSessions: 1,
    sessions: [{ sport: 1, startTime, timerSeconds: 300, elapsedSeconds: 300, distanceM: 800 }],
    laps: [], events: [],
    records: Array.from({ length: 31 }, (_, ordinal) => ({
      ordinal, timestamp: startTime + ordinal * 10,
      heartRate: index === 14 || (index === 15 && ordinal === 5) ? undefined : 125 + ordinal,
      positionLat: 1000 * ordinal, positionLong: 0,
    })),
  }, "outdoor_run");
  if (normalized.status !== "mapped") throw Error("Invalid synthetic recording");
  const detail = encodeRunDetail({
    kind: "outdoor_run", structured: false, route: "verified", distanceSource: "file",
    sourceDate: new Date(startMs).toISOString().slice(0, 10), sourceTime: "10:00:00",
  }, normalized.detail).toString();
  const id = String(700000 + index);
  const sourceRevision = "fixture-v1";
  const claim = fingerprint([owner, account, id, sourceRevision]);
  const workoutId = claim.slice(0, 8) + "-" + claim.slice(8, 12) + "-4" + claim.slice(13, 16) +
    "-8" + claim.slice(17, 20) + "-" + claim.slice(20, 32);
  const object = { key: d27Prefix + claim + ".json", generation: String(index + 101),
    bytes: Buffer.byteLength(detail), sha256: digest(detail) };
  const stored = parseStoredDetail(detail, { id, startMs });
  const summary = workoutSummary(stored, workoutId, object.sha256, index + 1, startMs + 600000, true);
  const w = qualifyGarminWorkout(summary);
  const settings: UserSettings = { uid: owner, maxHeartRate: 185, restingHeartRate: 60,
    weightThresholdGreen: 170, weightThresholdYellow: 185, defaultTargetPaceSecPerMile: 600,
    createdAt: "2026-01-01", updatedAt: "2026-01-02" };
  const imported: Claim = { id, startMs, state: "imported", type: "running" };
  // These facts are already held in the offline selection. They are not fields
  // added to live publications or evidence that current membership was read.
  const context = { owner, account, imported, sourceRevision, settings, settingsVersion: 1,
    overrideVersion: 1, edited: index === 16, withdrawn: false, membership: "unique",
    settlement: fingerprint(object), claim, workoutId, generation: object.sha256 };
  const receipt = { version: 200 + index, data: { id, startMs, claim, object, summary,
    outcome: "published", fingerprint: fingerprint([claim, id, startMs, object]) } };
  const parent = { version: 100 + index, data: {
    workoutId, source: "garmin", sourceName: w.sourceName, sourceProvider: "garmin",
    publicationStatus: "published", publicationRevision: summary.publicationRevision,
    activeGeneration: object.sha256, d27Summary: summary, startDate: +w.startDate, endDate: +w.endDate,
    isRunLike: w.isRunLike, activityType: w.activityType, displayType: w.displayType,
    durationSeconds: w.durationSeconds, distanceMeters: w.distanceMeters, distanceMiles: w.distanceMiles,
    ...(index >= 17 ? { d27HrZones: deriveGarminZones(w, stored.detail, settings) } : {}),
  } };
  const pin = {
    owner, account, provider: "garmin", workoutId, id, startMs, sourceRevision, claim, object,
    publicationRevision: summary.publicationRevision, parentVersion: parent.version, receiptVersion: receipt.version,
    receiptId: "d27-pub-" + workoutId, receiptFingerprint: receipt.data.fingerprint,
    receiptHash: fingerprint(receipt), parentHash: fingerprint(parent), contextHash: fingerprint(context),
  };
  return { parent, receipt, context, detail, pin };
}

export type Recording = ReturnType<typeof makeRecording>;
export type Pin = Recording["pin"];
type Selected = Pick<ReturnType<typeof detailObjects>, "read">;

/** The existing D27 read shape, with no Google client or object discovery.
 * Only this module creates the underlying dataset. Returned pins and offline
 * attestations are separate copies. No arbitrary paths or injected transport. */
export function pointFixtures() {
  const rows = Array.from({ length: fixtureCount }, (_, i) => makeRecording(i));
  const byId = new Map(rows.map(row => [row.pin.workoutId, row]));
  const byClaim = new Map(rows.map(row => [row.pin.claim, row]));
  const objects: Selected = {
    async read(claim, object, signal) {
      signal.throwIfAborted();
      const row = byClaim.get(claim);
      if (!row || !isDeepStrictEqual(row.pin.object, object)) throw Error("Unbound object");
      return row.detail;
    },
  };
  const reader = Object.freeze({
    async get(point: Point, pin: Pin, signal: AbortSignal): Promise<string> {
      signal.throwIfAborted();
      const row = byId.get(pin.workoutId);
      if (!row || !isDeepStrictEqual(pin, row.pin)) throw Error("Outside selection");
      if (point === "detail") return objects.read(pin.claim, pin.object, signal);
      if (point === "parent" || point === "receipt") return JSON.stringify(row[point]);
      throw Error("Point denied");
    },
  });
  return { reader, selected: rows.map(({ pin, context }) => structuredClone({ pin, context })) };
}

// Only a copy of a synthetic snapshot is ever eligible for this model.
export function forkTrial<T>(snapshot: T) {
  return { current: structuredClone(snapshot) };
}
