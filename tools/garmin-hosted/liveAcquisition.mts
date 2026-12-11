import { createHmac, timingSafeEqual } from "node:crypto";
import type { GarminCredentialSource, GarminTransport } from "../../src/lib/garmin/client";
import { GarminFailure, sameScope, type GarminScope } from "../../src/lib/garmin/execution";
import { activityId, day } from "../../src/lib/garmin/providerResponses";
import { addDaysToKey } from "../../src/lib/hubWeek";

type Enrollment = {
  scope: GarminScope;
  credentialVersion: string;
  continuityKey: Uint8Array;
  credentialDigest: string;
  garminAccountDigest: string;
  targetId: string;
  endDate: string;
};

/**
 * Prepares the A1 continuity guard around an explicitly injected provider
 * transport and pinned secret reader. The SDK-free service never imports it.
 */
export function createGarminA1Acquisition(
  enrollment: Enrollment,
  readSecret: () => Promise<string>,
  send: GarminTransport,
): { credentials: GarminCredentialSource; transport: GarminTransport } {
  const { scope, credentialVersion, continuityKey, credentialDigest, garminAccountDigest, endDate } = enrollment;
  const target = activityId(enrollment.targetId);
  if (!day(endDate) || continuityKey.byteLength < 32 ||
      !/^[a-f0-9]{64}$/.test(credentialDigest) || !/^[a-f0-9]{64}$/.test(garminAccountDigest)) throw new GarminFailure("policy");
  const startDate = addDaysToKey(endDate, -1);
  const matches = (value: string, digest: string) => timingSafeEqual(Buffer.from(digest, "hex"),
    createHmac("sha256", continuityKey).update(JSON.stringify(value)).digest());
  const resourcePaths = new Set([
    "/activity-service/activity/" + target,
    "/activity-service/activity/" + target + "/workouts",
    "/download-service/files/activity/" + target,
  ]);
  return {
    credentials: {
      async read(requestScope, version) {
        if (!sameScope(requestScope, scope) || version !== credentialVersion) throw new GarminFailure("continuity");
        const key = await readSecret();
        if (!matches(key, credentialDigest)) throw new GarminFailure("continuity");
        return { version, apiKey: key };
      },
    },
    async transport(request) {
      request.signal.throwIfAborted();
      const url = new URL(request.url);
      if (request.redirect !== "error" || request.url !== url.href || url.origin !== "https://personal.connectapi.garmin.com" || url.username || url.password || url.hash) throw new GarminFailure("policy");
      if (request.method === "POST") {
        const key = /^ApiKey (\S+)$/.exec(request.authorization)?.[1];
        if (url.pathname !== "/personalapitoken-service/personal-api/personal-api-key/token" || url.search ||
            !key || !matches(key, credentialDigest)) throw new GarminFailure("continuity");
      } else {
        if (request.method !== "GET") throw new GarminFailure("policy");
        const token = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{1,8192})\.([A-Za-z0-9_-]+)$/.exec(request.authorization);
        let account: unknown;
        try {
          if (token) account = JSON.parse(Buffer.from(token[2], "base64url").toString("utf8")).garmin_guid;
        } catch {
          throw new GarminFailure("continuity");
        }
        // This assertion applies to tokens obtained through the fixed TLS
        // provider transport after the credential matches the enrolled proof.
        if (typeof account !== "string" || !matches(account, garminAccountDigest)) throw new GarminFailure("continuity");
        const start = url.searchParams.get("start") ?? "";
        const discovery = url.pathname === "/activitylist-service/activities/search/activities" &&
          /^(0|[1-9]\d?)$/.test(start) && Number(start) <= 60 && url.search === "?" + new URLSearchParams({
            startDate, endDate, start, limit: "20", sortBy: "startLocal", sortOrder: "desc", excludeChildren: "true",
          });
        if (!discovery && (!resourcePaths.has(url.pathname) || url.search)) throw new GarminFailure("policy");
      }
      return send(request);
    },
  };
}
