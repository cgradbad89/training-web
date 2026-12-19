import { readGarminDiscoveryMembership, type GarminAcknowledgedPage, type GarminDiscoveryJob } from "./discovery";
import { sameScope, type GarminScope } from "./execution";
import { activityId, type GarminActivityCandidate, type GarminActivityId } from "./providerResponses";

type Pin = Readonly<{
  ownerUid: string; accountLineage: string; epoch: string; requestBasis: string;
  fromMs: number; throughMs: number; pageCap: number; candidateCap: number;
}>;
type Candidate = Readonly<{ id: GarminActivityId; startMs: number }>;
type IdentityDisposition = "claimed" | "clear" | "possible-healthkit" | "unknown";
type Result = Readonly<
  | { state: "empty" | "review" }
  | { state: "candidate"; candidate: Candidate }
>;
const label = /^[A-Za-z0-9_-]{1,128}$/;
const digest = /^[a-f0-9]{64}$/;
const MIN_TIME = Date.UTC(2000, 0, 1);
const DAY = 86_400_000;
const review = Object.freeze({ state: "review" } as const);
const empty = Object.freeze({ state: "empty" } as const);

function object(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || !keys.every(k => Object.hasOwn(record, k))) return;
  return record;
}
function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}
function safeTime(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= MIN_TIME;
}
function count(v: unknown, cap: number): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 && v <= cap;
}
function parseGmt(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return;
  const iso = value.replace(" ", "T") + ".000Z";
  const ms = Date.parse(iso);
  if (safeTime(ms) && new Date(ms).toISOString() === iso) return ms;
}

function validPin(pin: Pin, now: number) {
  return matches(pin.ownerUid, label) && matches(pin.accountLineage, label) && matches(pin.epoch, label) &&
    matches(pin.requestBasis, digest) && safeTime(pin.fromMs) && safeTime(pin.throughMs) &&
    safeTime(now) && pin.fromMs < pin.throughMs && pin.throughMs <= now &&
    pin.throughMs - pin.fromMs <= 2 * DAY && now - pin.throughMs <= 60_000 &&
    count(pin.pageCap, 4) && count(pin.candidateCap, 80);
}

/**
 * Detached routine-discovery selection policy. Call only on an authenticated
 * server-side read of receipt-complete discovery and verified identity findings.
 * The provider's list is not evidence of qualification, native provenance or
 * absence; the worker must still check pinned detail, associations and FIT.
 * Does not acquire, publish, sign a permit or expose provider IDs to a client.
 */
export function selectRoutineDiscoveryCandidate(pin: Pin, evidence: unknown, now: number): Result {
  try {
    if (!validPin(pin, now)) return review;

    const result = object(evidence, ["ownerUid", "accountLineage", "epoch", "requestBasis",
      "fromMs", "throughMs", "receiptCount", "terminal", "candidates"]);
    if (!result || result.ownerUid !== pin.ownerUid || result.accountLineage !== pin.accountLineage ||
        result.epoch !== pin.epoch || result.requestBasis !== pin.requestBasis || result.fromMs !== pin.fromMs ||
        result.throughMs !== pin.throughMs || !count(result.receiptCount, pin.pageCap) || result.terminal !== true ||
        !Array.isArray(result.candidates) || result.candidates.length > pin.candidateCap) return review;

    let selected: Candidate | undefined;
    const seen = new Set<GarminActivityId>();
    for (const value of result.candidates) {
      const row = object(value, ["activityId", "startTimeGMT", "typeKey", "identityDisposition"]);
      if (!row || typeof row.typeKey !== "string" || !/^[A-Za-z0-9_]{1,96}$/.test(row.typeKey)) return review;
      const id = activityId(row.activityId);
      const startMs = parseGmt(row.startTimeGMT);
      if (startMs === undefined || startMs < pin.fromMs || startMs > pin.throughMs || seen.has(id)) return review;
      seen.add(id);
      if (row.identityDisposition !== "claimed" && row.identityDisposition !== "clear" &&
          row.identityDisposition !== "possible-healthkit" && row.identityDisposition !== "unknown") return review;
      if (row.typeKey !== "running" || row.identityDisposition === "claimed") continue;
      if (row.identityDisposition !== "clear" || selected) return review;
      selected = Object.freeze({ id, startMs });
    }
    return selected ? Object.freeze({ state: "candidate", candidate: selected }) : empty;
  } catch { return review; }
}

