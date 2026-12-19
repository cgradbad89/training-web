import { createDirectWorkerIngress } from "./directIngress.mts";
import { initializeDirectProductionRuntime } from "./directProductionRuntime.mts";

// A single boot can serve many independently authorized invocations. No socket
// or production registration is created by importing this module.
export function createRoutineListener(
  ports: Parameters<typeof initializeDirectProductionRuntime>[0],
  authenticate: Parameters<typeof createDirectWorkerIngress>[1],
) {
  return createDirectWorkerIngress(
    ports.deployment.payload.audience,
    authenticate,
    initializeDirectProductionRuntime(ports),
  );
}
