// Run with Node 22+ --experimental-transform-types using the dedicated private
// service account from a separately authorized, networked owner environment.
import { Firestore } from "@google-cloud/firestore";
import { changePairingState } from "../../src/lib/training265/pairing.ts";
import { PRIVATE_COLLECTION, PRIVATE_DATABASE, RATE_BUCKETS, UTC_DAY_MS } from "../../src/lib/training265/privateSchema.ts";

const [action, projectId, ...extra] = process.argv.slice(2);
const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const demo = projectId === "demo-training-265";
const scopedRegistry = projectId === process.env.TRAINING_265_APPROVED_PROJECT &&
  projectId === process.env.TRAINING_265_REGISTRY_PROJECT_ID && projectId !== process.env.TRAINING_265_TRAINING_PROJECT_ID &&
  Boolean(process.env.TRAINING_265_TRAINING_PROJECT_ID);
if (extra.length || !["--sweep", "--disable-and-revoke-all"].includes(action) ||
    !projectId || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) ||
    (emulator ? !demo || emulator !== "127.0.0.1:8574" : demo || !scopedRegistry)) {
  console.error("Usage: maintain.mjs (--sweep | --disable-and-revoke-all) PROJECT_ID");
  process.exit(2);
}

async function maintain() {
  const credentials = emulator ? undefined : JSON.parse(process.env.TRAINING_265_MAINTENANCE_SERVICE_ACCOUNT_JSON ?? "null");
  if (!emulator && (credentials?.project_id !== projectId || !credentials?.client_email || !credentials?.private_key)) {
    throw new Error("Private credential missing");
  }
  const db = new Firestore({ projectId, databaseId: emulator ? PRIVATE_DATABASE : "(default)", credentials });
  try {
    const collection = db.collection(PRIVATE_COLLECTION);
    const control = collection.doc("control");
    const pairings = collection.doc("pairings");
    const installations = collection.doc("installations");
    await db.runTransaction(async (tx) => {
      if (action === "--disable-and-revoke-all") {
        tx.set(control, { enabled: false });
        tx.delete(pairings);
        tx.delete(installations);
        return;
      }

      const refs = RATE_BUCKETS.map((bucket) => collection.doc(`rate-${bucket}`));
      const [pending, devices, ...rateDocs] = await tx.getAll(pairings, installations, ...refs);
      const now = Date.now();
      const changed = changePairingState({
        attempts: pending.get("attempts") ?? {}, codes: pending.get("codes") ?? {},
        devices: devices.get("devices") ?? {},
      }, (state) => state.prune(now));
      if (changed.attempts) tx.set(pairings, changed.attempts);
      if (changed.devices) tx.set(installations, changed.devices);
      for (const row of rateDocs) {
        if (!row.exists) continue;
        const windows = Object.entries(row.get("windows") ?? {});
        const active = windows.filter(([, window]) => window.until > now);
        const currentDay = row.get("day") === Math.floor(now / UTC_DAY_MS);
        if (!active.length && !currentDay) tx.delete(row.ref);
        else if (active.length !== windows.length) tx.update(row.ref, { windows: Object.fromEntries(active) });
      }
    }, { maxAttempts: 3 });
    console.log(JSON.stringify({ component: "training-265", operation: action.slice(2), status: "ok" }));
  } finally {
    await db.terminate();
  }
}

try {
  await maintain();
} catch {
  console.error(JSON.stringify({ component: "training-265", operation: action.slice(2), status: "failed" }));
  process.exitCode = 1;
}
