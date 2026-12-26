import { qualifiedWorkoutMetrics, type QualifiedWorkoutSummary } from "./qualifiedWorkoutSummary";
import { runLimits } from "./runLimits";

const route = "/api/garmin/workouts/qualified-summary";
const reference = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const capacity = 1024;
const invalid = () => Error("Qualified workout unavailable");

function whileOpen<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(invalid());
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

const positive = (value: unknown, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max;
function hasCanonicalStart(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const t = Date.parse(value);
  return Number.isSafeInteger(t) && t >= Date.UTC(2000, 0, 1) && t < Date.UTC(2100, 0, 1) && new Date(t).toISOString() === value;
}

/** Decode a private adjunct to the original workout, never a replacement or an analytics row. */
export function decodeQualifiedWorkoutSummary(input: unknown): QualifiedWorkoutSummary | null {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length !== 1 || !Object.hasOwn(input, "summary")) return null;
  const summary = (input as { summary: unknown }).summary;
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return null;
  const values = summary as Record<string, unknown>;
  const { source, sport, startUtc, recordedDistanceM, elapsedSeconds, timerSeconds } = values;
  const keys = Object.keys(values);
  if (source !== "Garmin" || sport !== "outdoor-running" || keys.length < 3 ||
      keys.some(k => k !== "source" && k !== "sport" && !qualifiedWorkoutMetrics.some(metric => metric === k))) return null;
  if ((Object.hasOwn(values, "startUtc") && !hasCanonicalStart(startUtc)) ||
      (Object.hasOwn(values, "recordedDistanceM") && !positive(recordedDistanceM, runLimits.distanceMeters)) ||
      (Object.hasOwn(values, "elapsedSeconds") && !positive(elapsedSeconds, runLimits.elapsedSeconds)) ||
      (Object.hasOwn(values, "timerSeconds") && !positive(timerSeconds, runLimits.elapsedSeconds)) ||
      (typeof elapsedSeconds === "number" && typeof timerSeconds === "number" && timerSeconds > elapsedSeconds)) return null;
  return Object.freeze({
    source, sport,
    ...(typeof startUtc === "string" ? { startUtc } : {}),
    ...(typeof recordedDistanceM === "number" ? { recordedDistanceM } : {}),
    ...(typeof elapsedSeconds === "number" ? { elapsedSeconds } : {}),
    ...(typeof timerSeconds === "number" ? { timerSeconds } : {}),
  });
}

/** Reuse from the existing Run/Workout Detail if an approved view capability enables it.
 * Invoke only for the currently displayed canonical ID; supply an AbortSignal cancelled
 * on view close, workout change or sign-out. No cache, polling, mutation or fallback. */
export async function readQualifiedWorkoutSummary(input: {
  enabled: boolean; workoutId: string; signal: AbortSignal;
  token: () => Promise<string | undefined>; request?: typeof fetch;
}): Promise<QualifiedWorkoutSummary | null> {
  const { signal, workoutId } = input;
  if (input.enabled !== true || signal.aborted || typeof workoutId !== "string" || !reference.test(workoutId)) return null;
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  try {
    const bearer = await whileOpen(input.token(), bounded);
    if (bounded.aborted || !bearer || bearer.length > 8192 || !/^[A-Za-z0-9._~-]+$/.test(bearer)) return null;
    const request = input.request ?? fetch;
    const response = await whileOpen(request(route + "?workoutId=" + workoutId, {
      method: "GET", headers: { authorization: "Bearer " + bearer }, mode: "same-origin",
      credentials: "omit", redirect: "error", cache: "no-store", signal: bounded,
    }), bounded);
    if (!response.ok || bounded.aborted || response.redirected ||
        !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") ||
        !/(?:^|,)\s*no-store(?:\s*,|$)/i.test(response.headers.get("cache-control") ?? "")) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    const reader = response.body?.getReader();
    if (!reader) return null;
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let text = "";
    let bytes = 0;
    try {
      for (;;) {
        const chunk = await whileOpen(reader.read(), bounded);
        bounded.throwIfAborted();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > capacity) throw invalid();
        text += decoder.decode(chunk.value, { stream: true });
      }
      return decodeQualifiedWorkoutSummary(JSON.parse(text + decoder.decode()));
    } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
  } catch { return null; }
}
