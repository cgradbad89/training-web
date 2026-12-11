import { createServer } from "node:http";
import { Readable } from "node:stream";
import { garminExecutionHeader } from "../../src/lib/garmin/manualWorkoutStatus";
import type { createGarminManualWorkoutRoute } from "../../src/lib/garmin/manualWorkoutRoute";

const path = "/api/garmin/workouts";

export function listen(origin: string, routes: ReturnType<typeof createGarminManualWorkoutRoute>, shutdown: AbortController, onClose: () => void) {
  // Cloud Run authenticates the invoker with IAM before the owner JWT reaches this listener.
  const server = createServer({ requestTimeout: 5_000, headersTimeout: 4_000, maxHeaderSize: 24_576 }, async (incoming, outgoing) => {
    const method = incoming.method;
    outgoing.setHeader("Cache-Control", "private, no-store");
    if (incoming.url !== path || (method !== "GET" && method !== "POST" && method !== "DELETE")) {
      outgoing.writeHead(404).end();
      return;
    }
    const disconnected = new AbortController();
    const cancel = () => disconnected.abort();
    outgoing.once("close", cancel);
    const signal = AbortSignal.any([disconnected.signal, shutdown.signal, AbortSignal.timeout(40_000)]);
    const onAbort = () => {
      if (!outgoing.destroyed && !outgoing.writableEnded) outgoing.writeHead(503).end();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const headers = new Headers();
      for (const field of ["authorization", "content-length", "content-type", "origin", garminExecutionHeader] as const) {
        const value = incoming.headers[field];
        if (typeof value === "string") headers.set(field, value);
      }
      const init: RequestInit & { duplex?: "half" } = { method, headers, signal };
      if (method === "POST") {
        init.body = Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>;
        init.duplex = "half";
      }
      const reply = await routes[method](new Request(origin + path, init));
      const body = await reply.text();
      if (signal.aborted) return;
      outgoing.writeHead(reply.status, Object.fromEntries(reply.headers)).end(body);
    } catch {
      if (!signal.aborted && !outgoing.headersSent) outgoing.writeHead(503).end();
    } finally {
      outgoing.removeListener("close", cancel);
      signal.removeEventListener("abort", onAbort);
    }
  });
  server.maxHeadersCount = 40;
  server.listen(Number(process.env.PORT ?? 8080), "0.0.0.0");
  process.once("SIGTERM", () => {
    shutdown.abort();
    server.close(() => { void onClose(); });
  });
}
