import { Firestore } from "@google-cloud/firestore";
import { garminDigest } from "../../src/lib/garmin/firestoreState";
import { garminPilotSetting } from "../../src/lib/garmin/hostedGateway";
import { TRAINING_WEB_OWNER_EMAIL } from "../../src/lib/trainingAuthorization";
import { claimKeyVersion, credentialVersion } from "./synthetic.mts";

async function main() {
  const command = process.argv[2];
  if ((command !== "enroll-synthetic" && command !== "inspect-synthetic") || process.argv.length !== 3 ||
      process.env.FIRESTORE_EMULATOR_HOST || process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    throw new Error("Invalid synthetic operator invocation");
  }
  const projectId = garminPilotSetting("GARMIN_PILOT_FIREBASE_PROJECT_ID", /^training-web-gar-pilot-[a-z0-9]{6}$/);
  const uid = garminPilotSetting("GARMIN_PILOT_OWNER_UID", /^[A-Za-z0-9_-]{1,128}$/);
  const accountKey = garminPilotSetting("GARMIN_PILOT_SYNTHETIC_ACCOUNT", /^synthetic-[a-z0-9-]{1,40}$/);
  const namespace = "garmin-hosted-synthetic-v1";
  const scope = { uid, accountKey, namespace, category: "workouts" };
  const db = new Firestore({ projectId, databaseId: "(default)" });
  try {
    const root = db.doc("garminPrivate/" + uid);
    const binding = { ...scope, credentialVersion, claimKeyVersion };
    if (command === "enroll-synthetic") {
      await root.collection("bindings").doc(garminDigest([accountKey, namespace, scope.category])).create({
        binding, continuity: binding, claimKeyVersions: [claimKeyVersion],
        owner: { uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true },
      });
      console.log("Synthetic binding created");
      return;
    }

    const report = await db.runTransaction(async tx => {
      const lease = (await tx.get(root.collection("syncState").doc("workouts"))).data();
      if (!lease || lease.scope?.uid !== uid || lease.scope?.accountKey !== accountKey ||
          lease.scope?.namespace !== namespace || lease.policyVersion !== "gar-host-synthetic-v1") throw new Error("Wrong lease");
      const usage = (await tx.get(root.collection("executionUsage").doc(lease.executionId))).data();
      const counts = await Promise.all(["activityMappings", "workoutClaims", "stagedGenerations", "publicationJournal"].map(async name => {
        const rows = await tx.get(root.collection(name).limit(10));
        return [name, rows.size] as const;
      }));
      const heads = await tx.get(root.collection("workouts").limit(10));
      const revisionEvidence = heads.docs.map(doc => {
        const head = doc.data().head;
        return [head?.revision, head?.content?.summary?.activeGeneration];
      });
      const status = (await tx.get(root.collection("manualStatus").doc("workouts"))).data()?.state;
      return { status, attempts: usage?.attempts ?? 0, retries: usage?.retries ?? 0,
        leaseEnabled: lease.enabled, fence: lease.fence, revisionEvidence: garminDigest(revisionEvidence), counts: { ...Object.fromEntries(counts), workouts: heads.size } };
    }, { readOnly: true });
    console.log(JSON.stringify(report));
  } finally {
    await db.terminate();
  }
}

try {
  await main();
} catch {
  console.error("Synthetic operator command failed");
  process.exitCode = 1;
}
