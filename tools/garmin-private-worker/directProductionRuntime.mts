import { createOrdinaryOutdoorFitDecoder } from "./ordinaryFitDecode.mts";
import { createHash } from "node:crypto";
import {
  activityId,
  readActivityDetail,
  readAssociatedWorkouts,
  readToken,
} from "../../src/lib/garmin/providerResponses";
import {
  change,
  check,
  digest,
  requireR1,
  type Context,
  type Release,
  type Signed,
  type Attempt,
  type Ledger,
  type Coverage,
} from "../../src/lib/garmin/routineContracts.server";
import { verifyCoverage, type coverageIssuer } from "../../src/lib/garmin/routineCoverage.server";
import { directPrivateStageTarget } from "../../src/lib/garmin/directPrivateExecution.server";
import type { DirectExecutionPin } from "../../src/lib/garmin/directCutoverGuard.server";
import type { GarminNormalizedResult } from "../../src/lib/garmin/stagingCodec";
import { acquisitionStepCaps } from "./acquisitionEvidence.mts";
import { encodeCompactWorkout } from "./compactWorkoutEnvelope.mts";
import { verifyDeployment, type Keys } from "./routineDeployment.mts";
import { authorize, type Invocation } from "./routineCommand.mts";

type Step = "token" | "detail" | "associated" | "fit";
export type Caller = {
  issuer: string;
  subject: string;
  audience: string;
  email: string;
  verified: boolean;
  expires: number;
};
export type Acquirer = {
  principal: "fixture-import" | "production-import";
  accountLineage: string;
  send(
    step: Step,
    id: string,
    signal: AbortSignal,
  ): Promise<{ status: number; chunks: AsyncIterable<Uint8Array> }>;
  decode?(bytes: Buffer, signal: AbortSignal): Promise<GarminNormalizedResult>;
};
export type Prepared = {
  pin: DirectExecutionPin;
  compact: Buffer;
  fit: GarminNormalizedResult;
  exact: Signed<Coverage>;
  binding: string;
};
export type GuardedEffect = <T>(apply: (a: Attempt, now: number, rows: Ledger) => T) => Promise<T>;
type Ports = {
  context: Context;
  keys: Keys;
  deployment: Signed<Release>;
  identify(): Release;
  fresh(): Acquirer;
  reserved?: (a: Attempt) => Promise<void>;
  cover: ReturnType<typeof coverageIssuer>;
  publish(input: Invocation, result: Prepared, signal: AbortSignal, effect: GuardedEffect): Promise<void>;
};
function corroborate(fit: GarminNormalizedResult, start: number, end: number) {
  let previous = start - 1;
  const rows = fit.detail.records;
  requireR1(rows.length >= 2 && rows[0].tMs <= start + 30000 && rows[rows.length - 1].tMs >= end - 30000);
  for (const row of rows) {
    requireR1(
      row.tMs >= start &&
        row.tMs <= end &&
        row.tMs > previous &&
        row.tMs - previous <= 30001 &&
        row.latDeg !== undefined &&
        row.lonDeg !== undefined &&
        Math.abs(row.latDeg) <= 90 &&
        Math.abs(row.lonDeg) <= 180,
    );
    previous = row.tMs;
  }
  requireR1(rows.some((r) => r.latDeg !== rows[0].latDeg || r.lonDeg !== rows[0].lonDeg));
}
// No deployment, invoker or transport defaults. A release trust pin is mandatory outside generated fixtures.
export function initializeDirectProductionRuntime(ports: Ports) {
  const { context: c, keys, deployment } = ports;
  const boot = () => verifyDeployment(c, deployment, keys, ports.identify());
  boot();
  return async (envelope: Invocation, caller: Caller, signal: AbortSignal) => {
    const input = structuredClone(envelope);
    const cmd = input.command.payload,
      pin = cmd.admission,
      deadline = cmd.deadlineMs;
    function live() {
      const release = boot();
      requireR1(
        caller.verified === true &&
          caller.email === release.invokerPrincipal &&
          caller.issuer === release.issuer &&
          caller.subject === release.subject &&
          caller.audience === release.audience &&
          caller.expires >= deadline &&
          Number.isSafeInteger(caller.expires) &&
          c.now() < deadline,
      );
      signal.throwIfAborted();
    }
    live();
    const remaining = deadline - c.now();
    requireR1(Number.isSafeInteger(remaining) && remaining > 0 && remaining <= 30000);
    signal = AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
    const rows = await c.store.read();
    check(c, rows, signal, deadline);
    const attempt = authorize(c, rows, input, keys);
    await ports.reserved?.(attempt);
    const effect: GuardedEffect = (work) =>
      change(
        {
          ...c,
          enabled: () => {
            live();
            return true;
          },
        },
        signal,
        deadline,
        (s, now) => {
          const a = authorize(c, s, input, keys);
          return work(a, now, s);
        },
      );
    await effect((a) => {
      requireR1(!a.started);
      a.started = true;
    });
    const port = ports.fresh();
    requireR1(port.principal === boot().mode + "-import" && port.accountLineage === c.policy.accountLineage);
    const id = activityId(pin.ticket.activityId),
      start = pin.ticket.workoutStartMs;
    async function acquire(step: Step, ordinal: number) {
      await effect((a) => {
        requireR1(a.steps.length === ordinal && !a.steps.includes(step));
        a.steps.push(step);
      });
      if (ports.reserved) await ports.reserved(attempt);
      live();
      const response = await port.send(step, id, signal);
      const parts: Buffer[] = [];
      let length = 0;
      for await (const chunk of response.chunks) {
        length += chunk.length;
        const cumulative = await effect((a) => (a.bytes += chunk.length));
        requireR1(cumulative <= pin.ticket.maxBytes && chunk.length > 0 && length <= acquisitionStepCaps[step]);
        parts.push(Buffer.from(chunk));
      }
      const used = await effect((a) => a.bytes);
      requireR1(response.status === 200 && used <= pin.ticket.maxBytes);
      return Buffer.concat(parts);
    }
    const token = await acquire("token", 0);
    try {
      requireR1(readToken(token, c.now()).expiresAt >= deadline);
    } finally {
      token.fill(0);
    }
    const detail = readActivityDetail(await acquire("detail", 1), id);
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
    requireR1(
      detail.typeKey === "running" &&
        detail.timeZone === "America/New_York" &&
        detail.manualActivity === false &&
        detail.isOriginal === true &&
        detail.startTimeLocal.slice(0, 19).replace("T", " ") === local &&
        Date.parse(detail.startTimeGMT + "Z") === start &&
        !readAssociatedWorkouts(await acquire("associated", 2)).length,
    );
    const bytes = await acquire("fit", 3);
    try {
      const hash = createHash("sha256").update(bytes).digest("hex");
      requireR1(!c.trust || !port.decode);
      const fit = port.decode
        ? await port.decode(bytes, signal)
        : await createOrdinaryOutdoorFitDecoder({ activityId: id, utcStartMs: start, cutoff: deadline })({
            original: { activityId: id, contentType: "application/x-zip-compressed", bytes },
            detail,
            associated: [],
            signal,
            source: {
              activityId: id,
              utcStartMs: start,
              environment: "outdoor",
              manual: false,
              structured: false,
            },
          });
      requireR1(fit.status === "normalized");
      live();
      requireR1(fit.evidence.archiveSha256 === hash && fit.evidence.archiveBytes === bytes.length);
      const compact = encodeCompactWorkout(
        { workoutId: id, startMs: start },
        { workoutId: id, manual: false, structured: false, environment: "outdoor" },
        fit,
      );
      const session = fit.detail.sessions[0],
        end = start + Math.round(session.elapsedSeconds * 1000);
      requireR1(
        end <= cmd.evidence.payload.throughMs &&
          detail.summaryDTO.elapsedDuration === session.elapsedSeconds &&
          detail.summaryDTO.duration === session.timerSeconds &&
          detail.summaryDTO.distance === session.recordedDistanceM,
      );
      corroborate(fit, start, end);
      const exact = await ports.cover(pin, end, signal);
      const evidence = verifyCoverage(c, exact, keys.coverage, pin, end, rows.version);
      const { partition, snapshot, retirementDigest, committedThrough, reconciledThrough } = evidence;
      requireR1(
        evidence.fenceRevision === cmd.evidence.payload.fenceRevision &&
          retirementDigest === cmd.evidence.payload.retirementDigest,
      );
      const finalPin = {
        command: cmd.selected,
        start,
        end,
        deadline,
        partition,
        snapshot,
        retirementDigest,
        committedThrough,
        reconciledThrough,
        evidenceDigest: digest(exact),
      };
      const { binding } = directPrivateStageTarget(finalPin);
      await effect((a) => {
        requireR1(!a.meterSeal && a.steps.length === 4 && a.bytes <= a.ticket.maxBytes);
        a.exact = exact;
        a.meterSeal = digest([cmd, binding, hash, a.steps, a.bytes, fit.evidence.normalizedSha256]);
      });
      if (ports.reserved) await ports.reserved(attempt);
      live();
      await ports.publish(input, { pin: finalPin, compact, fit, exact, binding }, signal, effect);
    } finally {
      bytes.fill(0);
    }
  };
}
