import { requireR1 } from "../../src/lib/garmin/routineContracts.server";
import type { Caller, initializeDirectProductionRuntime } from "./directProductionRuntime.mts";
import type { Invocation } from "./routineCommand.mts";

function within<T>(work: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(Error("Entry expired"));
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    if (signal.aborted) stop();
  });
}
export function createDirectWorkerIngress(
  audience: string,
  verify: (request: Request) => Promise<Caller>,
  accept: ReturnType<typeof initializeDirectProductionRuntime>,
) {
  return async (request: Request) => {
    try {
      requireR1(
        request.method === "POST" &&
          request.url === audience + "/r1/run" &&
          request.headers.get("content-type") === "application/json" &&
          !request.headers.has("content-encoding"),
      );
      const entry = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
      const entryRequest = new Request(request, { signal: entry });
      const identity = await within(verify(entryRequest), entry);
      entry.throwIfAborted();
      const reader = entryRequest.body?.getReader();
      requireR1(reader);
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const item = await within(reader.read(), entry);
          entry.throwIfAborted();
          if (item.done) break;
          total += item.value.length;
          requireR1(total <= 24576);
          chunks.push(item.value);
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
      const input: Invocation = JSON.parse(text);
      requireR1(JSON.stringify(input) === text);
      await accept(input, identity, request.signal);
      return new Response(null, { status: 202, headers: { "cache-control": "private, no-store" } });
    } catch {
      return new Response(null, { status: 404, headers: { "cache-control": "private, no-store" } });
    }
  };
}
