import type { KeyObject } from "node:crypto";
import { searchPages, type DiscoveryPort } from "./routineSearch.server";
import { preparePage, readGarminDiscoveryMembership, type GarminDiscoveryBasis } from "./discovery";
import {
  change,
  digest,
  opaqueRef,
  requireR1,
  type Context,
  type Ledger,
  type Search,
} from "./routineContracts.server";
import { routineAdmissionCutoff, routineEasternDay } from "./routineManualAdmission.server";
import { issueSelection } from "./routineIssuer.server";

const day = 86400000;
export function searchBounds(at: number, cutover: number) {
  const today = routineEasternDay(at);
  const yesterday = new Date(Date.parse(today) - day).toISOString().slice(0, 10);
  let lo = at - 2 * day,
    hi = at;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (routineEasternDay(mid) < yesterday) lo = mid;
    else hi = mid;
  }
  const from = Math.max(lo === at - 2 * day && routineEasternDay(lo) === yesterday ? lo : hi, cutover);
  requireR1(from < at);
  return { from, startDate: routineEasternDay(from), endDate: today };
}
function membership(q: Search, s: Ledger, t: number) {
  const rows = readGarminDiscoveryMembership(q.job, q.pages, 4, 60, q.through, t);
  requireR1(rows && t >= q.through && t - q.through < 60000 && q.fence === s.fence);
  const options = [];
  for (const row of rows) {
    const start = Date.parse(row.startTimeGMT.replace(" ", "T") + "Z");
    const local = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(start);
    requireR1(Number.isSafeInteger(start) && local === row.startTimeLocal.replace("T", " ").slice(0, 19));
    if (start < q.from || start >= q.through) continue;
    if (row.typeKey !== "running") {
      requireR1(
        ["walking", "cycling", "strength_training", "pilates", "treadmill_running", "swimming", "yoga"].includes(
          row.typeKey,
        ),
      );
      continue;
    }
    const prior = Object.values(s.claims).find((x) => x.activityId === row.activityId);
    if (prior) {
      const priorAttempt=s.commands[prior.commandKey];
      requireR1(prior.workoutStartMs===start && (priorAttempt?.receipt || priorAttempt?.rejected));
      q.existing = prior.commandKey;
    } else options.push({ id: row.activityId, start });
  }
  return options;
}
export function createDiscovery(c: Context, port: () => DiscoveryPort, signingKey: KeyObject) {
  const p = c.policy;
  return {
    async discover(intent: string, signal: AbortSignal) {
      const at = c.now(),
        until = routineAdmissionCutoff(at, Math.min(at + 30000, p.endsAt, p.grantExpiry));
      const { from, startDate, endDate } = searchBounds(at, p.cutoverMs);
      signal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, until - at))]);
      const ref = opaqueRef();
      const operation = await change(
        c,
        signal,
        until,
        (s, t) => {
          if (s.intents[intent]) return s.intents[intent];
          const latest = s.latest && s.searches[s.latest];
          if (
            s.current &&
            !s.searches[s.current].selection &&
            s.searches[s.current].complete &&
            t - s.searches[s.current].through >= 60000
          )
            s.current = null;
          if (s.current || (latest && latest.key && s.commands[latest.key].ticket.day === endDate)) {
            return (s.intents[intent] = s.current ?? s.latest!);
          }
          const all = Object.values(s.searches);
          const days = (s.discoveryDays ??= {});
          requireR1((days[endDate] ?? 0) < 2);
          days[endDate] = (days[endDate] ?? 0) + 1;
          requireR1(
            all.filter((q) => q.through >= p.opensAt).length < 14 &&
              all.filter((q) => routineEasternDay(q.through) === endDate).length < 2,
          );
          const basis: GarminDiscoveryBasis = {
            uid: p.ownerUid,
            accountKey: p.accountLineage,
            namespace: p.namespace,
            category: "workouts",
            requestEpoch: ref,
            initialCursor: 0,
            policyVersion: digest(p),
            pageSize: 20,
            window: { startDate, endDate, overlapStart: startDate },
          };
          s.searches[ref] = {
            intent,
            ref,
            from,
            through: at,
            fence: s.fence,
            attempts: 0,
            bytes: 0,
            pages: [],
            job: {
              basis,
              jobKey: digest([
                "garmin-discover",
                basis.uid,
                basis.accountKey,
                basis.namespace,
                basis.category,
                ref,
              ]),
              requestBasis: digest(basis),
              correlationId: ref,
              revision: 0,
              cursor: 0,
              pageOrdinal: 0,
              dispositions: { processed: 0, pending: 0, retryable: 0, held: 0 },
            },
          };
          requireR1(t >= at);
          return (s.intents[intent] = s.current = s.latest = ref);
        },
        false,
        { intent },
      );
      if (operation !== ref) return operation;
      const update = (work: (q: Search, s: Ledger, t: number) => void) =>
        change(c, signal, until, (s, t) => {
          const q = s.searches[ref];
          requireR1(s.current === ref && q.fence === s.fence && !q.complete && !q.review);
          work(q, s, t);
        });
      try {
        await searchPages(
          port(),
          startDate,
          !!c.trust,
          endDate,
          signal,
          (i, cursor, bytes) =>
            update((q) => {
              requireR1(q.job.cursor === cursor && (i === 0 || i === q.pages.length + 1));
              if (bytes === undefined) requireR1(q.attempts++ === i && i <= 4);
              else {
                requireR1(q.attempts === i + 1);
                q.bytes += bytes;
              }
            }),
          c.now,
          (rows) =>
            update((q, s, t) => {
              const job = q.job,
                { requestBasis, cursor, pageOrdinal } = job;
              const { unique, pageDigest, lastStartLocal } = preparePage(job, rows);
              requireR1(unique.size === rows.length && cursor + rows.length <= 60);
              const dispositions = { processed: 0, pending: 0, retryable: 0, held: rows.length };
              q.pages.push({
                rows,
                candidates: [...unique].map(([activityId, v]) => ({
                  activityId,
                  cursor,
                  identityDigest: v.identityDigest,
                  disposition: "held",
                })),
                receipt: {
                  requestBasis,
                  cursor,
                  pageOrdinal,
                  pageKey: digest([requestBasis, cursor]),
                  pageDigest,
                  lastStartLocal,
                  returnedCount: rows.length,
                  uniqueClaimCount: unique.size,
                  nextCursor: cursor + rows.length,
                  terminal: !rows.length,
                  completeAt: t,
                  dispositions,
                },
              });
              q.job = {
                ...job,
                revision: job.revision + 1,
                lastStartLocal,
                pageOrdinal: pageOrdinal + 1,
                cursor: cursor + rows.length,
                dispositions: { ...dispositions, held: cursor + rows.length },
                ...(!rows.length ? { lastCompleteAt: t } : {}),
              };
              if (!rows.length) {
                q.choices = membership(q, s, t).map((item) => ({ ...item, ref: opaqueRef() }));
                q.complete = digest([q.job, q.pages, q.choices]);
                if (!q.choices.length) s.current = null;
              }
            }),
        );
      } catch {
        await update((q) => {
          q.review = true;
        });
      }
      return ref;
    },
    select(ref: string, signal: AbortSignal) {
      return change(c, signal, c.now() + 5000, (s, t) => {
        const q = s.current && s.searches[s.current];
        requireR1(q && !q.selection && !q.review && q.complete === digest([q.job, q.pages, q.choices]));
        const option = q.choices?.find((x) => x.ref === ref);
        requireR1(option && membership(q, s, t).some((x) => x.id === option.id && x.start === option.start));
        q.selection = issueSelection(p, signingKey, option.id, option.start, t, q.through + 60000);
        return q.selection.ref;
      });
    },
  };
}
