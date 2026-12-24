import { GarminFailure } from "./execution";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { GarminTransport, GarminTransportRequest } from "./client";
import { requireR1, type Context } from "./routineContracts.server";
import {
  activityId,
  day,
  readToken,
  parseProviderJson,
  providerObject,
  utf8,
} from "./providerResponses";
import type { DiscoveryPort } from "./routineSearch.server";
import type { Acquirer } from "../../../tools/garmin-private-worker/directProductionRuntime.mts";
export type ProviderPort = {
  // A role-limited, already provisioned secret handle. No lookup from env.
  credential: () => {
    continuityKey: Uint8Array;
    accountLineage: string;
    version: string;
    apiKey: string;
    role: "import" | "discovery";
  };
  sendOnce: GarminTransport;
};
const origin = "https://personal.connectapi.garmin.com";
export type ProviderContext = Pick<Context, "enabled" | "now" | "trust"> & {
  policy: Pick<Context["policy"], "accountLineage" | "bindingRevision" | "accountDigest">;
};
export function session(c: ProviderContext, port: ProviderPort, role: "import" | "discovery") {
  let token: ReturnType<typeof readToken> | undefined;
  let opened = false;
  let key: Buffer;
  return async function request(path: string, accept: string, signal: AbortSignal) {
    const first = !opened;
    let authorization: string;
    if (first) {
      requireR1(!path);
      opened = true;
      const secret = port.credential();
      requireR1(
        secret.role === role &&
          secret.accountLineage === c.policy.accountLineage &&
          secret.version === c.policy.bindingRevision &&
          /^[!-~]{1,4096}$/.test(secret.apiKey),
      );
      key = Buffer.from(secret.continuityKey);
      requireR1(key.length >= 32 && key.length <= 128);
      authorization = "ApiKey " + secret.apiKey;
      path = "/personalapitoken-service/personal-api/personal-api-key/token";
    } else {
      requireR1(path && token && token.expiresAt > c.now());
      authorization = "Bearer " + token.text;
    }
    const req: GarminTransportRequest = {
      url: origin + path,
      method: first ? "POST" : "GET",
      accept,
      authorization,
      signal,
      redirect: "error",
    };
    signal.throwIfAborted();
    requireR1(c.enabled());
    const response = await port.sendOnce(req).catch(() => {
      if (first) key.fill(0);
      throw new GarminFailure(signal.aborted ? "cancelled" : "unavailable");
    });
    async function* stream() {
      const parts: Buffer[] = [];
      try {
        for await (const part of response.body) {
          signal.throwIfAborted();
          if (first) parts.push(Buffer.from(part));
          yield part;
        }
        // The consumer has metered every chunk, including provider errors.
        // A category is diagnostic only and never authorizes a retry.
        if (response.status !== 200) {
          throw new GarminFailure(response.status === 429 ? "deferred" :
            response.status === 401 ? "unauthorized" : response.status === 403 ? "forbidden" :
            response.status === 404 ? "incomplete" : response.status >= 500 ? "unavailable" : "http");
        }
        const encoding = response.headers.get("content-encoding");
        requireR1(
          (!encoding || encoding === "identity") &&
            response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === accept,
        );
        if (first) {
          const bytes = Buffer.concat(parts);
          try {
            const parsed = readToken(bytes, c.now());
            const account = providerObject(
              parseProviderJson(utf8(Buffer.from(parsed.text.split(".")[1], "base64url"))),
            ).garmin_guid;
            requireR1(
              typeof account === "string" &&
                account.length > 0 &&
                c.policy.accountDigest &&
                timingSafeEqual(
                  Buffer.from(c.policy.accountDigest, "hex"),
                  createHmac("sha256", key).update(JSON.stringify(account)).digest(),
                ),
            );
            token = parsed;
          } finally {
            key.fill(0);
            bytes.fill(0);
          }
        }
      } finally {
        if (first) key.fill(0);
        for (const b of parts) b.fill(0);
        response.close();
      }
    }
    return { status: response.status, chunks: stream() };
  };
}
export function discoveryPort(c: ProviderContext, port: ProviderPort): DiscoveryPort {
  const request = session(c, port, "discovery");
  return {
    principal: c.trust ? "production-discovery" : "fixture-discovery",
    send(q, signal) {
      if (q.step === "token") return request("", "text/plain", signal);
      requireR1(
        day(q.startDate) &&
          day(q.endDate) &&
          q.startDate <= q.endDate &&
          Number.isInteger(q.start) &&
          q.start >= 0 &&
          q.start <= 60 &&
          q.limit === 20,
      );
      const query = new URLSearchParams({
        startDate: q.startDate,
        endDate: q.endDate,
        start: String(q.start),
        limit: "20",
        sortBy: "startLocal",
        sortOrder: "desc",
        excludeChildren: "true",
      });
      return request("/activitylist-service/activities/search/activities?" + query, "application/json", signal);
    },
  };
}
export function importPort(c: ProviderContext, port: ProviderPort, decode?: Acquirer["decode"]): Acquirer {
  const request = session(c, port, "import");
  requireR1(!c.trust || !decode);
  return {
    principal: c.trust ? "production-import" : "fixture-import",
    accountLineage: c.policy.accountLineage,
    decode,
    send(step, raw, signal) {
      const id = activityId(raw);
      if (step === "token") return request("", "text/plain", signal);
      if (step === "fit")
        return request("/download-service/files/activity/" + id, "application/x-zip-compressed", signal);
      return request(
        "/activity-service/activity/" + id + (step === "associated" ? "/workouts" : ""),
        "application/json",
        signal,
      );
    },
  };
}
