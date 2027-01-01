import { digest, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { durableReceipts, type ReceiptPort } from "./receiptStore.ts";
import { duration, validSlot, type Outcome, type Slot } from "./executionReceipts.ts";
import { captureBinding, type Binding } from "./receiptGate.ts";

export type Window = {
  execution: string; start: number; end: number; slot: Slot; stop: AbortSignal;
};

// Start and completion run on the observer lifetime. They never delay the
// response, retry a handler or throw through a job. No external scheduling.
export function observe(binding: Binding | null, job: Slot["job"], owner: string, source: unknown, deployed?: string) {
  if (!binding) return null;
  const { port, stop, revision, instance } = binding;
  const { scope, slot } = structuredClone({ scope: binding.scope, slot: binding.slot });
  check(scope.service === (job === "d27" ? "d27-worker" : "half-marathon-capture") &&
    scope.ownerDigest === digest(owner) && scope.sourceDigest === digest(source) &&
    (job === "d27" || revision === deployed) && slot.job === job && validSlot(slot) &&
    typeof binding.track === "function" && !stop.aborted);
  const start = Date.now();
  const active = AbortSignal.any([stop, AbortSignal.timeout(duration(job) + 5000)]);
  const scoped: ReceiptPort = {
    load(key) { active.throwIfAborted(); return port.load(key); },
    exchange(key, old, next) { active.throwIfAborted(); return port.exchange(key, old, next); },
  };
  let first = true;
  const book = durableReceipts(scope, scoped, () => {
    if (first) { first = false; return start; }
    return Date.now();
  });
  check(book);
  const record = book.finish;
  const execution = digest([scope.ownerDigest, scope.sourceDigest, scope.service, slot.scheduledAt, slot.attempt, revision, instance]);
  function track(task: Promise<unknown>) {
    const bounded = new Promise<void>(resolve => {
      const done = () => { active.removeEventListener("abort", done); resolve(); };
      if (active.aborted) done();
      else active.addEventListener("abort", done, { once: true });
      void task.then(done, done);
    });
    try { binding!.track(bounded); } catch { /* detached observation only */ }
  }
  const started = book.start(slot, revision, instance);
  track(started);
  let finished = false;
  function finish(code: number | null, project: (frame: Window) => Promise<Outcome> | Outcome) {
    if (finished) return;
    finished = true;
    try {
      const end = Date.now();
      track(started.then(async result => {
        if (result !== "recorded" || active.aborted) return;
        const outcome = await project({ execution, start, end, slot, stop: active });
        if (!active.aborted) await record(slot, revision, instance, outcome, code, end);
      }));
    } catch { /* leave the start unconfirmed */ }
  }
  return { finish, interrupt: () => finish(null, () => ({ job, interrupted: true })) };
}

type Capture = Extract<Outcome, { checkpoints: unknown }>;
type Identity = { ownerUid: string; projectId: string; bucket: string; config: { codeRevision: string; target: unknown } };

export function captureObserver(request: Request, identity: Identity) {
  try {
    if (request.method !== "GET" || new URL(request.url).search) return null;
    const { projectId, bucket, config, ownerUid } = identity;
    const observer = observe(captureBinding(request), "half-marathon", ownerUid, [projectId, bucket, config.target], config.codeRevision);
    if (!observer) return null;
    const checkpoints: Capture["checkpoints"] = [];
    return {
      checkpoint({ status, attempts, generation, createdAt }: Capture["checkpoints"][number]) {
        if (checkpoints.length <= 32) checkpoints.push({ status, attempts, generation, createdAt });
      },
      interrupt: observer.interrupt,
      end(code: number, validation: Capture["validation"]) {
        observer.finish(code, () => ({
          job: "half-marathon",
          checkpoints: checkpoints.length ? checkpoints : [{ status: "failed" }],
          validation: validation && ["off","idle","complete","incomplete","duplicate","in_progress","missed","failed"]
            .includes(validation.status) ? { status: validation.status, generation: validation.generation } : { status: "failed" },
        }));
      },
    };
  } catch { return null; }
}
