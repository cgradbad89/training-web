import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { startRoutine } from "./routineStartup.mts";
import { digest, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { routineStore } from "../../src/lib/garmin/routineStore.server";
import { routineFirestore } from "./routineFirestore.mts";
import type { Transport } from "./routineTransport.mts";

type Input = Parameters<typeof startRoutine>[0];
type Binding = Omit<Input, "context"> & { context: Omit<Input["context"], "store">; firestore: Transport };
function runtimeFor(binding: Binding, signal: AbortSignal) {
  signal.throwIfAborted();
  const { context, firestore, deployment } = binding,
    p = context.policy;
  const store = routineStore(p, routineFirestore(p.ownerUid, deployment.payload.project, p.database, firestore));
  return startRoutine({ ...binding, context: { ...context, store } }, signal);
}

type OwnerBinding = Binding & {
  kind: "owner-sync/v1";
  releaseHash: string;
  reserved: NonNullable<Input["reserved"]>;
  current(): boolean;
};
export function registerRoutineWorker(binding: OwnerBinding, signal: AbortSignal) {
  const { context, deployment, releaseHash } = binding;
  const enabled = () => binding.kind === "owner-sync/v1" && binding.current() === true &&
    !signal.aborted && context.enabled() && !context.trust && deployment.payload.mode === "fixture" &&
    context.policy.database === "r1-fixture" && digest(deployment.payload) === releaseHash &&
    context.policy.deploymentHash === releaseHash && context.policy.endsAt - context.policy.opensAt <= 7 * 86400000 &&
    context.now() >= context.policy.opensAt && context.now() < Math.min(context.policy.endsAt,context.policy.grantExpiry);
  requireR1(enabled() && [binding.reserved,binding.cover,binding.verifyToken,binding.firestore,
    binding.readObject,binding.createObject,binding.provider.sendOnce,binding.provider.credential,
    binding.catalog.currentFence].every(port => typeof port === "function"));
  return runtimeFor({ ...binding, context: { ...context, enabled } },signal);
}
export function serverFor(runtime: ReturnType<typeof startRoutine>, signal: AbortSignal) {
  const server = createServer(
    { maxHeaderSize: 12288, headersTimeout: 5000, requestTimeout: 5000 },
    async (req, res) => {
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      res.setHeader("cache-control", "private, no-store");
      try {
        requireR1(
          req.method === "POST" &&
            req.url === "/r1/run" &&
            !req.headers["content-encoding"] &&
            req.headersDistinct.authorization?.length === 1 &&
            req.headersDistinct["content-type"]?.length === 1 &&
            Number(req.headers["content-length"]) <= 24576 &&
            !req.headers["transfer-encoding"],
        );
        const options: RequestInit & { duplex: "half" } = {
          method: "POST",
          headers: { "content-type": req.headers["content-type"]!, authorization: req.headers.authorization! },
          body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
          duplex: "half",
          signal: controller.signal,
        };
        res.statusCode = (await runtime.handle(new Request(runtime.audience + req.url, options))).status;
      } catch {
        res.statusCode = 404;
      }
      res.end();
    },
  );
  server.maxRequestsPerSocket = 1;
  signal.addEventListener("abort", () => server.close(), { once: true });
  return server;
}
export function routineEntry(binding: Binding | undefined, signal: AbortSignal) {
  requireR1(binding);
  return serverFor(runtimeFor(binding,signal),signal);
}
// A reviewed host may provide capabilities at boot. No defaults, filesystem
// lookup, generic flag, request parameter or inherited pilot environment.
export function startOwnerWorker(binding: OwnerBinding, signal: AbortSignal) {
  return serverFor(registerRoutineWorker(binding,signal),signal);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  // An image without a reviewed host has no release authority.
  process.exitCode = 78;
}
