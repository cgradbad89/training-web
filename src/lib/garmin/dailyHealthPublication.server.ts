import type { Firestore } from "@google-cloud/firestore";
import { stripUndefined } from "@/utils/stripUndefined";
import { readDailyHealthBatch } from "./dailyHealthSync";
import { requireR1 } from "./routineContracts.server";

/**
 * Replaces each reported day with Garmin's current answer in one atomic batch.
 * Days Garmin did not report are not touched. healthMetrics is never written.
 */
export async function storeDailyHealth(db: Firestore, uid: string, raw: unknown, current: () => boolean) {
  requireR1(/^[A-Za-z0-9_-]{1,128}$/.test(uid));
  const days = readDailyHealthBatch(raw);
  const batch = db.batch();
  for (const day of days) batch.set(db.doc("users/" + uid + "/garminDailyHealth/" + day.date), stripUndefined(day));
  requireR1(current());
  await batch.commit();
  return days.length;
}
