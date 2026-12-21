import { check, requireR1 } from "./routineContracts.server";
import type { RoutineRegistry } from "./routineRuntime.server";
import { resolveSupervisedMileage } from "./routineSupervisedRegistration.server";
import { qualifyRun } from "@/utils/effectiveRunHistory";
import type { HubWorkout } from "@/lib/hubTrainingWeek";

// Internal matching input only. Consumers apply their existing per-ID override
// and exclusion projections once. Neither endpoint gets an object reader,
// provider identity, raw activity, location, heart rate, or provider credentials.
export function mileageScope(r: RoutineRegistry) {
  return async (uid: string, from: number, through: number, signal: AbortSignal) => {
    const c = r.context;
    function current() {
      const flags = r.flags();
      requireR1(
        uid === c.policy.ownerUid && flags.GARMIN_R1_READ && flags.GARMIN_R1_WEB && r.current() && c.enabled(),
      );
      signal.throwIfAborted();
    }
    const rows: (HubWorkout & { endDate: Date })[] = [];
    let shared: number | undefined;
    let offset = 0,
      version: number | undefined;
    for (;;) {
      current();
      const page = await r.read(signal, { from, through, offset, version });
      requireR1(version === undefined || page.version === version);
      requireR1(!offset || shared === page.shared);
      shared = page.shared;
      version = page.version;
      for (const wire of page.rows) {
        const {
          workoutId,
          startDate,
          endDate,
          distanceMiles,
          distanceMeters,
          durationSeconds,
          avgPaceSecPerMile,
          displayType,
          activityType,
        } = qualifyRun(wire);
        rows.push({
          workoutId,
          startDate,
          endDate,
          distanceMiles,
          distanceMeters,
          durationSeconds,
          avgPaceSecPerMile,
          displayType,
          activityType,
          isRunLike: true,
        });
      }
      if (page.next === null) break;
      requireR1(page.next === offset + 20 && page.next <= 3200);
      offset = page.next;
    }
    return {
      rows,
      async verify() {
        current();
        const control = await c.store.read({ controlOnly: true });
        check(c, control, signal, Infinity, true);
        requireR1(!control.barrier && version === control.version);
        if (r.membership) requireR1((await r.membership.inventory.view()).history === shared);
        current();
      },
    };
  };
}
export type MileageScope = (
  uid: string,
  from: number,
  through: number,
  signal: AbortSignal,
) => Promise<Awaited<ReturnType<ReturnType<typeof mileageScope>>> | undefined>;
import { routeOwnerRegistration } from "./routineOwnerRegistration.server";
export const registeredMileage: MileageScope = async (uid, from, through, signal) => {
  const selected = routeOwnerRegistration();
  if (!selected) return resolveSupervisedMileage(uid, from, through, signal);
  const registry = await selected(signal);
  requireR1(registry?.membership);
  return mileageScope(registry)(uid,from,through,signal);
};
export function includeMileage(native: HubWorkout[], direct: HubWorkout[], limit: number) {
  const rows = [...native, ...direct];
  requireR1(rows.length <= limit && new Set(rows.map((w) => w.workoutId)).size === rows.length);
  // Different devices may assign different IDs to the same time interval.
  // Fail the projection on ambiguity, without changing either source record.
  if (direct.length) {
    const interval = (row: HubWorkout & { endDate?: Date }) => {
      const start = row.startDate?.getTime(), end = row.endDate?.getTime();
      requireR1(end !== undefined && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > 0 && start < end);
      return { start, end };
    };
    const ordered = direct.map(interval).sort((a, b) => a.start - b.start);
    for (let i = 1; i < ordered.length; i++) requireR1(ordered[i - 1].end <= ordered[i].start);
    const legacy = native.map(interval).sort((a, b) => a.start - b.start);
    let i = 0;
    for (const row of legacy) {
      while (i < ordered.length && ordered[i].end <= row.start) i++;
      requireR1(i === ordered.length || row.end <= ordered[i].start);
    }
  }
  return rows.sort((a, b) => +b.startDate - +a.startDate || a.workoutId.localeCompare(b.workoutId));
}
