import { createHash } from "node:crypto";
import type { Firestore } from "@google-cloud/firestore";
import { rateLimits, type RateBucket, type RateLimiter } from "./http";
import { changePairingState, type PairingState, type PairingStore, type PairingTransaction } from "./pairing";
import { PRIVATE_COLLECTION, UTC_DAY_MS } from "./privateSchema";
const maxTransactionAttempts = 3;

export class FirestoreTraining265Store implements PairingStore {
  constructor(private readonly db: Firestore, private readonly requireEnabled = false) {}

  async isAvailable() {
    const state = await this.db.collection(PRIVATE_COLLECTION).doc("control").get();
    return state.get("enabled") === true;
  }

  async readInstallation(id: string) {
    const collection = this.db.collection(PRIVATE_COLLECTION);
    const ref = collection.doc("installations");
    const row = this.requireEnabled
      ? await this.db.runTransaction(async (tx) => {
        const [enabled, devices] = await tx.getAll(collection.doc("control"), ref);
        if (enabled.get("enabled") !== true) throw new Error("Training 265 disabled");
        return devices;
      }, { readOnly: true })
      : await ref.get();
    const devices: PairingState["devices"] = row.get("devices") ?? {};
    return Object.hasOwn(devices, id) ? devices[id] : undefined;
  }

  transact<T>(work: (transaction: PairingTransaction) => T): Promise<T> {
    const collection = this.db.collection(PRIVATE_COLLECTION);
    const attemptsRef = collection.doc("pairings");
    const devicesRef = collection.doc("installations");
    return this.db.runTransaction(async (tx) => {
      const controlRef = collection.doc("control");
      const [attempts, devices, control] = await tx.getAll(
        attemptsRef, devicesRef, ...(this.requireEnabled ? [controlRef] : []),
      );
      if (this.requireEnabled && control?.get("enabled") !== true) {
        throw new Error("Training 265 disabled");
      }
      const changed = changePairingState({
        attempts: attempts.get("attempts") ?? {},
        codes: attempts.get("codes") ?? {},
        devices: devices.get("devices") ?? {},
      }, work);
      if (changed.attempts) tx.set(attemptsRef, changed.attempts);
      if (changed.devices) tx.set(devicesRef, changed.devices);
      return changed.result;
    }, { maxAttempts: maxTransactionAttempts });
  }
}

export const hostedDailyLimits: Partial<Record<RateBucket, number>> = {
  "pairing-work": 48, "claim-work": 120, "summary-work": 96, "owner-work": 120,
};
const sourceLimits = { summary: 12, pairing: 4, claim: 12, installations: 15 };
const maxWindows = 128;

interface Window { count: number; until: number }

export function firestoreRateLimiter(db: Firestore, clock = Date.now): RateLimiter {
  return async (bucket, key = "") => {
    const ref = db.collection(PRIVATE_COLLECTION).doc(`rate-${bucket}`);
    const [routeLimit, duration] = rateLimits[bucket];
    const sourceLimit = sourceLimits[bucket as keyof typeof sourceLimits];
    const keyed = bucket === "approval" || bucket === "device";
    // Source keys arrive HMACed by the hosted boundary. Other keys are verified
    // owner and installation IDs. Persist no raw IP, UID or installation ID.
    const name = key ? createHash("sha256").update(key).digest("hex") : "global";
    return db.runTransaction(async (tx) => {
      const row = await tx.get(ref);
      const now = clock();
      const windows = new Map<string, Window>(
        Object.entries<Window>(row.get("windows") ?? {}).filter(([, window]) => window.until > now),
      );
      const counters: [name: string, limit: number][] = [
        [keyed ? name : "global", bucket === "device" ? 1 : routeLimit],
      ];
      if (!keyed && key && sourceLimit) counters.push([name, sourceLimit]);
      for (const [id, limit] of counters) {
        const current = windows.get(id) ?? { count: 0, until: now + duration };
        if (current.count >= limit) return Math.ceil((current.until - now) / 1000);
        if (!windows.has(id) && windows.size >= maxWindows) return 60;
        windows.set(id, { count: current.count + 1, until: current.until });
      }

      const dailyLimit = hostedDailyLimits[bucket];
      const day = Math.floor(now / UTC_DAY_MS);
      const dailyCount = row.get("day") === day ? Number(row.get("dailyCount")) : 0;
      if (dailyLimit !== undefined && dailyCount >= dailyLimit) return Math.ceil(((day + 1) * UTC_DAY_MS - now) / 1000);
      tx.set(ref, {
        windows: Object.fromEntries(windows),
        ...(dailyLimit !== undefined && { day, dailyCount: dailyCount + 1 }),
      });
      return undefined;
    }, { maxAttempts: maxTransactionAttempts });
  };
}
