import type { HealthMetric, HealthRead } from "@/services/healthMetrics";
import { toLocalIsoDate } from "@/utils/dates";
import {
  emptyHealthMetricsCache,
  getMissingOrStaleRanges,
  getUncoveredGaps,
  healthRetentionRange,
  healthRollingRange,
  intersectRanges,
  mergeHealthRead,
  recordRangeFailure,
  retainHealthRange,
  type CoveredRange,
  type HealthMetricsCache,
} from "./healthMetricsCache";

export interface HealthMetricsSnapshot {
  /** Null until first Health use: training-only sessions allocate no metric cache. */
  cache: HealthMetricsCache | null;
  hasLoadedRolling: boolean;
  pendingRanges: CoveredRange[];
  error: string | null;
}

type RangeLoader = (uid: string, start: string, end: string) => Promise<HealthMetric[] | HealthRead>;
interface PendingRange { range: CoveredRange; promise: Promise<void> }

/** Health-only bounded coordinator. No listeners, timers or reads on creation. */
export class HealthMetricsStore {
  private snapshot: HealthMetricsSnapshot = { cache: null, hasLoadedRolling: false, pendingRanges: [], error: null };
  private listeners = new Set<() => void>();
  private pending = new Set<PendingRange>();
  private generation = 0;
  private alive = true;
  private active = false;

  constructor(
    private uid: string,
    private loadRange: RangeLoader,
    private sessionCurrent: () => boolean,
    private reportRange?: CoveredRange
  ) {}

  /** Separate, short-lived coverage for a single report period. The ordinary
   * Health cache keeps its rolling retention and never absorbs archive days. */
  forReport(range: CoveredRange) {
    return new HealthMetricsStore(this.uid, this.loadRange, this.sessionCurrent, range);
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** Layout ownership setup also restores a retired Strict Mode generation. */
  activate(active: boolean) { this.alive = true; this.active = active; }
  setActive(active: boolean) { this.active = active; }

  // Start a new generation so an older in-flight read cannot win the race.
  // An inactive Health tab must fetch on next use, without a background read.
  healthStored = () => {
    if (!this.current(this.generation)) return;
    const previous = [...this.snapshot.cache?.coveredRanges ?? [], ...this.snapshot.pendingRanges];
    this.generation++;
    this.pending.clear();
    this.snapshot = { cache: null, hasLoadedRolling: false, pendingRanges: [], error: null };
    this.publish();
    if (this.active && this.reportRange) {
      void this.ensureRange(this.reportRange, true);
    } else if (this.active) {
      void this.ensureRange(healthRollingRange(toLocalIsoDate(new Date())), true);
      for (const range of previous) void this.ensureRange(range);
    }
  };

  retire() {
    this.alive = false;
    this.active = false;
    this.generation++;
    this.pending.clear();
    this.snapshot = { cache: null, hasLoadedRolling: false, pendingRanges: [], error: null };
    this.publish();
  }

  private current(generation: number) {
    return this.alive && this.generation === generation && this.sessionCurrent();
  }
  private publish() { for (const listener of this.listeners) listener(); }
  private update(cache: HealthMetricsCache) {
    // A midnight while a request was pending does not extend its coverage.
    const bounded = retainHealthRange(cache, this.reportRange ?? healthRetentionRange(toLocalIsoDate(new Date())));
    this.snapshot = {
      cache: bounded,
      hasLoadedRolling: this.snapshot.hasLoadedRolling || getUncoveredGaps(bounded, healthRollingRange(toLocalIsoDate(new Date()))).length === 0,
      pendingRanges: [...this.pending].map(request => request.range),
      error: [...bounded.coverage.values()].find(value => value.error)?.error ?? null,
    };
    this.publish();
  }

  /**
   * Join the intersection with existing work and query only disjoint gaps.
   * Never widen a query into an expensive superset. Concurrent responses cannot
   * overwrite each other because their authoritative intervals do not overlap.
   */
  ensureRange = (requested: CoveredRange, force = false): Promise<void> => {
    const generation = this.generation;
    if (!this.active || !this.current(generation)) return Promise.resolve();
    const bounds = this.reportRange ?? healthRetentionRange(toLocalIsoDate(new Date()));
    const range = intersectRanges(requested, bounds);
    if (!range) return Promise.resolve();
    const cache = retainHealthRange(this.snapshot.cache ?? emptyHealthMetricsCache(), bounds);
    const needed = force ? [range] : getMissingOrStaleRanges(cache, range, Date.now());
    const waiting = new Set<Promise<void>>();
    const pendingRanges = [...this.pending].map(request => request.range)
      .sort((a, b) => a.start.localeCompare(b.start));
    for (const gap of needed) {
      for (const request of this.pending) {
        if (intersectRanges(gap, request.range)) waiting.add(request.promise);
      }
      // Coverage subtraction is also useful for in-flight reservations. Only
      // the actual response can establish successful/empty coverage.
      const reservations = { ...cache, coveredRanges: pendingRanges };
      for (const missing of getUncoveredGaps(reservations, gap)) {
        const request = this.startRange(missing, generation);
        waiting.add(request.promise);
      }
    }
    this.update(this.snapshot.cache ?? cache);
    if (waiting.size === 1) return [...waiting][0];
    return Promise.all(waiting).then(() => undefined);
  };

  private startRange(range: CoveredRange, generation: number): PendingRange {
    const request = { range, promise: null as unknown as Promise<void> };
    request.promise = (async () => {
      try {
        const docs = await Promise.resolve().then(() =>
          this.active && this.current(generation)
            ? this.loadRange(this.uid, range.start, range.end)
            : null
        );
        if (!docs) return;
        if (!this.current(generation)) return;
        this.update(mergeHealthRead(
          this.snapshot.cache ?? emptyHealthMetricsCache(), range,
          Array.isArray(docs) ? { metrics: docs, garminStatus: "not_applicable" } : docs
        ));
      } catch (error) {
        if (!this.current(generation)) return;
        const message = error instanceof Error ? error.message : String(error);
        this.update(recordRangeFailure(this.snapshot.cache ?? emptyHealthMetricsCache(), range, message));
        console.error("[health metrics range]", error);
      } finally {
        // Retired results cannot remove a replay/replacement request or metadata.
        if (this.current(generation) && this.pending.delete(request)) {
          this.update(this.snapshot.cache ?? emptyHealthMetricsCache());
        }
      }
    })();
    this.pending.add(request);
    return request;
  }
}
