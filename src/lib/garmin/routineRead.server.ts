import type { KeyObject } from "node:crypto";
import { check, digest, requireR1, type Context } from "./routineContracts.server";
import { projectComplete } from "@/utils/normalizedWorkoutDetail";
import { withdraw } from "./routineWithdrawal.server";
import { visible } from "./routineVisibility.server";
import { witnessObjects, type Reader } from "./routineObjectWitness.server";
import type { RunWire } from "@/utils/effectiveRunHistory";

export function createRoutineRead(
  c: Context,
  reader: Reader,
  publicKey: KeyObject,
  clear: (id: string, start: number, end: number) => boolean,
  membership?: import("./routineMembership.server").RoutineMembership,
) {
  const read = async (
    signal: AbortSignal,
    range: { from: number; through: number; version?: number; offset: number },
    id?: string,
  ) => {
    const s = await c.store.read({ workout: id, offset: range.offset, from: range.from, through: range.through });
    check(c, s, signal, Infinity, true);
    const shared = await membership?.verify(s,signal);
    const { version, offset, from, through } = range;
    requireR1(
      !s.barrier &&
        (version === undefined || s.version === version) &&
        from < through &&
        [offset, from, through].every(Number.isSafeInteger) &&
        offset >= 0 &&
        offset <= 3200 &&
        (offset === 0 || version !== undefined),
    );
    const list = s.intervals
      ? s.intervals
          .filter(
            (x) =>
              !x.removed && !s.unsettled?.has(x.key) && (id ? x.id === id : x.start >= from && x.start < through),
          )
          .sort((a, b) => a.id.localeCompare(b.id))
          .slice(offset, offset + 20)
          .map((x) => x.id)
      : Object.keys(s.heads)
          .sort()
          .filter((k) => {
            const a = s.commands[s.heads[k]];
            requireR1(a && a.workoutId === k && a.publication);
            return (
              !a.withdrawn &&
              !a.quarantine &&
              (id ? k === id : a.publication.startMs >= from && a.publication.startMs < through)
            );
          });
    const rows: RunWire[] = [];
    const guard = async () => {
      const fresh = await c.store.read({ controlOnly: true });
      check(c, fresh, signal, Infinity, true);
      requireR1(
        !fresh.barrier &&
          fresh.version === s.version &&
          (membership !== undefined || rows.every((row) =>
            clear(row.workoutId, row.startMs, row.startMs + Math.round(row.elapsedSeconds * 1000)),
          )),
      );
    };
    for (const workoutId of s.intervals ? list : list.slice(offset, offset + 20)) {
      const a = visible(s, s.heads[workoutId], c, publicKey),
        p = a.publication!;
      if (!membership && !clear(workoutId, p.startMs, p.endMs)) {
        await withdraw(
          c,
          c.policy.ownerUid,
          { workoutId, claim: p.canonicalKey, revision: p.headRevision, generation: p.detailGeneration },
          signal,
        );
        throw Error("Overlapping history");
      }
      const { compact, manifest, detail } = await witnessObjects(
        reader,
        c.policy,
        a,
        p.binding,
        signal,
        c.now,
        guard,
      );
      requireR1(
        p.manifestHash === digest(manifest) &&
          p.detailGeneration === manifest.generation &&
          p.startMs === Date.parse(compact.startUtc) &&
          p.endMs === p.startMs + Math.round(compact.elapsedSeconds * 1000),
      );
      const { avgHeartRate, cadenceSPM, elevationGainM } = detail.sessions[0];
      rows.push({
        avgHeartRate,
        cadenceSPM,
        elevationGainM,
        ...(id
          ? {
              projection: projectComplete(detail, []),
              laps: detail.laps.map(({ lapIndex, distanceM, timerSeconds, elapsedSeconds, avgHeartRate }) => ({
                lapIndex,
                distanceM,
                timerSeconds,
                elapsedSeconds,
                avgHeartRate,
              })),
            }
          : {}),
        workoutId,
        activeGeneration: p.detailGeneration,
        publicationRevision: p.headRevision,
        startMs: p.startMs,
        timerSeconds: compact.timerSeconds,
        elapsedSeconds: compact.elapsedSeconds,
        distanceMeters: compact.recordedDistanceM,
        importedMs: Date.parse(a.revision!),
      });
    }
    await guard();
    if (membership) requireR1(shared === await membership.verify(s,signal));
    // Preserve a retired direct identity even on a cold deep link. Never fall through
    // to a native parent lookup for a withdrawn or quarantined direct UUID.
    const removed = id !== undefined && Object.hasOwn(s.heads, id) && rows.length === 0;
    return {
      version: s.version,
      ...(shared !== undefined ? { shared } : {}),
      rows,
      ...(id ? { removed } : {}),
      next: s.intervals
        ? (s.nextOffset ?? null)
        : offset + rows.length < list.length
          ? offset + rows.length
          : null,
    };
  };
  // A lease renewal checks the current legacy overlap index for every live
  // interval. An unavailable index throws, a confirmed collision retires it.
  return Object.assign(read, {
    async reconcile(signal: AbortSignal) {
      const s = await c.store.read();
      check(c, s, signal, Infinity, true);
      requireR1(s.intervals && !s.barrier);
      if (membership) {
        await membership.verify(s,signal);
        return true;
      }
      for (const row of s.intervals) {
        if (row.removed || s.unsettled?.has(row.key) || clear(row.id, row.start, row.end)) continue;
        const current = await c.store.read({ workout: row.id });
        requireR1(current.version === s.version);
        const a = visible(current, row.key, c, publicKey),
          p = a.publication!;
        await withdraw(
          c,
          c.policy.ownerUid,
          { workoutId: row.id, claim: p.canonicalKey, revision: p.headRevision, generation: p.detailGeneration },
          signal,
        );
        return false;
      }
      return (await c.store.read({ controlOnly: true })).version === s.version;
    },
  });
}
