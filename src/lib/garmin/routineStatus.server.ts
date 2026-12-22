import { digest, change, check, requireR1, type Context } from "./routineContracts.server";
export function createStatus(
  c: Context,
  settle: (key: string, signal: AbortSignal) => Promise<boolean>,
  qualify: (id: string, signal: AbortSignal) => Promise<unknown>,
  membership?: import("./routineMembership.server").RoutineMembership,
) {
  return {
    async pause(fence: number, signal: AbortSignal) {
      return change(
        c,
        signal,
        c.now() + 5000,
        (s) => {
          requireR1(s.fence === fence);
          if (s.paused) return { state: "paused", fence: s.fence };
          s.paused = true;
          s.tombstones.push(digest(["pause", c.policy.epoch, s.fence, s.active, s.current]));
          // Keep the active slot's updateTime and fence for independent recovery.
          if (!s.active && !s.held) {
            if (s.current) s.tombstones.push(s.current);
            s.current = null;
            s.fence++;
          }
          return { state: "paused", fence: s.fence };
        },
        true,
      );
    },
    async status(ref: string | null, signal: AbortSignal) {
      const s = await c.store.read({ search: ref ?? undefined }),
        t = check(c, s, signal, Infinity, true);
      const operationRef = ref ?? s.latest,
        base = { operationRef, fence: s.fence };
      if (s.held) return { ...base, state: "review" };
      if (s.paused) return { ...base, state: "paused" };
      if (!operationRef) return { ...base, state: "idle" };
      const q = s.searches[operationRef];
      requireR1(q);
      const key = q.key ?? (!q.choices?.length ? q.existing : undefined);
      if (key) {
        const a = s.commands[key];
        if (a.quarantine) return { ...base, state: "review" };
        if (a.decision && a.decision.payload.state!=="eligible") {
          if (a.decision.payload.state==="ineligible" && membership) {
            try {
              if (await membership.reject(key,signal,a.ref)) return {...base,state:"rejected"};
            } catch { return {...base,state:"review"}; }
            return {...base,state:"pending"};
          }
          return {...base,state:"review"};
        }
        if (a.withdrawn) return { ...base, state: "withdrawn" };
        if (a.publication && !a.receipt) {
          if (t >= a.ticket.cutoff) return { ...base, state: "review" };
          try {
            await settle(key, signal);
          } catch {
            return { ...base, state: "review" };
          }
        }
        if (a.publication && membership) {
          try {
            if (!(await membership.promote(key,signal))) return { ...base, state: "pending" };
          } catch { return { ...base, state: "review" }; }
        }
        if (a.publication && (await qualify(a.workoutId, signal)))
          return { ...base, state: "completed", workoutId: a.workoutId, revision: a.publication.headRevision };
        return { ...base, state: t >= a.ticket.cutoff ? "review" : "pending" };
      }
      if (q.review || (!q.complete && t - q.through >= 30000)) return { ...base, state: "review" };
      if (q.selection) return { ...base, state: t >= q.selection.selected.deadline ? "review" : "pending" };
      if (!q.complete) return { ...base, state: "pending" };
      if (!q.choices?.length) return { ...base, state: "empty" };
      const choicesExpireAt = q.through + 60000;
      if (t >= choicesExpireAt) return { ...base, state: "expired" };
      return {
        ...base,
        state: "choose",
        choicesExpireAt,
        choices: q.choices.map((x) => ({ choiceRef: x.ref, startUtc: new Date(x.start).toISOString() })),
      };
    },
  };
}
