import { installOwnerBinding } from "./ownerBinding.mts";
import { loadWorker, readyWorker } from "./ownerHost.mts";

// Node --import runs after the source resolver and before the entry module.
// Install a factory once. No credential acquisition during module evaluation.
if (process.env.GARMIN_OWNER_TRUST && process.env.GARMIN_R1_WORKER === "true") {
  installOwnerBinding({ kind: "production-owner-factory/v1", ready: readyWorker, load: loadWorker });
}
