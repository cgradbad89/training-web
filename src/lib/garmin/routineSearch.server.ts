import { requireR1 } from "./routineContracts.server";
import { readActivityPage, readToken } from "./providerResponses";

export type DiscoveryPort = {
  principal: "fixture-discovery" | "production-discovery";
  send(
    query: { step: "token" } | { step: "page"; start: number; limit: 20; startDate: string; endDate: string },
    signal: AbortSignal,
  ): Promise<{ status: number; chunks: AsyncIterable<Uint8Array> }>;
};
export async function searchPages(
  port: DiscoveryPort,
  startDate: string,
  production: boolean,
  endDate: string,
  signal: AbortSignal,
  debit: (ordinal: number, cursor: number, bytes?: number) => Promise<void>,
  now: () => number,
  acknowledge: (rows: ReturnType<typeof readActivityPage>) => Promise<void>,
) {
  requireR1(port.principal === (production ? "production-discovery" : "fixture-discovery"));
  let cursor = 0,
    expires = Infinity;
  for (let i = 0; i <= 4; i++) {
    await debit(i, cursor);
    signal.throwIfAborted();
    requireR1(now() < expires);
    const response = await port.send(
      i === 0 ? { step: "token" } : { step: "page", start: cursor, limit: 20, startDate, endDate },
      signal,
    );
    let total = 0;
    const parts: Buffer[] = [];
    for await (const chunk of response.chunks) {
      total += chunk.length;
      await debit(i, cursor, chunk.length);
      requireR1(chunk.length > 0 && total <= (i === 0 ? 8192 : 524288));
      parts.push(Buffer.from(chunk));
    }
    requireR1(response.status === 200);
    const body = Buffer.concat(parts);
    if (i === 0) {
      try {
        expires = readToken(body, now()).expiresAt;
      } finally {
        body.fill(0);
        for (const bytes of parts) bytes.fill(0);
      }
      continue;
    }
    const rows = readActivityPage(body, startDate, endDate, 20);
    await acknowledge(rows);
    if (!rows.length) return;
    cursor += rows.length;
  }
  throw Error("Missing terminal page");
}
