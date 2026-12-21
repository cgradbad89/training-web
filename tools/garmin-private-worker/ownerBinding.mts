import type { ProductionOwnerWorker as Worker } from "./ownerProduction.mts";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";

type Binding = { kind: "production-owner-factory/v1"; load: (signal: AbortSignal) => Promise<Worker> };
let supplied: Binding | undefined;
let closed = false;
const conflict = new AbortController();
export const bindingConflict = conflict.signal;
export function installOwnerBinding(binding: Binding) {
  if (closed || supplied) {
    closed = true;
    conflict.abort();
    supplied = undefined;
    throw Error("Conflicting worker registration");
  }
  closed = true;
  requireR1(binding.kind === "production-owner-factory/v1" && typeof binding.load === "function");
  supplied = binding;
}
export function takeOwnerBinding() {
  const result = supplied;
  closed = true;
  supplied = undefined;
  return result;
}
