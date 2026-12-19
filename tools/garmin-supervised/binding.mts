import {
  digest,
  requireR1,
  supervisedTarget,
  type Context,
} from "../../src/lib/garmin/routineContracts.server.ts";
import { firstRoutineManualLimits } from "../../src/lib/garmin/routineManualAdmission.server.ts";
import { verifyDeployment } from "../../src/lib/garmin/routineDeployment.server.ts";
import type { RoutineRegistry } from "../../src/lib/garmin/routineRuntime.server.ts";
import type { Partition } from "../../src/lib/garmin/routineCoverage.server.ts";
import type { workoutWriteBarrier } from "../../src/services/workoutWriteBarrier.server.ts";
import type { ManualActivityInput } from "../../src/utils/manualActivity.ts";
import { createPublicKey, type KeyObject } from "node:crypto";
import {
  issueCommand,
  authorize,
} from "../garmin-private-worker/routineCommand.mts";
import { routineClient } from "../garmin-private-worker/routineStartup.mts";
import { check } from "../../src/lib/garmin/routineContracts.server.ts";
import { verifySeal } from "../../src/lib/garmin/routineIssuer.server.ts";
import type { Signed } from "../../src/lib/garmin/routineContracts.server.ts";

export function completedRun(
  input: Readonly<{
    activityId: string;
    start: number;
    end: number;
    opensAt: number;
    ownerUid: string;
    accountLineage: string;
  }>,
  evidenceKey: KeyObject,
) {
  const { activityId, start, end, opensAt, ownerUid, accountLineage } = input;
  const reported = Date.parse("2026-12-19T14:19:38Z");
  const endsAt = opensAt + 45 * 60000;
  requireR1(
    evidenceKey.type === "public" &&
      evidenceKey.asymmetricKeyType === "ed25519" &&
      /^[1-9][0-9]{0,18}$/.test(activityId) &&
      BigInt(activityId) <= BigInt("9223372036854775807") &&
      [ownerUid, accountLineage].every((v) =>
        /^[A-Za-z0-9_-]{1,128}$/.test(v),
      ) &&
      [start, end, opensAt, endsAt].every(Number.isSafeInteger) &&
      start >= Date.parse("2026-12-19T05:00:00Z") &&
      start < end &&
      end <= reported &&
      end - start <= 21600000 &&
      opensAt > reported &&
      endsAt <=
        Math.min(start + 48 * 3600000, Date.parse("2026-12-21T05:00:00Z")),
  );
  const windowPin = Object.freeze({
    cutoverMs: start,
    protectedUntil: end,
    opensAt,
    endsAt,
    ownerUid,
    accountLineage,
    targetHash: digest([ownerUid, accountLineage, activityId, start, end]),
    evidenceKey: digest(
      evidenceKey.export({ type: "spki", format: "der" }).toString("hex"),
    ),
    epoch: "gar-r1-03-completed-20261219",
  });
  const { requestsPerImport, bytesPerImport } = firstRoutineManualLimits;
  const limits = Object.freeze({
    ...firstRoutineManualLimits,
    imports: 1,
    requests: requestsPerImport,
    bytes: bytesPerImport,
    epochMs: windowPin.endsAt - windowPin.opensAt,
  });
  function pinned(p: Context["policy"]) {
    requireR1(
      p.database === supervisedTarget.database &&
        p.bucket === supervisedTarget.bucket &&
        p.prefix === supervisedTarget.prefix &&
        p.ownerUid === ownerUid &&
        p.accountLineage === accountLineage &&
        p.epoch === windowPin.epoch &&
        p.cutoverMs === windowPin.cutoverMs &&
        p.opensAt === windowPin.opensAt &&
        p.endsAt === windowPin.endsAt &&
        p.grantExpiry === p.endsAt &&
        digest(p.limits) === digest(limits) &&
        Object.isFrozen(p) &&
        Object.isFrozen(p.limits),
    );
  }

  type Clock = { seconds: number; nanoseconds: number };
  function millis(v: Clock, round: (x: number) => number) {
    requireR1(
      v &&
        Number.isSafeInteger(v.seconds) &&
        Number.isInteger(v.nanoseconds) &&
        v.nanoseconds >= 0 &&
        v.nanoseconds < 1e9,
    );
    const t = v.seconds * 1000 + round(v.nanoseconds / 1e6);
    requireR1(Number.isSafeInteger(t) && t > 0);
    return t;
  }
  type Db = {
    projectId: string;
    databaseId: string;
    collection(path: string): {
      select(...fields: string[]): {
        limit(n: number): {
          get(): Promise<{
            readTime: Clock;
            docs: readonly { id: string; get(k: string): Clock }[];
          }>;
        };
      };
    };
  };
  // Supplied only by the trusted control plane after verifying active release,
  // legacy queues and privileged writer exclusion. Never accept request data here.
  type Proof = {
    ownerUid: string;
    targetHash: string;
    checkedAt: number;
    expiresAt: number;
    sourcesIsolated: true;
    queuesDrained: true;
    writersGuarded: true;
    claimsClear: true;
    revision: string;
    reconciledThrough: number;
    retirementDigest: string;
  };
  function legacySnapshot(
    db: Db,
    owner: string,
    observe: () => Promise<Signed<Proof>>,
    now: () => number,
  ) {
    requireR1(
      db.projectId === "malignant-metro" &&
        db.databaseId === "(default)" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(owner),
    );
    const partition = "users/" + owner + "/healthWorkouts";
    return async (): Promise<Partition> => {
      const verified = async () => {
        const x = verifySeal(
          await observe(),
          "completed-run-writers",
          evidenceKey,
        );
        requireR1(
          owner === ownerUid &&
            x.ownerUid === ownerUid &&
            x.targetHash === windowPin.targetHash &&
            x.sourcesIsolated === true &&
            x.queuesDrained === true &&
            x.writersGuarded === true &&
            x.claimsClear === true &&
            [x.checkedAt, x.expiresAt].every(Number.isSafeInteger) &&
            x.checkedAt >= x.reconciledThrough &&
            now() - x.reconciledThrough <= 30000 &&
            x.checkedAt <= now() &&
            now() < x.expiresAt &&
            x.expiresAt - x.checkedAt <= 30000,
        );
        return x;
      };
      const before = Object.freeze({ ...(await verified()) });
      requireR1(
        before.ownerUid === owner &&
          !!before.revision &&
          /^[a-f0-9]{64}$/.test(before.retirementDigest) &&
          Number.isSafeInteger(before.reconciledThrough) &&
          before.reconciledThrough >= windowPin.opensAt &&
          before.reconciledThrough <= now(),
      );
      const q = await db
        .collection(partition)
        .select("startDate", "endDate")
        .limit(3201)
        .get();
      const committedThrough = millis(q.readTime, Math.floor);
      requireR1(
        q.docs.length <= 3200 &&
          committedThrough >= before.reconciledThrough &&
          committedThrough <= now() &&
          digest(before) === digest(await verified()),
      );
      const rows = q.docs.map((d) => {
        const start = millis(d.get("startDate"), Math.floor),
          end = millis(d.get("endDate"), Math.ceil);
        requireR1(
          d.id &&
            start < end &&
            (end <= windowPin.cutoverMs || start >= windowPin.protectedUntil),
        );
        return { id: d.id, start, end };
      });
      return {
        partition,
        snapshot: digest([
          partition,
          q.readTime.seconds,
          q.readTime.nanoseconds,
          rows,
        ]),
        complete: true,
        rows,
        committedThrough,
        reconciledThrough: before.reconciledThrough,
        fenceRevision: before.revision,
        retirementDigest: before.retirementDigest,
      };
    };
  }

  // Wrap composeRoutine before registration. Wire the same snapshot to coverageIssuer
  // for command and publication. The existing ledger owns atomic reservation and CAS.
  function supervise(
    r: RoutineRegistry,
    snapshot: () => Promise<Partition>,
    intent: string,
  ): RoutineRegistry {
    const c = r.context;
    requireR1(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        intent,
      ),
    );
    const gate = () => {
      pinned(c.policy);
      const d = verifyDeployment(
        c,
        r.authority.deployment,
        r.authority.keys,
        r.authority.identify(),
      );
      requireR1(
        Object.values(r.authority.keys).every((k) => !evidenceKey.equals(k)) &&
          d.mode === "production" &&
          d.region === "us-east1" &&
          d.service === "r1-supervised" &&
          d.configHash === digest([windowPin, intent]) &&
          r.current() &&
          c.now() >= windowPin.opensAt &&
          c.now() < windowPin.endsAt,
      );
    };
    const ready = async (signal: AbortSignal) => {
      signal.throwIfAborted();
      gate();
      const h = await snapshot();
      signal.throwIfAborted();
      gate();
      requireR1(
        h.complete &&
          h.partition === "users/" + c.policy.ownerUid + "/healthWorkouts" &&
          h.reconciledThrough >= windowPin.opensAt,
      );
    };
    return {
      ...r,
      read: Object.assign(
        (...args: Parameters<RoutineRegistry["read"]>) =>
          guardedRead(() => r.read(...args), snapshot),
        {
          reconcile: (signal: AbortSignal) =>
            guardedRead(() => r.read.reconcile(signal), snapshot),
        },
      ),
      search: {
        ...r.search,
        async discover(_, signal) {
          await ready(signal);
          return r.search.discover(intent, signal);
        },
      },
      async execute(selected, signal) {
        await ready(signal);
        const s = await c.store.read(),
          q = s.current && s.searches[s.current];
        requireR1(
          q &&
            s.intents[intent] === s.current &&
            q.choices?.length === 1 &&
            q.choices[0].id === selected.activityId &&
            q.choices[0].start === selected.workoutStartMs &&
            selected.activityId === activityId &&
            selected.workoutStartMs === start,
        );
        gate();
        return r.execute(selected, signal);
      },
    };
  }

  // Install at the guarded manual route only. Its underlying transaction must
  // still compare the exact revision checked here and use the same localStart.

  type ManualBarrier = ReturnType<typeof workoutWriteBarrier>;
  function outside(start: number, end: number) {
    requireR1(
      Number.isSafeInteger(start) &&
        Number.isSafeInteger(end) &&
        start > 0 &&
        start < end &&
        (end <= windowPin.cutoverMs || start >= windowPin.protectedUntil),
    );
  }
  function supervisedManual(
    owner: string,
    barrier: ManualBarrier,
    localStart: (x: ManualActivityInput, zone: string) => Date,
    readCurrent: (
      id: string,
    ) => Promise<{ revision: string; start: Clock; end: Clock }>,
  ): ManualBarrier {
    return async (uid, request, signal, read, commit) => {
      signal.throwIfAborted();
      const cmd = request as {
        action: string;
        workoutId: string;
        expectedRevision: string;
        input: ManualActivityInput;
      };
      requireR1(
        uid === owner &&
          owner === ownerUid &&
          ["create", "edit", "delete"].includes(cmd.action) &&
          /^manual_[a-f0-9-]{36}$/i.test(cmd.workoutId),
      );
      const stable = structuredClone(cmd);
      if (stable.action !== "delete") {
        const start = localStart(stable.input, "America/New_York").getTime();
        outside(start, start + stable.input.durationSeconds * 1000);
      }
      if (stable.action !== "create") {
        const row = await readCurrent(stable.workoutId);
        requireR1(!!row.revision && row.revision === stable.expectedRevision);
        outside(millis(row.start, Math.floor), millis(row.end, Math.ceil));
      }
      signal.throwIfAborted();
      requireR1(digest(stable) === digest(request));
      return barrier(uid, stable, signal, read, commit);
    };
  }

  // For the private dispatcher only. The signer and the external coverage and
  // grant authorities must never be supplied by an HTTP request or the worker.
  function supervisedDispatch(
    ports: Parameters<typeof routineClient>[0],
    intent: string,
    signer: KeyObject,
    cover: Parameters<typeof issueCommand>[4],
    grants: Parameters<typeof issueCommand>[5],
    token: Parameters<typeof routineClient>[1],
    sendOnce: Parameters<typeof routineClient>[2],
    snapshot: () => Promise<Partition>,
  ) {
    const { context: c, keys, deployment, identify } = ports;
    requireR1(
      signer.type === "private" &&
        createPublicKey(signer).equals(keys.dispatch),
    );
    const verify = () => {
      pinned(c.policy);
      const d = verifyDeployment(c, deployment, keys, identify());
      requireR1(
        Object.values(keys).every((k) => !evidenceKey.equals(k)) &&
          d.mode === "production" &&
          d.service === "r1-supervised" &&
          d.region === "us-east1" &&
          d.configHash === digest([windowPin, intent]),
      );
    };
    return async (
      pin: Parameters<typeof issueCommand>[1],
      signal: AbortSignal,
    ) => {
      verify();
      const t = pin.ticket;
      requireR1(
        t.workoutStartMs === start &&
          t.activityId === activityId &&
          t.acceptedAt >= windowPin.opensAt &&
          pin.deadline <= windowPin.endsAt &&
          pin.deadline <= t.acceptedAt + limits.cutoffMs,
      );
      const invocation = await issueCommand(
        c,
        pin,
        signal,
        signer,
        cover,
        grants,
      );
      const command = invocation.command.payload;
      requireR1(
        command.intent === intent &&
          command.evidence.payload.throughMs >= end &&
          command.evidence.payload.throughMs <= start + 21600000,
      );
      const transmit = routineClient(ports, token, async (request) => {
        const latest = await snapshot();
        requireR1(
          latest.complete &&
            latest.fenceRevision === command.evidence.payload.fenceRevision &&
            latest.partition === command.evidence.payload.partition &&
            latest.retirementDigest ===
              command.evidence.payload.retirementDigest &&
            latest.reconciledThrough >= command.evidence.payload.throughMs,
        );
        for (const r of latest.rows) outside(r.start, r.end);
        const state = await c.store.read();
        check(c, state, signal, pin.deadline);
        const a = authorize(c, state, invocation, keys);
        requireR1(!a.started && !a.receipt && !a.quarantine);
        verify();
        return sendOnce(request);
      });
      await transmit(invocation, signal);
    };
  }

  // Use around wired history, detail and mileage reads. An inconclusive read
  // holds the result without calling withdrawal or making any default-store write.
  async function guardedRead<T>(
    read: () => Promise<T>,
    inventory: () => Promise<Partition>,
  ) {
    const sample = async () => {
      const h = await inventory();
      requireR1(
        h.complete &&
          h.partition === "users/" + ownerUid + "/healthWorkouts" &&
          h.rows.length <= 3200 &&
          h.fenceRevision &&
          h.snapshot,
      );
      for (const r of h.rows) outside(r.start, r.end);
      return h.fenceRevision;
    };
    const revision = await sample();
    const result = await read();
    requireR1((await sample()) === revision);
    return result;
  }
  // Worker-side exact coverage must match the approved elapsed interval.
  function exactCoverage(
    issue: Parameters<typeof issueCommand>[4],
  ): Parameters<typeof issueCommand>[4] {
    return (pin, through, signal) => {
      requireR1(
        pin.ticket.ownerUid === ownerUid &&
          pin.ticket.activityId === activityId &&
          pin.ticket.workoutStartMs === start &&
          through === end,
      );
      return issue(pin, through, signal);
    };
  }
  return Object.freeze({
    exactCoverage,
    windowPin,
    limits,
    pinned,
    legacySnapshot,
    supervise,
    supervisedManual,
    supervisedDispatch,
    guardedRead,
  });
}
