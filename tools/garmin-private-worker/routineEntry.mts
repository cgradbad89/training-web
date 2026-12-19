import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { startRoutine } from "./routineStartup.mts";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { routineStore } from "../../src/lib/garmin/routineStore.server";
import { routineFirestore } from "./routineFirestore.mts";
import type { Transport } from "./routineTransport.mts";

type Input = Parameters<typeof startRoutine>[0];
type Binding = Omit<Input, "context"> & { context: Omit<Input["context"], "store">; firestore: Transport };
export function routineEntry(binding: Binding | undefined, signal: AbortSignal) {
  requireR1(binding);
  const { context, firestore, deployment } = binding,
    p = context.policy;
  const store = routineStore(p, routineFirestore(p.ownerUid, deployment.payload.project, p.database, firestore));
  const runtime = startRoutine({ ...binding, context: { ...context, store } }, signal);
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
// Only a separately reviewed release can supply a binding. Never inherit pilot
// configuration, the local environment, credentials or an ambient endpoint.
function registration(): Binding | undefined {
  return undefined;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const stop = new AbortController();
  process.once("SIGTERM", () => stop.abort());
  const binding = registration();
  if (binding) routineEntry(binding, stop.signal).listen(8080, "0.0.0.0");
  else process.exitCode = 78;
}
