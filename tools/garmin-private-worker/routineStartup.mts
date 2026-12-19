import { createRoutineListener } from "./directListener.mts";
import { verifyDeployment } from "./routineDeployment.mts";
import { importPort, type ProviderPort } from "./routineProvider.mts";
import { digest, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import type { Invocation } from "./routineCommand.mts";
import { createRoutinePublication, type Catalog } from "../../src/lib/garmin/routinePublication.server";
import { routineObjects, type Transport } from "./routineTransport.mts";
import type { Caller } from "./directProductionRuntime.mts";

type Ports = Parameters<typeof createRoutineListener>[0];
type Inputs = Omit<Ports, "publish" | "fresh"> & {
  provider: ProviderPort;
  decoder?: ReturnType<Ports["fresh"]>["decode"];
  readObject: Transport;
  createObject: Transport;
  catalog: Catalog;
  verifyToken: (token: string, audience: string, signal: AbortSignal) => Promise<Caller>;
};
export function startRoutine(input: Inputs, shutdown: AbortSignal) {
  const { context, keys, deployment, identify, readObject, createObject, catalog, verifyToken } = input;
  const current = () => verifyDeployment(context, deployment, keys, identify());
  const { audience } = current();
  const { reader, writer } = routineObjects(context.policy, readObject, createObject);
  const publish = createRoutinePublication(context, writer, reader, catalog);
  const listener = createRoutineListener(
    { ...input, publish, fresh: () => importPort(context, input.provider, input.decoder) },
    async (req) => {
      const value = req.headers.get("authorization") ?? "";
      requireR1(/^Bearer [\w.-]{1,8192}$/.test(value));
      return verifyToken(value.slice(7), current().audience, req.signal);
    },
  );
  return {
    audience,
    handle(request: Request) {
      shutdown.throwIfAborted();
      return listener(new Request(request, { signal: AbortSignal.any([shutdown, request.signal]) }));
    },
  };
}
export function routineClient(
  ports: Pick<Ports, "context" | "deployment" | "keys" | "identify">,
  token: (aud: string, signal: AbortSignal) => Promise<string>,
  sendOnce: (request: Request) => Promise<Response>,
) {
  return async (command: Invocation, signal: AbortSignal) => {
    const { context: c, deployment, keys, identify } = ports;
    function target() {
      const r = verifyDeployment(c, deployment, keys, identify()),
        cmd = command.command.payload;
      requireR1(
        cmd.deploymentHash === digest(r) && cmd.policyHash === digest(c.policy) && cmd.deadlineMs > c.now(),
      );
      return r.audience;
    }
    const audience = target();
    const body = JSON.stringify(command);
    requireR1(
      Buffer.byteLength(body) <= 24576 &&
        command.command.payload.admission.ticket.cutoff === command.command.payload.deadlineMs,
    );
    const auth = await token(audience, signal);
    signal.throwIfAborted();
    requireR1(target() === audience);
    const res = await sendOnce(
      new Request(audience + "/r1/run", {
        method: "POST",
        body,
        signal,
        redirect: "error",
        headers: { "content-type": "application/json", authorization: "Bearer " + auth },
      }),
    );
    requireR1(res.status === 202 && !res.redirected);
  };
}
