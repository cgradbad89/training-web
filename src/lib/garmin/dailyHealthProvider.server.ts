import { dailyHealthWindowDays, garminDailyPath, type GarminDailyQuery } from "./dailyHealthEndpoints";
import { session, type ProviderContext, type ProviderPort } from "./routineProvider.server";

/**
 * Daily health reuses the discovery credential, limited to two range endpoints.
 * It is separate from routineProvider because the supervised image has a fixed file list.
 */
export function dailyHealthPort(c: ProviderContext, port: ProviderPort) {
  const request = session(c, port, "discovery");
  return {
    send(query: { endpoint: "token" } | (GarminDailyQuery & { endpoint: "wellnessV2" | "sleepRange" }), signal: AbortSignal) {
      if (query.endpoint === "token") return request("", "text/plain", signal);
      return request(garminDailyPath(query, dailyHealthWindowDays), "application/json", signal);
    },
  };
}