type ReceiptPin = Readonly<Pin & { provider: GarminScope; policyVersion: string }>;
type SelectionSnapshot = Readonly<{
  job: GarminDiscoveryJob;
  pages: readonly GarminAcknowledgedPage[];
  accountLineage: string;
  fromMs: number;
  throughMs: number;
  spent: boolean;
  budgetAllowsSelection: boolean;
  identity: (member: GarminActivityCandidate) => IdentityDisposition;
  consume: () => void;
}>;
type RunSelectionOnce = (pin: ReceiptPin, cutoff: number, check: (current: SelectionSnapshot) => Result) => Promise<Result>;

/** Detached handoff to the signed-selection issuer. The injected transaction
 * reads the current receipt, identity and budget together and consumes the exact
 * owner/lineage/epoch/basis once. It must compare those revisions at commit,
 * enforce the cutoff before sending, and return success only on definite commit.
 * The issuer must enforce the same cutoff when sealing the exact candidate.
 * Unknown outcomes get no selection and no automatic retry. */
export async function claimRoutineDiscoverySelection(input: ReceiptPin, runOnce: RunSelectionOnce, now: () => number): Promise<Result> {
  try {
    const pin = Object.freeze({ ...input, provider: Object.freeze({ ...input.provider }) });
    const at = now();
    if (!validPin(pin, at) || pin.provider.uid !== pin.ownerUid || pin.provider.category !== "workouts" ||
        !matches(pin.provider.accountKey, label) || !matches(pin.provider.namespace, label) || !matches(pin.policyVersion, label)) return review;
    const cutoff = Math.min(Number.MAX_SAFE_INTEGER, pin.throughMs + 60_001);
    if (at >= cutoff) return review;
    let checked = false;
    let checkedAt = at;
    let decision: Result = review;
    const acknowledged = await runOnce(pin, cutoff, current => {
      if (checked) throw Error("Discovery handoff cannot retry its snapshot");
      checked = true;
      const observed = now();
      const { job } = current;
      if (observed < at || !validPin(pin, observed) || current.spent !== false || current.budgetAllowsSelection !== true ||
          current.accountLineage !== pin.accountLineage || current.fromMs !== pin.fromMs || current.throughMs !== pin.throughMs ||
          !sameScope(job.basis, pin.provider) || job.basis.requestEpoch !== pin.epoch ||
          job.basis.policyVersion !== pin.policyVersion || job.requestBasis !== pin.requestBasis) return review;
      const members = readGarminDiscoveryMembership(job, current.pages, pin.pageCap, pin.candidateCap, pin.throughMs, observed);
      if (!members) return review;
      const { ownerUid, accountLineage, epoch, requestBasis, fromMs, throughMs } = pin;
      const outcome = selectRoutineDiscoveryCandidate(pin, {
        ownerUid, accountLineage, epoch, requestBasis, fromMs, throughMs,
        terminal: true, receiptCount: current.pages.length,
        candidates: members.map(member => ({
          activityId: member.activityId, startTimeGMT: member.startTimeGMT,
          typeKey: member.typeKey, identityDisposition: current.identity(member),
        })),
      }, observed);
      const before = now();
      if (before < observed || before >= cutoff || !validPin(pin, before)) return review;
      checkedAt = before;
      if (outcome.state === "candidate") current.consume();
      decision = outcome;
      return decision;
    });
    const finished = now();
    return acknowledged === decision && finished >= checkedAt && finished < cutoff && validPin(pin, finished) ? decision : review;
  } catch { return review; }
}
