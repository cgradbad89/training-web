import type { Firestore } from "firebase-admin/firestore";
import { ownerRoot } from "./routineStore.server";
import { check, requireR1, supervisedTarget, type Context } from "./routineContracts.server";
export type Subscribe = (update: () => void, lost: () => void) => () => void;

// The browser learns only an owner-scoped invalidation revision. The watch
// uses the existing private database identity, never browser Firestore grants.
export function controlWatch(c: Context, db: Firestore): Subscribe {
  requireR1(
    "projectId" in db &&
      db.databaseId === c.policy.database &&
      (c.trust
        ? ((db.projectId === "malignant-metro" && db.databaseId === "training-garmin-private") ||
          (db.projectId === supervisedTarget.project && db.databaseId === supervisedTarget.database))
        : db.projectId === "demo-training" && db.databaseId === "r1-fixture"),
  );
  const path = ownerRoot(c.policy.ownerUid) + "/authority/control";
  return (changed, lost) => {
    let last = "";
    return db.doc(path).onSnapshot((row) => {
      try {
        const data = row.exists ? JSON.parse(row.get("payload")).data : { version: 0, barrier: null };
        const value = JSON.stringify([data.version, !!data.barrier, data.policyHash]);
        if (value !== last) {
          last = value;
          changed();
        }
      } catch {
        lost();
      }
    }, lost);
  };
}
export function freshness(
  c: Context,
  subscribe: Subscribe,
  authorized: () => Promise<boolean>,
  signal: AbortSignal,
  reconcile: () => Promise<boolean>,
  qualify?: import("./routineMembership.server").RoutineMembership["pulse"],
  renew?:(signal:AbortSignal)=>Promise<void>,
) {
  let cancelled = false;
  let dispose = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let done = false,
        sequence = 0;
      let detach: () => void = () => {};
      const timer = setInterval(pulse, 10000);
      const expiry = setTimeout(() => {
        if (!done) {
          emit(-2, 0);
          close();
        }
      }, 240000);
      function close() {
        if (done) return;
        done = true;
        clearInterval(timer);
        clearTimeout(expiry);
        detach();
        signal.removeEventListener("abort", close);
        if (!cancelled) controller.close();
      }
      function emit(version: number, until: number, shared?: number) {
        if ((controller.desiredSize ?? 0) <= -3) return close();
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ version, until, shared }) + "\n"));
      }
      async function pulse(revoke = false) {
        const seq = ++sequence;
        try {
          if (done) return;
          if (revoke) emit(-1, 0);
          const start = c.now();
          if (renew) await renew(AbortSignal.any([signal,AbortSignal.timeout(5000)]));
          // One consistent snapshot supplies both control and pre-lease evidence.
          // The post-commit membership and final control reads stay independent.
          const s = await c.store.read(qualify ? undefined : { controlOnly: true });
          requireR1(await authorized());
          if (done || sequence !== seq) return;
          const t = check(c, s, signal, start + 5000, true);
          const until = Math.min(t + 20000, c.policy.endsAt, c.policy.grantExpiry);
          const current = () => !done && sequence === seq && !signal.aborted && c.enabled() &&
            c.now() >= start && c.now() < start + 5000;
          let shared: number | undefined;
          if (qualify && !s.barrier && !s.active) {
            shared = await qualify(s, until, signal, current);
            if (done || sequence !== seq) return;
            const last = await c.store.read({ controlOnly: true });
            requireR1(last.version === s.version && !last.barrier && !last.active && await authorized());
          } else if (s.barrier || qualify || !(await reconcile())) {
            if (!done && sequence === seq && !revoke) emit(-1, 0);
            return;
          }
          if (done || sequence !== seq) return;
          check(c, s, signal, start + 5000, true);
          emit(s.version, until, shared);
        } catch {
          if (!qualify || sequence === seq) close();
        }
      }
      dispose = close;
      signal.addEventListener("abort", close, { once: true });
      try {
        let initial = true;
        detach = subscribe(() => {
          void pulse(!initial);
          initial = false;
        }, close);
        if (done) detach();
        if (signal.aborted) close();
      } catch {
        close();
      }
    },
    cancel() {
      cancelled = true;
      dispose();
    },
  });
  return new Response(stream, {
    headers: {
      "cache-control": "private, no-store, no-transform",
      "content-type": "application/x-ndjson",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    },
  });
}
