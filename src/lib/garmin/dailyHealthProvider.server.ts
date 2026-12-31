import { dailyHealthWindowDays, garminDailyPath, type GarminDailyQuery } from "./dailyHealthEndpoints";
import { session, type ProviderContext, type ProviderPort } from "./routineProvider.server";
import { runningVo2ScheduleEnabled } from "./runningVo2Gate";
import { GarminFailure } from "./execution";
import { requireR1 } from "./routineContracts.server";
import type { RunningSession } from "./runningVo2Schedule.server";

type Continuation = {
  query: GarminDailyQuery & { endpoint: "runningVo2" };
  exchange: ProviderPort["sendOnce"];
};

/** Keep the original token and ordinary allowlist private. Only the daily
 * port can lend a single, exact, preselected request on the same session. */
export function dailyHealthPort(c: ProviderContext, port: ProviderPort, continuation?: Continuation) {
  const path = continuation && runningVo2ScheduleEnabled() && continuation.query.endpoint === "runningVo2"
    ? garminDailyPath(continuation.query, 3) : undefined;
  const request = session(c, continuation && path ? { ...port, sendOnce: input =>
    input.url === "https://personal.connectapi.garmin.com" + path
      ? continuation.exchange(input) : port.sendOnce(input) } : port, "discovery");
  let used = false;
  const running: RunningSession | undefined = continuation && path && c.policy.accountDigest ? {
    accountDigest: c.policy.accountDigest,
    async sendOnce(input) {
      requireR1(!used && runningVo2ScheduleEnabled() && input.path === path && input.method === "GET" && input.redirect === "error" &&
        input.accept === "application/json" && input.maxBytes === 65536);
      used = true;
      const response = await request(path, input.accept, input.signal);
      if (response.status !== 204) return response;
      // The shared request validates only 200. Accept its 204 status exception
      // solely after consuming an empty body. Do not mask a stream failure.
      return { status: 204, chunks: (async function* () {
        try { yield* response.chunks; }
        catch (error) {
          if (!(error instanceof GarminFailure && error.code === "http")) throw error;
        }
      })() };
    },
  } : undefined;
  return {
    running,
    send(query: { endpoint: "token" } | (GarminDailyQuery & { endpoint: "wellnessV2" | "sleepRange" }), signal: AbortSignal) {
      if (query.endpoint === "token") return request("", "text/plain", signal);
      requireR1(query.endpoint === "wellnessV2" || query.endpoint === "sleepRange");
      return request(garminDailyPath(query, dailyHealthWindowDays), "application/json", signal);
    },
  };
}
