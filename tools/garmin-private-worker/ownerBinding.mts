import type { startOwnerWorker } from "./routineEntry.mts";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";

type Binding = Parameters<typeof startOwnerWorker>[0];
let supplied: Binding | undefined;
let closed = false;
export function installOwnerBinding(binding: Binding) {
  if (closed || supplied) {
    closed = true;
    supplied = undefined;
    throw Error("Conflicting worker registration");
  }
  requireR1(binding.kind === "owner-sync/v1");
  supplied = binding;
}
export function takeOwnerBinding() {
  const result = supplied;
  closed = true;
  supplied = undefined;
  return result;
}
