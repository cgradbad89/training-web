import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { database } from "../../src/lib/garmin/ownerDatabase.server";
import { parseProviderJson } from "../../src/lib/garmin/providerResponses";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { ownerDatabase } from "../../src/lib/garmin/routineOwnerAuthority.server";
import { scheduledSyncStore } from "../../src/lib/garmin/scheduledSyncStore.server";
import { standingOwnerInventory } from "../../src/services/ownerWorkoutInventory.server";
import type { ReplaceEvidence } from "../../src/utils/appleRunReplacement";
import { validateEvidence } from "./d29Backup.mts";
import { replaceAppleRuns, type Mode } from "./d29ReplaceWorkflow.mts";

async function main() {
  const [action, path, backup] = process.argv.slice(2);
  const mode = action as Mode;
  requireR1(!process.env.FIRESTORE_EMULATOR_HOST && (mode === "dry" || mode === "remove"
    ? process.argv.length === 4 : (mode === "link" || mode === "undo") && process.argv.length === 5 && backup));
  const input = readFileSync(path, "utf8");
  parseProviderJson(input); // Reject duplicate keys, especially a second onlyDate.
  const evidence: ReplaceEvidence = JSON.parse(input);
  validateEvidence(evidence);
  // Identical login to d27Backfill. Keep subprocess output and SDK errors private.
  const account = execFileSync("gcloud", ["config", "get-value", "account", "--quiet"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  requireR1(account === evidence.ownerAccount && !account.endsWith(".gserviceaccount.com") && account.includes("@"));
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
    await replaceAppleRuns({ inventory, evidence, control: () => store.read(),
      directory: join(homedir(), "training-web-backups"), log: message => console.log(message) }, mode, backup);
  } finally {
    await Promise.all([db.terminate(), privateDb.terminate()]);
  }
}

main().catch(() => {
  console.error("Replacement stopped. Check arguments, owner login, idle sync, backup and inventory. Keep the backup.");
  process.exitCode = 1;
});
