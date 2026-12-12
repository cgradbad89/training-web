import type { GarminTransport } from "../../src/lib/garmin/client";
import { GarminFailure } from "../../src/lib/garmin/execution";
import { id, sourceDate, startTimeGMT, sourceTimeZone, summaryDTO } from "../../src/lib/garmin/__tests__/publicationFixtures";

export const target = {
  activityId: id, startsLocal: sourceDate + " 10:00:00",
  startsUtc: startTimeGMT.replace("T", " "), end: sourceDate,
};
export const fixtureCredential = "garmin-hosted-invented-fixture-key";
export const credentialVersion = "synthetic-credential-v1";
export const claimKeyVersion = "synthetic-claim-v1";

function response(value: Uint8Array | string, contentType = "application/json") {
  const bytes = typeof value === "string" ? Buffer.from(value) : value;
  return {
    status: 200, headers: new Headers({ "Content-Type": contentType }),
    body: (async function* () { yield bytes; })(), close() { bytes.fill(0); },
  };
}

export function createSyntheticTransport(archive: () => Uint8Array, summary: typeof summaryDTO,
  { requireFixtureBearer = false } = {}): GarminTransport {
  let fixtureBearer: string | undefined;
  return async request => {
    request.signal.throwIfAborted();
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/personalapitoken-service/personal-api/personal-api-key/token" &&
        request.authorization === "ApiKey " + fixtureCredential) {
      const token = [{ alg: "RS256" }, { exp: Math.trunc(Date.now() / 1000) + 300 }, "synthetic"]
        .map(value => Buffer.from(JSON.stringify(value)).toString("base64url")).join(".");
      fixtureBearer = `Bearer ${token}`;
      return response(token, "text/plain");
    }
    if (request.method !== "GET" || (requireFixtureBearer && request.authorization !== fixtureBearer)) throw new GarminFailure("policy");
    if (url.pathname === "/activitylist-service/activities/search/activities") {
      const candidate = '{"activityId":' + id + ',"startTimeLocal":"' + target.startsLocal +
        '","startTimeGMT":"' + target.startsUtc + '","activityType":{"typeKey":"running"}}';
      return response(url.searchParams.get("start") === "0" ? "[" + candidate + "]" : "[]");
    }
    if (url.pathname === "/activity-service/activity/" + id) {
      const detail = JSON.stringify({
        activityTypeDTO: { typeKey: "running" }, metadataDTO: { isOriginal: true, manualActivity: false },
        timeZoneUnitDTO: { timeZone: sourceTimeZone },
        summaryDTO: { ...summary, startTimeLocal: target.startsLocal.replace(" ", "T") + ".000", startTimeGMT: startTimeGMT + ".000" },
      });
      return response('{"activityId":' + id + "," + detail.slice(1));
    }
    if (url.pathname === "/activity-service/activity/" + id + "/workouts") return response("[]");
    if (url.pathname === "/download-service/files/activity/" + id) return response(archive(), originalContentType);
    throw new GarminFailure("policy");
  };
}
const originalContentType = "application/x-zip-compressed";
