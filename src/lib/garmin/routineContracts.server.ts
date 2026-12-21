import type { RoutinePendingHold } from "./routineOperationalHold.server";
import { createHash, randomBytes } from "node:crypto";
import type { RoutineRouteCommand } from "@/app/api/garmin/workouts/manual/routeComposition";
import type { RoutineDispatchPin } from "./routineManualComposition.server";
import type { RoutineManualPolicy, RoutineManualTicket } from "./routineManualAdmission.server";
import type { GarminAcknowledgedPage, GarminDiscoveryJob } from "./discovery";
import type { GarminClaim } from "./canonicalState";
import type { RoutineTerminalPublication } from "./routineTerminalSettlement.server";

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const opaqueRef = () => randomBytes(32).toString("base64url");
export function requireR1(value: unknown): asserts value {
  if (!value) throw Error("Routine sync held");
}
export function exact(value: unknown, fields: string) {
  const keys = fields.split(" ");
  requireR1(
    value &&
      typeof value === "object" &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Reflect.ownKeys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
  );
}
export type Signed<T> = { kid: string; payload: T; signature: string };
// Exact physical target for the one supervised production grant.
export const supervisedTarget = Object.freeze({
  project: "tw-r1-qual-jf-261218",
  database: "training-garmin-r1-supervised-b",
  bucket: "tw-r1-qual-jf-261218-workouts",
  prefix: "r1/supervised-20261219/",
  service: "r1-supervised",
  region: "us-east1",
  runtimePrincipal: "gar-r1-worker@tw-r1-qual-jf-261218.iam.gserviceaccount.com",
  invokerPrincipal: "gar-r1-invoker@tw-r1-qual-jf-261218.iam.gserviceaccount.com",
});
export type Release = {
  v: "r1-deployment-1";
  mode: "fixture" | "production";
  project: string;
  region: string;
  service: string;
  revision: string;
  runtimePrincipal: string;
  invokerPrincipal: string;
  audience: string;
  issuer: string;
  subject: string;
  ociDigest: string;
  sourceTree: string;
  configHash: string;
  policyRoot: string;
  keySetHash: string;
  storeBindingHash: string;
  validFromMs: number;
  expiresMs: number;
};
export type Coverage = {
  cutoverMs: number;
  fromMs: number;
  throughMs: number;
  partition: string;
  snapshot: string;
  fenceRevision: string;
  retirementDigest: string;
  reconciledThrough: number;
  committedThrough: number;
  scannedPages: number;
  exhausted: true;
  matches: 0;
  complete: true;
  issuedMs: number;
  expiresMs: number;
  basisHash: string;
};
export type Command = {
  v: "r1-run-1" | "r1-acquire-2";
  deploymentHash: string;
  policyHash: string;
  intent: string;
  selectionHash: string;
  discoveryReceiptHash: string;
  selected: RoutineRouteCommand;
  admission: RoutineDispatchPin;
  lineageHash: string;
  stableClaim: string;
  bindingRevision: string;
  evidence: Signed<Coverage>;
  outdoorGrantHash?: string;
  budgetGrantHash: string;
  issuedMs: number;
  deadlineMs: number;
  nonce: string;
};
export type ExactObject = {
  key: string;
  bucket: string;
  generation: string;
  size: number;
  md5: string;
  sha256: string;
  finalizedNs: string;
};
export type Publication = {
  v: "r1-publication-1";
  outdoor?: import("./routineOutdoor.server").OutdoorProof;
  commandHash: string;
  ticketHash: string;
  claimKey: string;
  directClaim: string;
  binding: string;
  canonicalKey: string;
  workoutId: string;
  fence: number;
  pendingDigest: string;
  policyHash: string;
  epoch: string;
  startMs: number;
  endMs: number;
  evidenceHash: string;
  meterSeal: string;
  compact: ExactObject;
  manifestHash: string;
  detailGeneration: string;
  acceptanceRevision: string;
  headRevision: number;
  authorizedMs: number;
  target: string;
  terminal: RoutineTerminalPublication;
};
export type Policy = RoutineManualPolicy & {
  accountDigest?: string;
  target: string;
  bindingRevision: string;
  cutoverMs: number;
  namespace: string;
  bucket: string;
  prefix: string;
  database: string;
  deploymentHash: string;
  grantExpiry: number;
};
export type Search = {
  intent: string;
  ref: string;
  through: number;
  from: number;
  fence: number;
  attempts: number;
  bytes: number;
  job: GarminDiscoveryJob;
  pages: GarminAcknowledgedPage[];
  complete?: string;
  choices?: { ref: string; id: string; start: number }[];
  selection?: { ref: string; envelope: string; selected: RoutineRouteCommand };
  key?: string;
  review?: boolean;
  existing?: string;
};
export type Attempt = {
  ref: string;
  pending: RoutinePendingHold;
  ticket: RoutineManualTicket;
  workoutId: string;
  dispatched?: Signed<Command>;
  started?: boolean;
  acquired?: string;
  decisionRevision?: string;
  decision?: import("./routineOutdoor.server").OutdoorProof;
  rejected?: { proof: string; at: number };
  steps: string[];
  bytes: number;
  proofs: ExactObject[];
  exact?: Signed<Coverage>;
  meterSeal?: string;
  prepared?: boolean;
  accepted?: string;
  reservationRevision?: string;
  guardRevision?: string;
  completionRevision?: string;
  published?: boolean;
  publication?: Publication;
  revision?: string;
  receipt?: Signed<{ publication: Publication; revision: string; terminalDigest: string }>;
  quarantine?: { permit: string; proof: string; at: number; disposition: string };
  withdrawn?: { revision: number; generation: string; at: number };
};
// One private owner partition. The broker must compare its entire read set,
// including absences, and supply authoritative revisions on subsequent reads.
export type ReadScope = {
  transitionApproval?:string;
  intent?: string;
  selection?: string;
  search?: string;
  workout?: string;
  offset?: number;
  from?: number;
  through?: number;
  controlOnly?: boolean;
};
export type Interval = { id: string; key: string; start: number; end: number; removed: boolean };
export type Ledger = {
  intervals?: Interval[];
  unsettled?: Set<string>;
  nextOffset?: number | null;
  discoveryDays?: Record<string, number>;
  unreserved?: string;
  guardRetired?: { command: string; permit: string; proof: string; at: number };
  transition?: {
    carryDay: string;
    previous: string;
    next: string;
    epoch: string;
    approval: string;
    fence: number;
  };
  controlRevisions?: { guard: string; active: string };
  held?: boolean;
  policyHash: string;
  paused: boolean;
  fence: number;
  version: number;
  lastMs: number;
  barrier: string | null;
  guard?: unknown;
  active: string | null;
  current: string | null;
  latest: string | null;
  searches: Record<string, Search>;
  intents: Record<string, string>;
  commands: Record<string, Attempt>;
  claims: Record<string, RoutineManualTicket>;
  epochs: Record<string, { imports: number; requests: number; bytes: number }>;
  days: Record<string, number>;
  aliases: Record<string, string>;
  mappings: Record<string, GarminClaim>;
  reverse: Record<string, string>;
  heads: Record<string, string>;
  tombstones: string[];
};
export interface RoutineStore {
  readonly database: string;
  read(scope?: ReadScope): Promise<Ledger>;
  // Never retry, even on conflict. Check guard synchronously at commit dispatch.
  once<T>(guard: () => void, mutate: (rows: Ledger) => T, scope?: ReadScope): Promise<T>;
}
export type Context = {
  eligibilityKeys?: Pick<import("./routineDeployment.server").Keys,"dispatch"|"outdoor">;
  // Separately supplied by the release custodian. Never read from an invocation.
  trust?: Readonly<{ releaseHash: string; keysHash: string; webOrigin: string }>;
  policy: Policy;
  store: RoutineStore;
  now(): number;
  enabled(): boolean;
};
export function check(c: Context, s: Ledger, signal: AbortSignal, until: number, control = false) {
  signal.throwIfAborted();
  const t = c.now();
  requireR1(
    c.enabled() &&
      c.store.database === c.policy.database &&
      c.policy.database !== "(default)" &&
      s.policyHash === digest(c.policy) &&
      Number.isSafeInteger(t) &&
      t >= s.lastMs &&
      t >= c.policy.opensAt &&
      t < Math.min(until, c.policy.endsAt, c.policy.grantExpiry) &&
      (control || (!s.paused && !s.barrier && !s.held)),
  );
  return t;
}
export function change<T>(
  c: Context,
  signal: AbortSignal,
  until: number,
  work: (s: Ledger, now: number) => T,
  control = false,
  scope?: ReadScope,
) {
  let snapshot: Ledger | undefined;
  return c.store.once(
    () => {
      requireR1(snapshot);
      check(c, snapshot, signal, until, control);
    },
    (s) => {
      requireR1(!snapshot);
      snapshot = s;
      s.lastMs = check(c, s, signal, until, control);
      return work(s, s.lastMs);
    },
    scope,
  );
}
