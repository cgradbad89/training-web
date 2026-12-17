import { decodeQualifiedWorkoutSummary } from "./readQualifiedWorkoutSummary";
import type { QualifiedWorkoutSummary } from "./qualifiedWorkoutSummary";

export const pilotPath = "/api/garmin/workouts/runs-pilot";
export type PilotRow = Readonly<{ workoutId: string; revision: 1; summary: Required<QualifiedWorkoutSummary> }>;

export function pilotRow(input: unknown): PilotRow | null {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 3) return null;
  const { workoutId, revision, summary } = input as Record<string, unknown>;
  const s = decodeQualifiedWorkoutSummary({ summary });
  if (typeof workoutId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(workoutId) ||
      revision !== 1 || !s?.startUtc || !s.timerSeconds || !s.elapsedSeconds || !s.recordedDistanceM) return null;
  return { workoutId, revision, summary: { ...s, startUtc: s.startUtc, timerSeconds: s.timerSeconds,
    elapsedSeconds: s.elapsedSeconds, recordedDistanceM: s.recordedDistanceM } };
}

/** No browser selector, persistent cache or automatic refresh. */
export async function fetchPilot(token: string, signal: AbortSignal, request = fetch) {
  if (signal.aborted || !/^[A-Za-z0-9._~-]{1,8192}$/.test(token)) return null;
  const response = await request(pilotPath, { method: "GET", headers: { authorization: "Bearer " + token },
    cache: "no-store", redirect: "error", mode: "same-origin", credentials: "omit", signal });
  if (signal.aborted || response.status !== 200 || response.redirected ||
      !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "") ||
      !/(?:^|,)\s*no-store(?:,|$)/i.test(response.headers.get("cache-control") ?? "")) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "", bytes = 0;
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) return signal.aborted ? null : pilotRow(JSON.parse(text + decoder.decode()));
      bytes += chunk.value.byteLength;
      if (bytes > 1024) return null;
      text += decoder.decode(chunk.value, { stream: true });
    }
    return null;
  } finally { void reader.cancel().catch(() => {}); }
}
