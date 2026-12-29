import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isAuthorizedTrainingUser } from "../../src/lib/trainingAuthorization";
import { ownerRoot } from "../../src/lib/garmin/routineStore.server";
import { routineRelease } from "../../src/lib/garmin/routineOperationalHold.server";
import { runImportPolicy } from "../../src/lib/garmin/scheduledSync.server";
import { database } from "../../src/lib/garmin/ownerDatabase.server";
import { parseProviderJson } from "../../src/lib/garmin/providerResponses";
import { exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { ownerDatabase } from "../../src/lib/garmin/routineOwnerAuthority.server";
import { scheduledSyncStore } from "../../src/lib/garmin/scheduledSyncStore.server";
import { standingOwnerInventory } from "../../src/services/ownerWorkoutInventory.server";
import type { ReplaceEvidence } from "../../src/utils/appleRunReplacement";
import { validateEvidence } from "./d29Backup.mts";
import { replaceAppleRuns, type Mode } from "./d29ReplaceWorkflow.mts";

async function main() {
  const [action, path, backup, confirmation] = process.argv.slice(2);
  const mode = action as Mode;
  requireR1(!process.env.FIRESTORE_EMULATOR_HOST && (mode === "dry" || mode === "prepare"
    ? process.argv.length === 4 : mode === "remove" ? process.argv.length === 6 && backup && confirmation
    : (mode === "verify" || mode === "link" || mode === "undo") && process.argv.length === 5 && backup));
  const input = readFileSync(path, "utf8");
  parseProviderJson(input); // Reject duplicate keys, especially a second onlyDate.
  const evidence: ReplaceEvidence = JSON.parse(input);
  validateEvidence(evidence);
  // Identical login to d27Backfill. Keep subprocess output and SDK errors private.
  const account = execFileSync("gcloud", ["config", "get-value", "account", "--quiet"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  requireR1(account === evidence.ownerAccount && !account.endsWith(".gserviceaccount.com") && account.includes("@"));
  if (mode !== "dry") requireR1(isAuthorizedTrainingUser(account, true) &&
    (!process.env.GARMIN_D27_OWNER_UID || process.env.GARMIN_D27_OWNER_UID === evidence.ownerUid));
  const token = execFileSync("gcloud", ["auth", "print-access-token", "--account", account, "--quiet"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const google = {
    access: async () => token,
    id: async () => { throw Error("Owner access token only"); },
  };
  const db = database("(default)", "d27-owner", () => google);
  const privateDb = database(ownerDatabase, "d27-owner", () => google);
  try {
    const store = scheduledSyncStore(privateDb, evidence.ownerUid);
    const inventory = standingOwnerInventory(db, evidence.ownerUid, () => true);
    async function control() {
      if (mode === "dry") return store.read();
      const base = ownerRoot(evidence.ownerUid) + "/authority/";
      const snapshots = await privateDb.getAll(...["control", "active", "operationalGuard"].map(k => privateDb.doc(base + k)));
      const [legacy, slot, guard] = snapshots.map(doc => {
        const record = JSON.parse(doc.get("payload"));
        exact(record, "v data");
        requireR1(record.v === 1);
        return record.data;
      });
      if (guard.state === "ready") exact(guard, "state ownerUid sequence");
      requireR1(legacy.paused === true && legacy.count === 0 && legacy.held === false && legacy.barrier === null &&
        slot.active === null && guard.ownerUid === evidence.ownerUid &&
        ((guard.state === "ready" && guard.sequence === 0) || routineRelease(guard, evidence.ownerUid)));
      const [backfill, waiting, retry] = await Promise.all([
        store.readBackfill(), store.waitingCount(), store.retryableSkips(runImportPolicy, 1),
      ]);
      return { ...await store.read(), waiting, retryable: retry.length, nextDate: backfill ? backfill.nextDate : null };
    }
    await replaceAppleRuns({ inventory, evidence, control,
      directory: join(homedir(), "training-web-backups", "apple-runs"), log: message => console.log(message) },
      mode, backup, confirmation);
  } finally {
    await Promise.all([db.terminate(), privateDb.terminate()]);
  }
}

main().catch(() => {
  console.error("Replacement stopped. Check arguments, owner login, idle sync, backup and inventory. Keep the backup.");
  process.exitCode = 1;
});
