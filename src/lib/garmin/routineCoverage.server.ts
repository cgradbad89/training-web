import type { KeyObject } from "node:crypto";
import { scanDirectLegacyOverlap } from "./directCutoverGuard.server";
import {
  check,
  digest,
  exact,
  requireR1,
  type Context,
  type Coverage,
  type Signed,
} from "./routineContracts.server";
import { seal, verifySeal } from "./routineIssuer.server";
import type { RoutineDispatchPin } from "./routineManualComposition.server";

export type Partition = {
  partition: string;
  snapshot: string;
  fenceRevision: string;
  retirementDigest: string;
  committedThrough: number;
  reconciledThrough: number;
  complete: boolean;
  rows: readonly { id: string; start: number; end: number }[];
};
export function coverageIssuer(c: Context, key: KeyObject, snapshot: () => Promise<Partition>) {
  return async (pin: RoutineDispatchPin, end: number, signal: AbortSignal): Promise<Signed<Coverage>> => {
    const history = await snapshot();
    const s = await c.store.read(),
      at = check(c, s, signal, pin.deadline);
    const {
      partition,
      snapshot: version,
      fenceRevision,
      retirementDigest,
      committedThrough,
      reconciledThrough,
      rows,
    } = history;
    const start = pin.ticket.workoutStartMs;
    requireR1(
      history.complete === true &&
        start >= c.policy.cutoverMs &&
        end > start &&
        end <= reconciledThrough &&
        reconciledThrough <= committedThrough &&
        committedThrough <= at &&
        s.fence === pin.ticket.fence &&
        s.active === pin.ticket.commandKey &&
        rows.length <= 3200,
    );
    const all = [...rows];
    if (s.intervals)
      for (const item of s.intervals) {
        if (!item.removed) all.push({ id: item.id, start: item.start, end: item.end });
      }
    else
      for (const id of Object.keys(s.heads)) {
        const a = s.commands[s.heads[id]];
        if (a.withdrawn || a.quarantine) continue;
        requireR1(a.publication && a.receipt);
        all.push({ id, start: a.publication.startMs, end: a.publication.endMs });
      }
    requireR1(
      new Set(all.map((x) => x.id)).size === all.length &&
        all.every(
          (x) =>
            x.id && Number.isSafeInteger(x.start) && Number.isSafeInteger(x.end) && x.start > 0 && x.end > x.start,
        ),
    );
    const eligible = all
      .filter((x) => x.start < end)
      .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
    const result = await scanDirectLegacyOverlap(
      {
        partition,
        snapshot: version,
        start,
        end,
        deadline: pin.deadline,
        now: c.now,
        async page({ after, limit }) {
          const offset = Number(after),
            next = offset + limit,
            exhausted = next >= eligible.length;
          return {
            partition,
            snapshot: version,
            rows: eligible.slice(offset, next),
            exhausted,
            next: exhausted ? null : String(next),
          };
        },
      },
      signal,
    );
    requireR1(result.matches === 0);
    return seal<Coverage>(
      "coverage",
      {
        cutoverMs: c.policy.cutoverMs,
        fromMs: start,
        throughMs: end,
        partition,
        snapshot: version,
        fenceRevision,
        retirementDigest,
        reconciledThrough,
        committedThrough,
        scannedPages: result.scannedPages,
        exhausted: true,
        matches: 0,
        complete: true,
        issuedMs: at,
        expiresMs: pin.deadline,
        basisHash: digest([pin, end, s.version]),
      },
      key,
    );
  };
}
export function verifyCoverage(
  c: Context,
  signed: Signed<Coverage>,
  key: KeyObject,
  pin: RoutineDispatchPin,
  end: number,
  version: number,
) {
  const e = verifySeal(signed, "coverage", key),
    now = c.now();
  exact(
    e,
    "cutoverMs fromMs throughMs partition snapshot fenceRevision retirementDigest reconciledThrough committedThrough scannedPages exhausted matches complete issuedMs expiresMs basisHash",
  );
  requireR1(
    e.basisHash === digest([pin, end, version]) &&
      e.cutoverMs === c.policy.cutoverMs &&
      e.fromMs >= e.cutoverMs &&
      e.fromMs === pin.ticket.workoutStartMs &&
      e.throughMs === end &&
      end > e.fromMs &&
      end - e.fromMs <= 21600000 &&
      e.committedThrough >= e.reconciledThrough &&
      e.reconciledThrough >= end &&
      e.committedThrough <= e.issuedMs &&
      e.issuedMs <= now &&
      e.issuedMs >= pin.ticket.acceptedAt &&
      e.expiresMs === pin.deadline &&
      now < pin.deadline &&
      e.complete === true &&
      e.exhausted === true &&
      e.matches === 0 &&
      e.scannedPages >= 1 &&
      e.scannedPages <= 32 &&
      [e.committedThrough, e.reconciledThrough, e.issuedMs, e.scannedPages, end].every(Number.isSafeInteger) &&
      [e.partition, e.snapshot, e.fenceRevision].every((x) => typeof x === "string" && x.length > 0) &&
      /^[a-f0-9]{64}$/.test(e.retirementDigest),
  );
  return e;
}
