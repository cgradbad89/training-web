import { registerProductionWorker } from "./ownerProduction.mts";
import { serverFor } from "./routineEntry.mts";
import { bindingConflict, takeOwnerBinding } from "./ownerBinding.mts";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { pathToFileURL } from "node:url";

export async function bootOwner(stop: AbortSignal) {
  stop = AbortSignal.any([stop, bindingConflict]);
  const factory = takeOwnerBinding();
  requireR1(factory?.kind === "production-owner-factory/v1");
  const startup = AbortSignal.any([stop, AbortSignal.timeout(10000)]);
  const readiness = await factory.ready(startup);
  startup.throwIfAborted();
  return {
    audience: readiness.audience,
    async handle(request: Request) {
      try {
        const signal = AbortSignal.any([stop, request.signal]);
        const loading = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
        const binding = await factory.load(loading, readiness);
        loading.throwIfAborted();
        const runtime = await registerProductionWorker(binding, signal);
        requireR1(runtime.audience === readiness.audience);
        return await runtime.handle(request);
      } catch {
        return new Response(null, { status: 404 });
      }
    },
  };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const stop = new AbortController();
  process.once("SIGTERM", () => stop.abort());
  process.once("SIGINT", () => stop.abort());
  try {
    const runtime = await bootOwner(stop.signal);
    const listener = AbortSignal.any([stop.signal, bindingConflict]);
    listener.throwIfAborted();
    serverFor(runtime, listener).listen(8080, "0.0.0.0");
  } catch {
    process.exitCode = 78;
  }
}
