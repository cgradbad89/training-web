import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { database } from "../../src/lib/garmin/ownerDatabase.server";
import { exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { ownerDatabase } from "../../src/lib/garmin/routineOwnerAuthority.server";
import { scheduledSyncStore } from "../../src/lib/garmin/scheduledSyncStore.server";
import { activityId } from "../../src/lib/garmin/providerResponses";

type Mode = "status" | "arm" | "retry";
interface BackfillEvidence { ownerUid: string; ownerAccount: string; fromDate: string; throughDate: string }
interface RetryEvidence { ownerUid: string; ownerAccount: string; activityId: string }

if (process.argv.length !== 4 || process.env.FIRESTORE_EMULATOR_HOST) throw Error("Expected mode and reviewed evidence file");
const mode = process.argv[2] as Mode;
requireR1(mode === "status" || mode === "arm" || mode === "retry");
const evidence: BackfillEvidence | RetryEvidence = JSON.parse(readFileSync(process.argv[3], "utf8"));
exact(evidence, mode === "retry" ? "ownerUid ownerAccount activityId" : "ownerUid ownerAccount fromDate throughDate");
const { ownerUid: uid } = evidence;
requireR1(typeof uid === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(uid));
// Use the owner's active login, exactly as in the D27 migration.
const account = execFileSync("gcloud", ["config", "get-value", "account", "--quiet"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
requireR1(account === evidence.ownerAccount && !account.endsWith(".gserviceaccount.com") && account.includes("@"));
const token = execFileSync("gcloud", ["auth", "print-access-token", "--account", account, "--quiet"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const google = {
  access: async () => token,
  id: async () => { throw Error("Owner access token only"); },
};

const db = database(ownerDatabase, "d27-owner", () => google);
const store = scheduledSyncStore(db, uid);
try {
  // Require an existing owner with initialized D27 control. Never create it.
  const control = await store.read();
  if (mode !== "status") requireR1(control.firstSettled && (!control.active || control.active.until <= Date.now()));
  if (mode === "arm" && "fromDate" in evidence) {
    const { fromDate, throughDate } = evidence;
    await store.armBackfill({ schema: "garmin-d27-backfill/v1", fromDate, throughDate, nextDate: fromDate, armedMs: Date.now() });
  } else if (mode === "retry" && "activityId" in evidence) {
    await store.retryRecorded(activityId(evidence.activityId));
    console.log("Queued for the next check");
  }
  console.log(JSON.stringify(await store.readBackfill()));
} finally {
  await db.terminate();
}
