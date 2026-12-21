import { startOwnerWorker } from "./routineEntry.mts";
import { takeOwnerBinding } from "./ownerBinding.mts";

// The reviewed host can install exactly one server capability before boot.
// No public listener exists in a source-only build.
const binding = takeOwnerBinding();
if (binding) {
  const stop = new AbortController();
  process.once("SIGTERM", () => stop.abort());
  startOwnerWorker(binding,stop.signal).listen(8080,"0.0.0.0");
} else process.exitCode = 78;
