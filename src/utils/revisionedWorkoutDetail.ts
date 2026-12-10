import type { DetailIdentity, DetailOutcome, DetailParent, WorkoutDetailReader } from "@/types/workoutDetail";
import { publishedDetailIdentity, sameWorkoutDetail } from "./workoutAnalysisRevision";

type Result = DetailOutcome & { identity: DetailIdentity };
const DEFAULT_RECORD_BUDGET = 25_000;
const MAX_CACHED_GENERATIONS = 6;

/** One instance per authorized UID. Epoch changes retire previous reads even
 * when the same owner signs in again. Only full, exact generations are reused. */
export function createRevisionedWorkoutDetailReader(
  reader: WorkoutDetailReader,
  currentParent: (workoutId: string) => DetailParent | undefined,
  sessionEpoch: () => number,
): WorkoutDetailReader {
  const cache = new Map<string, Extract<Result, { status: "complete" }>>();
  const pending = new Map<string, Promise<Result>>();
  let cacheEpoch = sessionEpoch();

  return {
    async read(identity, options = {}) {
      const request = { ...identity };
      const epoch = sessionEpoch();
      if (epoch !== cacheEpoch) {
        cache.clear();
        pending.clear();
        cacheEpoch = epoch;
      }
      function unavailable(): Result | undefined {
        if (options.signal?.aborted) return { status: "cancelled", identity: request };
        if (sessionEpoch() !== epoch) return { status: "stale", identity: request };
        const parent = currentParent(request.workoutId);
        if (!parent) return { status: "unavailable", reason: "absent", identity: request };
        if (parent.publicationStatus === "withdrawn") return { status: "unavailable", reason: "withdrawn", identity: request };
        const active = publishedDetailIdentity(parent);
        if (!active || !sameWorkoutDetail(active, request)) return { status: "stale", identity: request };
      }
      const miss = unavailable();
      if (miss) return miss;
      const limit = options.maxRecords ?? DEFAULT_RECORD_BUDGET;
      const key = JSON.stringify([request.workoutId, request.publicationRevision, request.activeGeneration, limit]);
      const cached = cache.get(key);
      if (cached) {
        cache.delete(key);
        cache.set(key, cached);
        return structuredClone(cached);
      }

      // A cancellable request owns its acquisition signal. Requests without
      // caller signals can share exact, budget-matched work.
      const shared = options.signal === undefined;
      let work = shared ? pending.get(key) : undefined;
      if (!work) {
        work = Promise.resolve().then(() => unavailable() ?? reader.read(request, { ...options, maxRecords: limit }));
        if (shared) pending.set(key, work);
      }
      try {
        const result = await work;
        const after = unavailable();
        if (after) return after;
        if (!sameWorkoutDetail(result.identity, request)) return { status: "stale", identity: request };
        if (result.status === "complete") {
          cache.set(key, structuredClone(result));
          if (cache.size > MAX_CACHED_GENERATIONS) cache.delete(cache.keys().next().value!);
        }
        return structuredClone(result);
      } catch {
        return unavailable() ?? { status: "failed", identity: request };
      } finally {
        if (shared && pending.get(key) === work) pending.delete(key);
      }
    },
  };
}
