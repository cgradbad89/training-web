import { scopeKey } from "../../src/lib/garmin/stagingCodec";
import { scope } from "../../src/lib/garmin/routineObjectWitness.server";
import { request } from "node:https";
import { requireR1, supervisedTarget } from "../../src/lib/garmin/routineContracts.server";
import { contentType, type Reader, type Writer } from "../../src/lib/garmin/routineObjectWitness.server";
import type { Policy } from "../../src/lib/garmin/routineContracts.server";
export type Transport = (q: {
  url: string;
  method: "POST" | "GET";
  bytes?: Buffer;
  contentType?: string;
  cap: number;
  signal: AbortSignal;
  guard?: () => void | Promise<void>;
}) => Promise<Buffer>;

// Private capability per service. No Application Default Credentials, redirects,
// connection reuse or retry. The command owner controls the dispatch guard.
export function singleAttempt(
  host: "storage.googleapis.com" | "firestore.googleapis.com",
  access: (signal: AbortSignal) => Promise<string>,
): Transport {
  return async (q) => {
    const u = new URL(q.url);
    requireR1(u.origin === "https://" + host && !u.username && !u.password && !u.hash);
    const signal = AbortSignal.any([q.signal, AbortSignal.timeout(15000)]);
    const token = await access(signal);
    requireR1(/^[\w.~+\/-]+=*$/.test(token));
    signal.throwIfAborted();
    const proof = q.guard?.();
    if (proof) await proof;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const req = request(
        u,
        {
          method: q.method,
          signal,
          agent: false,
          headers: {
            authorization: "Bearer " + token,
            "accept-encoding": "identity",
            ...(q.bytes ? { "content-type": q.contentType!, "content-length": q.bytes.length } : {}),
          },
        },
        (res) => {
          const parts: Buffer[] = [];
          let size = 0;
          res.on("error", reject);
          if (
            res.statusCode !== 200 ||
            (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity")
          )
            return res.destroy(Error("Transport refused"));
          res.on("data", (part: Buffer) => {
            size += part.length;
            if (size > q.cap) res.destroy(Error("Size"));
            else parts.push(part);
          });
          res.on("end", () =>
            res.complete && size <= q.cap ? resolve(Buffer.concat(parts)) : reject(Error("Truncated")),
          );
        },
      );
      req.on("error", reject);
      req.end(q.bytes);
    });
  };
}
export function routineObjects(p: Policy, read: Transport, create: Transport) {
  requireR1(
    (p.bucket === "demo-bucket" && p.database === "r1-fixture") ||
      (p.bucket === "malignant-metro-training-garmin-private" && p.database === "training-garmin-private") ||
      (p.bucket === supervisedTarget.bucket && p.database === supervisedTarget.database && p.prefix === supervisedTarget.prefix),
  );
  const base = "/storage/v1/b/" + p.bucket + "/o",
    origin = "https://storage.googleapis.com";
  function maximum(key: string) {
    const part = key.slice(p.prefix.length);
    if (/^private-import\/[a-f0-9]{64}$/.test(part)) return 512;
    if (/^manifest\/[a-f0-9]{64}$/.test(part)) return 65536;
    const match = /^parts\/p08c\/([a-f0-9]{64})\/[a-f0-9]{64}\/(\d{4})\.gz$/.exec(part);
    requireR1(match && match[1] === scopeKey(scope(p)) && Number(match[2]) < 80);
    return 163840;
  }
  function check(bucket: string, key: string) {
    maximum(key);
    requireR1(
      bucket === p.bucket &&
        key.startsWith(p.prefix) &&
        /^[\w./-]{1,1024}$/.test(key) &&
        !key.includes("..") &&
        !key.includes("//"),
    );
  }
  function exact(q: Parameters<Reader["metadata"]>[0]) {
    check(q.bucket, q.key);
    requireR1(/^[1-9]\d{0,29}$/.test(q.generation) && q.ifGenerationMatch === q.generation);
    return (
      origin +
      base +
      "/" +
      encodeURIComponent(q.key) +
      "?generation=" +
      q.generation +
      "&ifGenerationMatch=" +
      q.generation
    );
  }
  async function metadata(response: Promise<Buffer>) {
    const bytes = await response;
    requireR1(bytes.length <= 32768);
    return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
  }
  const reader: Reader = {
    metadata: (q, signal) => metadata(read({ url: exact(q), method: "GET", signal, cap: 32768 })),
    async media(q, cap, signal) {
      requireR1(q.alt === "media" && cap > 0 && cap <= maximum(q.key));
      const b = await read({ url: exact(q) + "&alt=media", method: "GET", signal, cap });
      requireR1(b.length <= cap);
      return b;
    },
  };
  const writer: Writer = {
    create(q, bytes, signal, guard) {
      check(q.bucket, q.key);
      requireR1(
        q.ifGenerationMatch === "0" &&
          q.contentType === contentType(q.key) &&
          bytes.length > 0 &&
          bytes.length <= maximum(q.key),
      );
      return metadata(
        create({
          url:
            origin + "/upload" + base + "?uploadType=media&ifGenerationMatch=0&name=" + encodeURIComponent(q.key),
          method: "POST",
          bytes,
          guard,
          contentType: q.contentType,
          signal,
          cap: 32768,
        }),
      );
    },
  };
  return { reader, writer };
}
