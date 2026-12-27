import { checkActivityIdentity } from "../../src/lib/garmin/activityIdentity";
import type { SourceLocalStart } from "../../src/utils/garminWorkout";
import { createHash, type KeyObject } from "node:crypto";
import {
  activityId,
  readActivityDetail,
  readAssociatedWorkouts,
} from "../../src/lib/garmin/providerResponses";
import {
  check,
  digest,
  exact,
  requireR1,
  type Attempt,
  type Context,
} from "../../src/lib/garmin/routineContracts.server";
import {
  decisionDomain,
  subject,
  type OutdoorRequest,
  type OutdoorProof,
} from "../../src/lib/garmin/routineOutdoor.server";
import { seal } from "../../src/lib/garmin/routineIssuer.server";
import type { Keys } from "../../src/lib/garmin/routineDeployment.server";
import type { Outcome } from "../../src/lib/garmin/outdoorPolicy";
import { decodeOwnerOriginal } from "./ordinaryFitDecode.mts";
import { authorize } from "./routineCommand.mts";
import { acquisitionStepCaps } from "./acquisitionEvidence.mts";

const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
export type Evidence = { detail: Buffer; associated: Buffer; archive: Buffer };
export function commitEvidence(data: Evidence) {
  return digest(["owner-responses/v2", hash(data.detail), hash(data.associated), hash(data.archive)]);
}
export function evidenceRequest(
  key: string,
  data: Evidence,
  budget: OutdoorRequest["budget"],
): OutdoorRequest {
  return {
    key,
    budget,
    detail: data.detail.toString("base64"),
    associated: data.associated.toString("base64"),
    archive: data.archive.toString("base64"),
  };
}

// Do not spend further sends after authenticated disqualifying detail or an association.
export function screen(a: Attempt, data: Evidence) {
  return screenOrdinaryActivity(a.ticket.activityId, a.ticket.workoutStartMs, data);
}

export type RunScreen =
  | { state: "fit"; local: SourceLocalStart }
  | { state: "refused"; reason: "identity_changed" | "manual_entry" | "not_original" };

export function screenRunActivity(id: string, startMs: number, detail: Buffer, typeKey: string): RunScreen {
  const changed = { state: "refused", reason: "identity_changed" } as const;
  let row;
  try { row = readActivityDetail(detail, activityId(id)); }
  catch { return changed; }
  const identity = checkActivityIdentity(row, startMs);
  if (identity.state !== "match" || row.typeKey !== typeKey) return changed;
  if (row.manualActivity === true) return { state: "refused", reason: "manual_entry" };
  if (row.manualActivity !== false) return changed;
  if (row.isOriginal !== true) return { state: "refused", reason: "not_original" };
  return { state: "fit", local: identity.local };
}

export function screenOrdinaryActivity(id: string, start: number, data: Pick<Evidence, "detail" | "associated">,
  typeKey = "running"): Outcome | "associated" | "fit" {
  const detail = readActivityDetail(data.detail, activityId(id));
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
  if (
    detail.timeZone !== "America/New_York" ||
    detail.startTimeLocal.slice(0, 19).replace("T", " ") !== local ||
    Date.parse(detail.startTimeGMT + "Z") !== start
  )
    return { state: "uncertain", reason: "identity" };
  if (detail.manualActivity === true) return { state: "ineligible", reason: "manual" };
  if (detail.typeKey !== typeKey || detail.manualActivity !== false || detail.isOriginal !== true)
    return { state: "uncertain", reason: "conflict" };
  // A linked workout matters only for the outdoor proof.
  if (typeKey !== "running") return "fit";
  if (!data.associated.length) return "associated";
  if (readAssociatedWorkouts(data.associated).length) return { state: "ineligible", reason: "structured" };
  return "fit";
}

