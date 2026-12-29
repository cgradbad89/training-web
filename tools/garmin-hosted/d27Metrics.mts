// Owner-only command. No server route, scheduler hook, discovery or claim mutation.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { garminClaimAlias } from "../../src/lib/garmin/canonicalClaims";
import { garminHttpsTransport } from "../../src/lib/garmin/client";
import { detailObjects } from "../../src/lib/garmin/d27Detail.server";
import { binary, secret } from "../../src/lib/garmin/ownerCloud.server";
import { database } from "../../src/lib/garmin/ownerDatabase.server";
import { activityId, parseProviderJson } from "../../src/lib/garmin/providerResponses";
import { exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { ownerDatabase } from "../../src/lib/garmin/routineOwnerAuthority.server";
import type { ProviderPort } from "../../src/lib/garmin/routineProvider.server";
import { syncLimits } from "../../src/lib/garmin/scheduledSync.server";
import { scheduledSyncStore } from "../../src/lib/garmin/scheduledSyncStore.server";
import { environment } from "../garmin-private-worker/d27Identity.mts";
import { qualifyOwnerSdk } from "../garmin-private-worker/ownerSdk.mts";
import { reacquireMetric, verifiedArchive } from "./d27MetricEvidence.mts";
import { repairMetric, validateScope, type Ports, type Scope, type Action } from "./d27MetricsWorkflow.mts";

function read(path: string) {
  requireR1(statSync(path).size <= 65536);
  const text = readFileSync(path, "utf8");
  parseProviderJson(text);
  return JSON.parse(text);
}
async function main() {
  const [dir, mode = "dry", confirmation] = process.argv.slice(2);
  requireR1(!process.env.FIRESTORE_EMULATOR_HOST && dir && process.argv.length <= 5 &&
    (mode === "apply" || mode === "undo" ? confirmation === "--confirm-" + mode :
      (mode === "dry" || mode === "verify") && !confirmation));
  const scope: Scope = read(join(dir, "scope.json"));
  const reviews = mode === "dry" ? [] : read(join(dir, "review.json"));
  requireR1(Array.isArray(reviews) && (mode === "dry" || reviews.length === scope.targets.length));
  const uid = environment("GARMIN_D27_OWNER_UID", /^[A-Za-z0-9_-]{1,128}$/);
  const owner = (...args: string[]) => execFileSync("gcloud", [...args, "--quiet"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const account = owner("config", "get-value", "account");
  validateScope(scope, account, uid, Date.now());
  const token = owner("auth", "print-access-token", "--account", account);
  const google = { access: async () => token, id: async () => { throw Error("Owner only"); } };
  const db = database("(default)", "d27-owner", () => google);
  const privateDb = database(ownerDatabase, "d27-owner", () => google);
  const store = scheduledSyncStore(privateDb, uid);
  const end = Date.now() + syncLimits.elapsed;
  const signal = AbortSignal.timeout(syncLimits.elapsed);
  const current = () => !signal.aborted && Date.now() < scope.expiresMs;
  const ports: Ports = {
    db, uid, account, current,
    read: (key, object) => detailObjects(google).read(key, object, signal),
    async imported(key, row) {
      const control = await store.read();
      requireR1(current() && control.firstSettled && !control.active && control.estimatedMicros < syncLimits.cap);
      return store.claim(key, row);
    },
    async energy(request) {
      requireR1(mode === "apply" && confirmation === "--confirm-apply" && current());
      await qualifyOwnerSdk();
      if (request.target.energy === "original") {
        const path = join(dir, request.target.workoutId + ".zip");
        requireR1(statSync(path).size <= syncLimits.bytesPerAcquisition);
        const bytes = readFileSync(path);
        try { return await verifiedArchive(request, bytes, signal); }
        finally { bytes.fill(0); }
      }
      requireR1(Date.now() + syncLimits.acquisitionStartMargin <= Math.min(end, scope.expiresMs));
      if ("v" in request.stored || request.row.backfillDate)
        requireR1(process.env.GARMIN_D27_ALL_RUNS === "on");
      if (!("v" in request.stored) && !("compact" in request.stored))
        requireR1(process.env.GARMIN_D27_ADDED_KINDS === "on");
      const policy = {
        accountLineage: environment("GARMIN_D27_ACCOUNT_LINEAGE", /^[\w-]{1,128}$/),
        bindingRevision: environment("GARMIN_D27_BINDING_REVISION", /^[\w-]{1,128}$/),
        accountDigest: environment("GARMIN_D27_ACCOUNT_DIGEST", /^[a-f0-9]{64}$/),
      };
      const version = environment("GARMIN_D27_CLAIM_VERSION", /^[\w-]{1,128}$/);
      const namespace = environment("GARMIN_D27_NAMESPACE", /^[\w-]{1,128}$/);
      const catalog = await secret<{ keys: Record<string, string>; suppressed: string[]; historical: string[] }>(
        google, "r1-owner-catalog", signal);
      exact(catalog, "keys suppressed historical");
      const key = binary(catalog.keys[version]);
      try {
        requireR1(key.length >= 32 && key.length <= 128 && Array.isArray(catalog.suppressed) &&
          Array.isArray(catalog.historical) && ![...catalog.suppressed, ...catalog.historical].includes(request.row.id) &&
          garminClaimAlias({ uid, accountKey: policy.accountLineage, namespace, category: "workouts" },
            activityId(request.row.id), version, key) === request.record.claim);
      } finally { key.fill(0); }
      const value = await secret<Omit<ReturnType<ProviderPort["credential"]>, "continuityKey"> & { continuityKey: string }>(
        google, "r1-owner-import", signal);
      exact(value, "role accountLineage version apiKey continuityKey");
      const continuityKey = binary(value.continuityKey);
      try {
        requireR1(Date.now() + syncLimits.acquisitionStartMargin <= Math.min(end, scope.expiresMs));
        return await reacquireMetric(request, store, { enabled: current, now: Date.now, policy },
          { credential: () => ({ ...value, continuityKey }), sendOnce: garminHttpsTransport }, signal);
      } finally { continuityKey.fill(0); }
    },
  };
  try {
    const results = [];
    for (const [i, target] of scope.targets.entries()) {
      try {
        const result = await repairMetric(ports, scope, target, mode as Action, reviews[i]?.plan);
        results.push(result);
        if (result.status === "unapplied") process.exitCode = 1;
        console.log("Selection", i + 1, result.status);
      } catch {
        results.push({ status: "held" });
        console.error("Selection", i + 1, "held");
        process.exitCode = 1;
      }
    }
    // No health values or identity in ordinary logs. Never overwrite a reviewed plan.
    writeFileSync(join(dir, mode === "dry" ? "review.json" : mode + "-" + Date.now() + ".json"),
      JSON.stringify(results, null, 2), { flag: "wx", mode: 0o600 });
  } finally { await Promise.all([db.terminate(), privateDb.terminate()]); }
}

main().catch(() => { console.error("Metrics stopped. Check owner, scope, review and current state."); process.exitCode = 1; });
