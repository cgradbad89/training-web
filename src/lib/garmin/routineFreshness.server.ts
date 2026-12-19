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
      function emit(version: number, until: number) {
        if ((controller.desiredSize ?? 0) <= -3) return close();
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ version, until }) + "\n"));
      }
      async function pulse(revoke = false) {
        const seq = ++sequence;
        try {
          if (done) return;
          if (revoke) emit(-1, 0);
          const start = c.now();
          const s = await c.store.read({ controlOnly: true });
          requireR1(await authorized());
          if (done || sequence !== seq) return;
          const t = check(c, s, signal, start + 5000, true);
          if (s.barrier || !(await reconcile())) {
            if (!done && !revoke) emit(-1, 0);
            return;
          }
          if (done || sequence !== seq) return;
          check(c, s, signal, start + 5000, true);
          emit(s.version, Math.min(t + 20000, c.policy.endsAt, c.policy.grantExpiry));
        } catch {
          close();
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