export async function assess(a: Attempt, data: Evidence, signal: AbortSignal) {
  const t = a.ticket;
  const screening = screenOrdinaryActivity(t.activityId, t.workoutStartMs, data);
  requireR1(screening !== "associated");
  let outcome: Outcome;
  if (screening === "fit") {
    requireR1(data.archive.length);
    const summary = readActivityDetail(data.detail, activityId(t.activityId)).summaryDTO;
    const { elapsedDuration: elapsed, duration: timer, distance: meters } = summary;
    requireR1(elapsed && timer && meters);
    outcome = await decodeOwnerOriginal(data.archive, t.cutoff, signal, {
      start: t.workoutStartMs,
      elapsed,
      timer,
      meters,
    });
  } else {
    requireR1(!data.archive.length);
    outcome = screening;
  }
  signal.throwIfAborted();
  const archive = data.archive.length ? hash(data.archive) : null;
  const fit = outcome.state === "eligible" ? outcome.fit : undefined;
  if (fit)
    requireR1(
      archive &&
        fit.evidence.archiveSha256 === archive &&
        fit.evidence.archiveBytes === data.archive.length &&
        fit.detail.sessions[0].startMs === t.workoutStartMs,
    );
  const result = {
    archive,
    normalized: fit?.evidence.normalizedSha256 ?? null,
    end: fit ? t.workoutStartMs + Math.round(fit.detail.sessions[0].elapsedSeconds * 1000) : null,
    state: outcome.state,
    reason: outcome.state === "eligible" ? "" : outcome.reason,
  };
  return { result, fit };
}

// Only the separately authenticated outdoor role calls this function with its signing key.
// Reparse the authenticated worker's exact response bytes and independently run the
// bounded decoder. Never sign a submitted verdict, coordinates, summary or digest.
export async function issueOutdoor(
  c: Context,
  keys: Keys,
  key: KeyObject,
  input: OutdoorRequest,
  signal: AbortSignal,
): Promise<OutdoorProof> {
  exact(input, "key budget detail associated archive");
  async function current() {
    const s = await c.store.read();
    const a = s.commands[input.key];
    requireR1(
      a?.dispatched &&
        a.started &&
        a.acquired &&
        !a.decision &&
        !a.rejected &&
        !a.prepared &&
        !a.meterSeal &&
        !a.exact &&
        !a.proofs.length,
    );
    const t = a.ticket;
    check(c, s, signal, t.cutoff);
    // Revalidate the same signed command, budget and initial coverage as the
    // worker, both before and after decoding the committed response bytes.
    requireR1(
      t.commandKey === input.key &&
        authorize(c, s, { command: a.dispatched, budget: input.budget }, keys) === a &&
        s.days[t.dayKey] === 1 &&
        s.epochs[t.epochKey].imports >= 1,
    );
    return a;
  }
  const a = await current();
  function decode(value: string, cap: number) {
    requireR1(typeof value === "string");
    const bytes = Buffer.from(value, "base64");
    requireR1(bytes.length <= cap && bytes.toString("base64") === value);
    return bytes;
  }
  const data = {
    detail: decode(input.detail, acquisitionStepCaps.detail),
    associated: decode(input.associated, acquisitionStepCaps.associated),
    archive: decode(input.archive, acquisitionStepCaps.fit),
  };
  try {
    const used = data.detail.length + data.associated.length + data.archive.length;
    requireR1(
      used < a.bytes &&
        a.bytes <= a.ticket.maxBytes &&
        a.bytes - used <= acquisitionStepCaps.token &&
        digest(a.steps) ===
          digest(
            ["token", "detail", "associated", "fit"].slice(
              0,
              data.archive.length ? 4 : data.associated.length ? 3 : 2,
            ),
          ) &&
        a.acquired === commitEvidence(data),
    );
    const { result } = await assess(a, data, signal);
    requireR1(digest(await current()) === digest(a));
    const issued = c.now();
    requireR1(issued < a.ticket.cutoff && c.enabled());
    return seal(decisionDomain, { ...subject(c, a), ...result, issued }, key);
  } finally {
    for (const bytes of Object.values(data)) bytes.fill(0);
  }
}
