import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { database } from "../../src/lib/garmin/ownerDatabase.server";
import { digest, exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { ownerDatabase } from "../../src/lib/garmin/routineOwnerAuthority.server";
import { ownerRoot } from "../../src/lib/garmin/routineStore.server";
import { firstActivity, initialSyncState } from "../../src/lib/garmin/scheduledSync.server";
import { scheduledSyncStore } from "../../src/lib/garmin/scheduledSyncStore.server";
import { standingOwnerInventory } from "../../src/services/ownerWorkoutInventory.server";

// John runs this with his existing Google Cloud login. The script uses no
// service account key, impersonation, Rules changes or elevated ambient SDK.
if (process.argv.length !== 4 || process.env.FIRESTORE_EMULATOR_HOST) throw Error("Expected mode and reviewed evidence file");
const [mode, file] = process.argv.slice(2);
const evidence = JSON.parse(readFileSync(file, "utf8"));
const { ownerUid: uid } = evidence;
requireR1(/^[A-Za-z0-9_-]{1,128}$/.test(uid) && (mode === "seed" || mode === "arm" || mode === "hourly"));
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
const inventory = standingOwnerInventory(db, uid, () => true);
const store = scheduledSyncStore(privateDb, uid);

if (mode === "seed") {
  exact(evidence, "ownerUid ownerAccount legacyEpoch legacyChecksum legacyVersion legacyPolicyHash privateFence checkpoint proofReadAt");
  const at = Date.parse(evidence.proofReadAt);
  requireR1(Number.isFinite(at) && at <= Date.now() && Date.now() - at < 30 * 60_000);
  const { key, generation, sha256 } = evidence.checkpoint;
  requireR1(/^owner-checkpoint-d27-[a-z0-9-]+\.ndjson\.gz\.gcm$/.test(key) &&
    /^[1-9][0-9]{0,29}$/.test(generation) && /^[a-f0-9]{64}$/.test(sha256));
  const url = "https://storage.googleapis.com/storage/v1/b/malignant-metro-gar-d25c-backup-20261221/o/" +
    encodeURIComponent(key) + "?generation=" + generation + "&ifGenerationMatch=" + generation;
  const request = (path: string) => fetch(path, { headers: { authorization: "Bearer " + token },
    redirect: "error", signal: AbortSignal.timeout(120_000) });
  const meta = await request(url);
  requireR1(meta.ok);
  const object = await meta.json();
  const size = Number(object.size);
  requireR1(object.generation === generation && object.temporaryHold === true &&
    Number.isSafeInteger(size) && size > 0 && size <= 128 * 1024 * 1024);
  const download = await request(url + "&alt=media");
  requireR1(download.ok && download.body);
  const hash = createHash("sha256");
  const reader = download.body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      requireR1(bytes <= size);
      hash.update(next.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  requireR1(bytes === size && hash.digest("hex") === sha256);
  const path = ownerRoot(uid) + "/authority/";
  const snapshots = await privateDb.getAll(...["control", "active", "operationalGuard"].map(key => privateDb.doc(path + key)));
  const [control, slot, guard] = snapshots.map(doc => {
    const raw = doc.get("payload");
    requireR1(typeof raw === "string");
    const record = JSON.parse(raw);
    requireR1(record.v === 1);
    return record.data;
  });
  requireR1(control.policyHash === evidence.legacyPolicyHash && control.paused === true && control.count === 0 &&
    control.barrier === null && control.held === false && slot.active === null && slot.fence === evidence.privateFence &&
    !!guard);
  const target = db.doc("users/" + uid + "/ownerWorkoutControl/d27");
  const before = await target.get();
  if (!before.exists) {
    const state = await inventory.migrateStanding({
      epoch: evidence.legacyEpoch, checksum: evidence.legacyChecksum, version: evidence.legacyVersion,
    });
    console.log(JSON.stringify({ event: "standing_inventory_prepared", ...state }));
  } else {
    const state = await inventory.view();
    requireR1(state.version === evidence.legacyVersion && digest(before.get("body")) === before.get("checksum"));
  }
  const controlRef = privateDb.doc(ownerRoot(uid) + "/d27/control");
  if (!(await controlRef.get()).exists) await store.initialize(initialSyncState(Date.now()));
  const current = await store.read();
  requireR1(current.paused && !current.hourly && !current.firstArmed && !current.active);
  console.log("D27 editing prepared. Garmin sync is paused.");
} else if (mode === "arm") {
  exact(evidence, "ownerUid ownerAccount hostedEditingVerified workerUnavailableVerified activityId");
  requireR1(evidence.hostedEditingVerified === true && evidence.workerUnavailableVerified === true &&
    evidence.activityId === firstActivity.id);
  await inventory.view();
  await store.update(s => {
    requireR1(s.paused && !s.hourly && !s.firstStarted && !s.active);
    s.firstArmed = true;
  });
  console.log("The exact first import is armed.");
} else {
  exact(evidence, "ownerUid ownerAccount activityId firstImportReconciled hostedEditingVerified workerUnavailableVerified");
  requireR1(evidence.firstImportReconciled === true && evidence.hostedEditingVerified === true &&
    evidence.workerUnavailableVerified === true && evidence.activityId === firstActivity.id);
  await inventory.view();
  await store.update(s => {
    requireR1(s.firstSettled && s.paused && !s.hourly && !s.active &&
      s.last?.importedActivityIds.includes(firstActivity.id));
    s.hourly = true;
    s.paused = false;
  });
  console.log("Hourly sync is enabled.");
}
