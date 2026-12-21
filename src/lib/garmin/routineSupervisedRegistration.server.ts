import { createPrivateKey, createPublicKey, randomUUID, type KeyObject } from "node:crypto";
import { getVercelOidcTokenSync } from "@vercel/oidc";
import { ExternalAccountClient } from "google-auth-library";
import { Firestore } from "@google-cloud/firestore";
import type { Firestore as AdminFirestore } from "firebase-admin/firestore";
import { garminHttpsTransport, type GarminTransport } from "./client";
import { composeRoutine } from "./routineComposition.server";
import {
  check,
  digest,
  exact,
  requireR1,
  supervisedTarget,
  type Context,
  type Coverage,
  type Policy,
  type Release,
  type Signed,
} from "./routineContracts.server";
import type { Partition } from "./routineCoverage.server";
import { keySetHash, verifyDeployment, type Keys } from "./routineDeployment.server";
import { controlWatch, type Subscribe } from "./routineFreshness.server";
import { verifySeal } from "./routineIssuer.server";
import { firstRoutineManualLimits } from "./routineManualAdmission.server";
import { mileageScope, type MileageScope } from "./routineMileage.server";
import { derive } from "./routinePrivateRows.server";
import type { ProviderPort } from "./routineProvider.server";
import { isolationBasis } from "./routineRecovery.server";
import type { RoutineRegistry } from "./routineRuntime.server";
import { ownerRoot, routineStore } from "./routineStore.server";
import { visible } from "./routineVisibility.server";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { localStart } from "@/services/manualActivityMediation.server";
import { workoutWriteBarrier } from "@/services/workoutWriteBarrier.server";
import type { ManualActivityInput } from "@/utils/manualActivity";
import {
  authorize,
  issueCommand,
  type Grants,
  type Invocation,
} from "../../../tools/garmin-private-worker/routineCommand.mts";
import { routineFirestore } from "../../../tools/garmin-private-worker/routineFirestore.mts";
import type { createReceiptIssuer } from "../../../tools/garmin-private-worker/routineReceipt.mts";
import {
  routineObjects,
  singleAttempt,
} from "../../../tools/garmin-private-worker/routineTransport.mts";
import type { RoutineDispatchPin } from "./routineManualComposition.server";

export const SUPERVISED_PROJECT_NUMBER = "725145536328";
export const SUPERVISED_WEB_ORIGIN = "https://training-web-rho.vercel.app";
export const SUPERVISED_WEB_PRINCIPAL = "gar-r1-web@tw-r1-qual-jf-261218.iam.gserviceaccount.com";
export const SUPERVISED_CONTROL_COLLECTION = "r1Control";
export const SUPERVISED_ADMISSION_DOC = "admission";
export const SUPERVISED_REGISTRATION_DOC = "registration";
export const SUPERVISED_PINNED_ACTIVITY = Object.freeze({
  activityId: "25443734995",
  startMs: 1797683482000, // 2026-12-19T12:31:22.000Z
  elapsedMs: 4328848,
  endMs: 1797687810848, // 2026-12-19T13:43:30.848Z
});
export const SUPERVISED_MAX_WINDOW_MS = 45 * 60_000;
export const SUPERVISED_EARLIEST_OPEN_MS = Date.parse("2026-12-19T14:19:38Z");
export const SUPERVISED_WINDOW_DEADLINE_MS = Date.parse("2026-12-21T05:00:00Z");
export const SUPERVISED_WIF_PROVIDER =
  "//iam.googleapis.com/projects/725145536328/locations/global/workloadIdentityPools/vercel-r1-supervised/providers/vercel";
export const SUPERVISED_VERCEL_ISSUER = "https://oidc.vercel.com/folstromjohn-1883s-projects";
export const SUPERVISED_VERCEL_AUDIENCE = "https://vercel.com/folstromjohn-1883s-projects";
export const SUPERVISED_VERCEL_TEAM_ID = "team_tsBCiUJBISkxn8eXQuT6EXkx";
export const SUPERVISED_VERCEL_PROJECT_ID = "prj_4SL79DFdWu56fzRrLSzxCQeA8fRd";

// Compiled-in Ed25519 SPKI DER (base64url, 59 chars) for the offline root key.
// Pinned in Prompt 5 from the owner's public key; runtime stays fail-closed
// until a root-signed r1Control/registration and open r1Control/admission exist.
export const SUPERVISED_ROOT_PUBLIC_KEY_SPKI =
  "MCowBQYDK2VwAyEAw7AhchHQ0qdjfiQXucc9jPlPFQ8KiFnYB9qtx8spYRo";

const STS_ENDPOINT = "https://sts.googleapis.com/v1/token";
const IAM_ACCOUNTS_BASE = "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/";
const SECRET_MANAGER_BASE =
  "https://secretmanager.googleapis.com/v1/projects/" + SUPERVISED_PROJECT_NUMBER + "/secrets/";
const FIRESTORE_CONTROL_BASE =
  "https://firestore.googleapis.com/v1/projects/" +
  supervisedTarget.project +
  "/databases/" +
  supervisedTarget.database +
  "/documents";

const ROLE_NAMES = [
  "root",
  "dispatch",
  "coverage",
  "budget",
  "outdoor",
  "witness",
  "selection",
  "recovery",
] as const;
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX_64 = /^[a-f0-9]{64}$/;
const NUMERIC_VERSION = /^[1-9][0-9]{0,14}$/;
const LABEL = /^[A-Za-z0-9_-]{1,128}$/;
const BASE64URL_SPKI = /^[A-Za-z0-9_-]{59}$/;
const CANONICAL_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const TOKEN_CHARS = /^[A-Za-z0-9._~-]{12,8192}$/;
const BEARER_HEADER = /^Bearer [A-Za-z0-9._~-]{12,8192}$/;

export type AdmissionSwitchRecord = Readonly<{
  v: 1;
  state: "closed" | "open";
  database: typeof supervisedTarget.database;
  activityId: typeof SUPERVISED_PINNED_ACTIVITY.activityId;
  opensAt: number;
  endsAt: number;
  generation: number;
  registrationHash: string;
  updatedAt: number;
}>;

export type AdmissionSwitchReason =
  | "open"
  | "debited"
  | "wrong-database"
  | "missing"
  | "malformed"
  | "closed"
  | "wrong-activity"
  | "invalid-window"
  | "past-deadline"
  | "not-yet-open"
  | "expired"
  | "registration-mismatch"
  | "outside-policy-window";

export type AdmissionSwitchEvaluation = Readonly<{
  open: boolean;
  readOpen: boolean;
  admitOpen: boolean;
  reason: AdmissionSwitchReason;
  record?: AdmissionSwitchRecord;
}>;

export type SupervisedSecretVersions = Readonly<{
  garminImport: string;
  garminDiscovery: string;
  claimHmac: string;
  claimKeyVersion: string;
  dispatchKey: string;
}>;

export type SupervisedRegistrationPayload = Readonly<{
  v: "r1-supervised-registration-1";
  deployment: Signed<Release>;
  policy: Policy;
  keysSpki: Readonly<Record<(typeof ROLE_NAMES)[number], string>>;
  evidenceKeySpki: string;
  activity: Readonly<{
    activityId: typeof SUPERVISED_PINNED_ACTIVITY.activityId;
    start: typeof SUPERVISED_PINNED_ACTIVITY.startMs;
    end: typeof SUPERVISED_PINNED_ACTIVITY.endMs;
  }>;
  intent: string;
  webOrigin: typeof SUPERVISED_WEB_ORIGIN;
  secretVersions: SupervisedSecretVersions;
}>;

export type ObservedRuntimePins = Readonly<{
  webSha?: string;
  ociDigest?: string;
  revision?: string;
  project?: string;
  region?: string;
  service?: string;
  runtimePrincipal?: string;
  webOrigin?: string;
}>;

export type SupervisedTargetBinding = ReturnType<typeof createSupervisedTargetBinding>;

export type VerifiedSupervisedRegistration = Readonly<{
  registrationHash: string;
  deployment: Signed<Release>;
  release: Release;
  policy: Policy;
  keys: Keys;
  evidenceKey: KeyObject;
  target: SupervisedTargetBinding;
  intent: string;
  webOrigin: typeof SUPERVISED_WEB_ORIGIN;
  secretVersions: SupervisedSecretVersions;
  trust: Readonly<{ releaseHash: string; keysHash: string; webOrigin: string }>;
}>;

export type SupervisedWebRuntime = ReturnType<typeof assembleSupervisedWeb> &
  Readonly<{
    evaluation: AdmissionSwitchEvaluation;
    registration: VerifiedSupervisedRegistration;
  }>;

type Clock = { seconds: number; nanoseconds: number };

type LegacySnapshotDb = {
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

export type WriterExclusionProof = {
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

type RoutineClientPorts = {
  context: Context;
  deployment: Signed<Release>;
  keys: Keys;
  identify: () => Release;
};

function supervisedRoutineClient(
  ports: RoutineClientPorts,
  token: (aud: string, signal: AbortSignal) => Promise<string>,
  sendOnce: (request: Request) => Promise<Response>,
) {
  return async (command: Invocation, signal: AbortSignal) => {
    const { context: c, deployment, keys, identify } = ports;
    function target() {
      const r = verifyDeployment(c, deployment, keys, identify());
      const cmd = command.command.payload;
      requireR1(
        cmd.deploymentHash === digest(r) &&
          cmd.policyHash === digest(c.policy) &&
          cmd.deadlineMs > c.now(),
      );
      return r.audience;
    }
    const audience = target();
    const body = JSON.stringify(command);
    requireR1(
      Buffer.byteLength(body) <= 24576 &&
        command.command.payload.admission.ticket.cutoff === command.command.payload.deadlineMs,
    );
    const auth = await token(audience, signal);
    signal.throwIfAborted();
    requireR1(target() === audience);
    const res = await sendOnce(
      new Request(audience + "/r1/run", {
        method: "POST",
        body,
        signal,
        redirect: "error",
        headers: { "content-type": "application/json", authorization: "Bearer " + auth },
      }),
    );
    requireR1(res.status === 202 && !res.redirected);
  };
}

// Web-safe equivalent of tools/garmin-supervised/binding.mts#completedRun without
// importing tools/garmin-private-worker/routineStartup.mts (which transitively
// pulls the worker-only FIT SDK decoder into the Next.js Web bundle).
export function createSupervisedTargetBinding(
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
      [ownerUid, accountLineage].every((v) => /^[A-Za-z0-9_-]{1,128}$/.test(v)) &&
      [start, end, opensAt, endsAt].every(Number.isSafeInteger) &&
      start >= Date.parse("2026-12-19T05:00:00Z") &&
      start < end &&
      end <= reported &&
      end - start <= 21600000 &&
      opensAt > reported &&
      endsAt <= Math.min(start + 48 * 3600000, Date.parse("2026-12-21T05:00:00Z")),
  );
  const windowPin = Object.freeze({
    cutoverMs: start,
    protectedUntil: end,
    opensAt,
    endsAt,
    ownerUid,
    accountLineage,
    targetHash: digest([ownerUid, accountLineage, activityId, start, end]),
    evidenceKey: digest(evidenceKey.export({ type: "spki", format: "der" }).toString("hex")),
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

  function legacySnapshot(
    db: LegacySnapshotDb,
    owner: string,
    observe: () => Promise<Signed<WriterExclusionProof>>,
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
        const x = verifySeal(await observe(), "completed-run-writers", evidenceKey);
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
      const q = await db.collection(partition).select("startDate", "endDate").limit(3201).get();
      const committedThrough = millis(q.readTime, Math.floor);
      requireR1(
        q.docs.length <= 3200 &&
          committedThrough >= before.reconciledThrough &&
          committedThrough <= now() &&
          digest(before) === digest(await verified()),
      );
      const rows = q.docs.map((d) => {
        const s = millis(d.get("startDate"), Math.floor);
        const e = millis(d.get("endDate"), Math.ceil);
        requireR1(d.id && s < e && (e <= windowPin.cutoverMs || s >= windowPin.protectedUntil));
        return { id: d.id, start: s, end: e };
      });
      return {
        partition,
        snapshot: digest([partition, q.readTime.seconds, q.readTime.nanoseconds, rows]),
        complete: true,
        rows,
        committedThrough,
        reconciledThrough: before.reconciledThrough,
        fenceRevision: before.revision,
        retirementDigest: before.retirementDigest,
      };
    };
  }

  function outside(s: number, e: number) {
    requireR1(
      Number.isSafeInteger(s) &&
        Number.isSafeInteger(e) &&
        s > 0 &&
        s < e &&
        (e <= windowPin.cutoverMs || s >= windowPin.protectedUntil),
    );
  }

  async function guardedRead<T>(read: () => Promise<T>, inventory: () => Promise<Partition>) {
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

  function supervise(
    r: RoutineRegistry,
    snapshot: () => Promise<Partition>,
    intent: string,
  ): RoutineRegistry {
    const c = r.context;
    requireR1(UUID_V4.test(intent));
    const gate = () => {
      pinned(c.policy);
      const d = verifyDeployment(c, r.authority.deployment, r.authority.keys, r.authority.identify());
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
        const s = await c.store.read();
        const q = s.current && s.searches[s.current];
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

  type ManualBarrier = ReturnType<typeof workoutWriteBarrier>;
  function supervisedManual(
    owner: string,
    barrier: ManualBarrier,
    resolveLocalStart: (x: ManualActivityInput, zone: string) => Date,
    readCurrent: (id: string) => Promise<{ revision: string; start: Clock; end: Clock }>,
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
        const s = resolveLocalStart(stable.input, "America/New_York").getTime();
        outside(s, s + stable.input.durationSeconds * 1000);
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

  function supervisedDispatch(
    ports: RoutineClientPorts,
    intent: string,
    signer: KeyObject,
    cover: Parameters<typeof issueCommand>[4],
    grants: Parameters<typeof issueCommand>[5],
    token: (aud: string, signal: AbortSignal) => Promise<string>,
    sendOnce: (request: Request) => Promise<Response>,
    snapshot: () => Promise<Partition>,
  ) {
    const { context: c, keys, deployment, identify } = ports;
    requireR1(signer.type === "private" && createPublicKey(signer).equals(keys.dispatch));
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
    return async (pin: Parameters<typeof issueCommand>[1], signal: AbortSignal) => {
      verify();
      const t = pin.ticket;
      requireR1(
        t.workoutStartMs === start &&
          t.activityId === activityId &&
          t.acceptedAt >= windowPin.opensAt &&
          pin.deadline <= windowPin.endsAt &&
          pin.deadline <= t.acceptedAt + limits.cutoffMs,
      );
      const invocation = await issueCommand(c, pin, signal, signer, cover, grants);
      const command = invocation.command.payload;
      requireR1(
        command.intent === intent &&
          command.evidence.payload.throughMs >= end &&
          command.evidence.payload.throughMs <= start + 21600000,
      );
      const transmit = supervisedRoutineClient(ports, token, async (request) => {
        const latest = await snapshot();
        requireR1(
          latest.complete &&
            latest.fenceRevision === command.evidence.payload.fenceRevision &&
            latest.partition === command.evidence.payload.partition &&
            latest.retirementDigest === command.evidence.payload.retirementDigest &&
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

type ComposeInput = Parameters<typeof composeRoutine>[0];
type AccessTokenProvider = Parameters<typeof singleAttempt>[1];

function createSupervisedRecoveryInspector(c: Context, authority: ComposeInput["authority"]) {
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    const release = verifySeal(authority.deployment, "deployment", authority.keys.root);
    requireR1(
      release.mode === "production" &&
        release.project === supervisedTarget.project &&
        release.service === "r1-supervised" &&
        c.trust &&
        Object.isFrozen(c.trust) &&
        digest(release) === c.trust.releaseHash &&
        digest(release) === c.policy.deploymentHash &&
        release.keySetHash === c.trust.keysHash &&
        release.keySetHash === keySetHash(authority.keys) &&
        c.store.database === supervisedTarget.database,
    );
    const s = await c.store.read();
    signal.throwIfAborted();
    requireR1(s.policyHash === digest(c.policy) && !s.barrier);
    const key = s.active ?? s.unreserved;
    if (key) return { state: "held" as const, basis: isolationBasis(s, key), key };
    const command = s.latest && s.searches[s.latest]?.key;
    if (!command) return { state: "no-command" as const };
    const attempt = s.commands[command];
    requireR1(attempt);
    if (attempt.withdrawn || attempt.quarantine) return { state: "retired" as const, command };
    const p = visible(s, command, c, authority.keys.witness).publication!;
    return {
      state: "settled" as const,
      exact: {
        workoutId: p.workoutId,
        claim: p.canonicalKey,
        revision: p.headRevision,
        generation: p.detailGeneration,
      },
    };
  };
}

type AssembleSupervisedWebInput = Omit<ComposeInput, "context" | "dispatch" | "reader"> & {
  target: SupervisedTargetBinding;
  context: Omit<Context, "store">;
  intent: string;
  firestoreAccess: AccessTokenProvider;
  objectReadAccess: AccessTokenProvider;
  coverage: Parameters<typeof issueCommand>[4];
  dispatcherKey: KeyObject;
  snapshot: () => Promise<Partition>;
  grants: Parameters<typeof issueCommand>[5];
  identityToken: (audience: string, signal: AbortSignal) => Promise<string>;
  sendOnce: (request: Request) => Promise<Response>;
  manual: Parameters<SupervisedTargetBinding["supervisedManual"]> extends [
    unknown,
    unknown,
    ...infer T,
  ]
    ? T
    : never;
};

function assembleSupervisedWeb(input: AssembleSupervisedWebInput) {
  const { target, authority, intent, snapshot } = input;
  target.pinned(input.context.policy);
  requireR1(
    input.context.policy.bucket === supervisedTarget.bucket &&
      input.context.policy.database === supervisedTarget.database,
  );
  const context: Context = {
    ...input.context,
    store: routineStore(
      input.context.policy,
      routineFirestore(
        input.context.policy.ownerUid,
        supervisedTarget.project,
        supervisedTarget.database,
        singleAttempt("firestore.googleapis.com", input.firestoreAccess),
      ),
    ),
  };
  const read = singleAttempt("storage.googleapis.com", input.objectReadAccess);
  const { reader } = routineObjects(context.policy, read, async () => {
    throw Error("Object create unavailable");
  });
  const running: Context = {
    ...context,
    enabled: () => {
      const f = input.flags();
      return (
        context.enabled() &&
        input.current() &&
        f.GARMIN_R1_WEB &&
        f.GARMIN_R1_READ &&
        f.GARMIN_R1_DISPATCH &&
        f.GARMIN_R1_PUBLISH &&
        f.GARMIN_R1_WORKER &&
        f.GARMIN_GUARDED_WORKOUT_WRITES
      );
    },
  };
  const dispatch = target.supervisedDispatch(
    { context: running, ...authority },
    intent,
    input.dispatcherKey,
    input.coverage,
    input.grants,
    input.identityToken,
    input.sendOnce,
    snapshot,
  );
  const core = composeRoutine({ ...input, context, dispatch, reader });
  const registry = target.supervise(core, snapshot, intent);
  return {
    registry,
    mediate: target.supervisedManual(
      context.policy.ownerUid,
      workoutWriteBarrier(registry.context),
      ...input.manual,
    ),
    mileage: mileageScope(registry),
    inspectRecovery: createSupervisedRecoveryInspector(context, authority),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Reflect.ownKeys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

const ADMISSION_SWITCH_KEYS = [
  "v",
  "state",
  "database",
  "activityId",
  "opensAt",
  "endsAt",
  "generation",
  "registrationHash",
  "updatedAt",
] as const;

export function validateAdmissionSwitchOpenInput(input: {
  database: unknown;
  activityId: unknown;
  opensAt: unknown;
  endsAt: unknown;
  generation: unknown;
  registrationHash: unknown;
  updatedAt: unknown;
  policyWindow: Readonly<{ opensAt: number; endsAt: number }>;
}): { ok: true; record: AdmissionSwitchRecord } | { ok: false; reason: AdmissionSwitchReason } {
  if (input.database !== supervisedTarget.database) {
    return { ok: false, reason: "wrong-database" };
  }
  if (input.activityId !== SUPERVISED_PINNED_ACTIVITY.activityId) {
    return { ok: false, reason: "wrong-activity" };
  }
  const { opensAt, endsAt, generation, registrationHash, updatedAt } = input;
  if (
    typeof opensAt !== "number" ||
    typeof endsAt !== "number" ||
    typeof generation !== "number" ||
    typeof updatedAt !== "number" ||
    !Number.isSafeInteger(opensAt) ||
    !Number.isSafeInteger(endsAt) ||
    !Number.isSafeInteger(generation) ||
    !Number.isSafeInteger(updatedAt) ||
    opensAt <= 0 ||
    generation < 1 ||
    updatedAt <= 0
  ) {
    return { ok: false, reason: "malformed" };
  }
  if (
    endsAt <= opensAt ||
    opensAt <= SUPERVISED_EARLIEST_OPEN_MS ||
    endsAt - opensAt > SUPERVISED_MAX_WINDOW_MS
  ) {
    return { ok: false, reason: "invalid-window" };
  }
  if (endsAt > SUPERVISED_WINDOW_DEADLINE_MS) {
    return { ok: false, reason: "past-deadline" };
  }
  if (typeof registrationHash !== "string" || !HEX_64.test(registrationHash)) {
    return { ok: false, reason: "malformed" };
  }
  const pw = input.policyWindow;
  if (
    !pw ||
    typeof pw !== "object" ||
    !Number.isSafeInteger(pw.opensAt) ||
    !Number.isSafeInteger(pw.endsAt) ||
    pw.opensAt <= SUPERVISED_EARLIEST_OPEN_MS ||
    pw.endsAt <= pw.opensAt ||
    pw.endsAt - pw.opensAt > SUPERVISED_MAX_WINDOW_MS ||
    pw.endsAt > SUPERVISED_WINDOW_DEADLINE_MS ||
    opensAt < pw.opensAt ||
    endsAt > pw.endsAt
  ) {
    return { ok: false, reason: "outside-policy-window" };
  }
  return {
    ok: true,
    record: Object.freeze({
      v: 1 as const,
      state: "open" as const,
      database: supervisedTarget.database,
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      opensAt,
      endsAt,
      generation,
      registrationHash,
      updatedAt,
    }),
  };
}

export function evaluateAdmissionSwitch(
  raw: unknown,
  now: number,
  options: Readonly<{
    targetDatabase: string;
    expectedRegistrationHash: string;
    policyWindow: Readonly<{ opensAt: number; endsAt: number }>;
    debited: boolean;
  }>,
): AdmissionSwitchEvaluation {
  const closed = (reason: AdmissionSwitchReason): AdmissionSwitchEvaluation =>
    Object.freeze({ open: false, readOpen: false, admitOpen: false, reason });

  // The switch affects ONLY the isolated supervised database, never
  // training-garmin-private, malignant-metro, (default), or any other path.
  if (options.targetDatabase !== supervisedTarget.database) {
    return closed("wrong-database");
  }
  if (!Number.isSafeInteger(now) || now <= 0 || typeof options.debited !== "boolean") {
    return closed("malformed");
  }
  if (raw === null || raw === undefined) {
    return closed("missing");
  }
  if (!isPlainObject(raw) || !hasExactKeys(raw, ADMISSION_SWITCH_KEYS)) {
    return closed("malformed");
  }
  if (raw.v !== 1 || (raw.state !== "open" && raw.state !== "closed")) {
    return closed("malformed");
  }
  if (raw.database !== supervisedTarget.database) {
    return closed("wrong-database");
  }
  if (raw.activityId !== SUPERVISED_PINNED_ACTIVITY.activityId) {
    return closed("wrong-activity");
  }
  if (raw.state !== "open") {
    return closed("closed");
  }
  const validated = validateAdmissionSwitchOpenInput({
    database: raw.database,
    activityId: raw.activityId,
    opensAt: raw.opensAt,
    endsAt: raw.endsAt,
    generation: raw.generation,
    registrationHash: raw.registrationHash,
    updatedAt: raw.updatedAt,
    policyWindow: options.policyWindow,
  });
  if (!validated.ok) {
    return closed(validated.reason);
  }
  const record = validated.record;
  if (
    !HEX_64.test(options.expectedRegistrationHash) ||
    record.registrationHash !== options.expectedRegistrationHash
  ) {
    return closed("registration-mismatch");
  }
  if (now < record.opensAt) {
    return closed("not-yet-open");
  }
  if (now >= record.endsAt) {
    return closed("expired");
  }
  if (options.debited) {
    // One-use debit automatically closes new admissions without requiring Web
    // or Worker to mutate r1Control/admission (only the owner CLI writes it).
    return Object.freeze({
      open: true,
      readOpen: true,
      admitOpen: false,
      reason: "debited" as const,
      record,
    });
  }
  return Object.freeze({
    open: true,
    readOpen: true,
    admitOpen: true,
    reason: "open" as const,
    record,
  });
}

export function supervisedFlagsFromSwitch(
  evaluation: AdmissionSwitchEvaluation,
): ReturnType<RoutineRegistry["flags"]> {
  return {
    GARMIN_R1_WEB: evaluation.readOpen,
    GARMIN_R1_READ: evaluation.readOpen,
    GARMIN_R1_DISPATCH: evaluation.admitOpen,
    GARMIN_R1_PUBLISH: evaluation.admitOpen,
    GARMIN_R1_WORKER: evaluation.admitOpen,
    GARMIN_GUARDED_WORKOUT_WRITES: evaluation.readOpen,
  };
}

export function decodeEd25519Spki(encoded: unknown): KeyObject {
  requireR1(typeof encoded === "string" && BASE64URL_SPKI.test(encoded));
  const der = Buffer.from(encoded, "base64url");
  requireR1(der.length === 44 && der.toString("base64url") === encoded);
  const key = createPublicKey({ key: der, format: "der", type: "spki" });
  requireR1(key.type === "public" && key.asymmetricKeyType === "ed25519");
  return key;
}

export function verifySupervisedRegistration(
  envelope: unknown,
  rootPublicKeySpki: string,
  observedRuntime: ObservedRuntimePins,
  now: number,
): VerifiedSupervisedRegistration {
  const rootKey = decodeEd25519Spki(rootPublicKeySpki);
  const payload = verifySeal(
    envelope as Signed<SupervisedRegistrationPayload>,
    "supervised-registration",
    rootKey,
  );
  exact(
    payload,
    "v deployment policy keysSpki evidenceKeySpki activity intent webOrigin secretVersions",
  );
  requireR1(
    payload.v === "r1-supervised-registration-1" &&
      payload.webOrigin === SUPERVISED_WEB_ORIGIN &&
      typeof payload.intent === "string" &&
      UUID_V4.test(payload.intent),
  );
  exact(payload.activity, "activityId start end");
  requireR1(
    payload.activity.activityId === SUPERVISED_PINNED_ACTIVITY.activityId &&
      payload.activity.start === SUPERVISED_PINNED_ACTIVITY.startMs &&
      payload.activity.end === SUPERVISED_PINNED_ACTIVITY.endMs,
  );
  exact(
    payload.secretVersions,
    "garminImport garminDiscovery claimHmac claimKeyVersion dispatchKey",
  );
  requireR1(
    NUMERIC_VERSION.test(payload.secretVersions.garminImport) &&
      NUMERIC_VERSION.test(payload.secretVersions.garminDiscovery) &&
      NUMERIC_VERSION.test(payload.secretVersions.claimHmac) &&
      NUMERIC_VERSION.test(payload.secretVersions.dispatchKey) &&
      LABEL.test(payload.secretVersions.claimKeyVersion),
  );
  exact(payload.keysSpki, ROLE_NAMES.join(" "));
  requireR1(payload.keysSpki.root === rootPublicKeySpki);
  const keys = Object.freeze(
    Object.fromEntries(ROLE_NAMES.map((role) => [role, decodeEd25519Spki(payload.keysSpki[role])])),
  ) as Keys;
  requireR1(keys.root.equals(rootKey));
  const evidenceKey = decodeEd25519Spki(payload.evidenceKeySpki);
  requireR1(Object.values(keys).every((key) => !evidenceKey.equals(key)));

  const release = verifySeal(payload.deployment, "deployment", rootKey);
  if (observedRuntime.webSha !== undefined) {
    requireR1(release.sourceTree === observedRuntime.webSha);
  }
  if (observedRuntime.ociDigest !== undefined) {
    requireR1(release.ociDigest === observedRuntime.ociDigest);
  }
  if (observedRuntime.revision !== undefined) {
    requireR1(release.revision === observedRuntime.revision);
  }
  if (observedRuntime.project !== undefined) {
    requireR1(release.project === observedRuntime.project);
  }
  if (observedRuntime.region !== undefined) {
    requireR1(release.region === observedRuntime.region);
  }
  if (observedRuntime.service !== undefined) {
    requireR1(release.service === observedRuntime.service);
  }
  if (observedRuntime.runtimePrincipal !== undefined) {
    requireR1(release.runtimePrincipal === observedRuntime.runtimePrincipal);
  }
  if (observedRuntime.webOrigin !== undefined) {
    requireR1(payload.webOrigin === observedRuntime.webOrigin);
  }

  requireR1(isPlainObject(payload.policy) && isPlainObject(payload.policy.limits));
  const policy: Policy = Object.freeze({
    ...payload.policy,
    limits: Object.freeze({ ...payload.policy.limits }),
  });

  const target = createSupervisedTargetBinding(
    {
      activityId: payload.activity.activityId,
      start: payload.activity.start,
      end: payload.activity.end,
      opensAt: policy.opensAt,
      ownerUid: policy.ownerUid,
      accountLineage: policy.accountLineage,
    },
    evidenceKey,
  );
  target.pinned(policy);

  const trust = Object.freeze({
    releaseHash: digest(release),
    keysHash: keySetHash(keys),
    webOrigin: payload.webOrigin,
  });

  const observedRelease: Release = {
    ...release,
    ...(observedRuntime.webSha !== undefined ? { sourceTree: observedRuntime.webSha } : {}),
    ...(observedRuntime.ociDigest !== undefined ? { ociDigest: observedRuntime.ociDigest } : {}),
    ...(observedRuntime.revision !== undefined ? { revision: observedRuntime.revision } : {}),
    ...(observedRuntime.project !== undefined ? { project: observedRuntime.project } : {}),
    ...(observedRuntime.region !== undefined ? { region: observedRuntime.region } : {}),
    ...(observedRuntime.service !== undefined ? { service: observedRuntime.service } : {}),
    ...(observedRuntime.runtimePrincipal !== undefined
      ? { runtimePrincipal: observedRuntime.runtimePrincipal }
      : {}),
  };

  const checkContext: Context = {
    trust,
    policy,
    store: {
      database: policy.database,
      read: async () => {
        throw Error("Routine sync held");
      },
      once: async () => {
        throw Error("Routine sync held");
      },
    },
    now: () => now,
    enabled: () => true,
  };
  const verifiedRelease = verifyDeployment(
    checkContext,
    payload.deployment,
    keys,
    observedRelease,
  );
  requireR1(
    verifiedRelease.mode === "production" &&
      verifiedRelease.project === supervisedTarget.project &&
      verifiedRelease.region === supervisedTarget.region &&
      verifiedRelease.service === supervisedTarget.service &&
      verifiedRelease.runtimePrincipal === supervisedTarget.runtimePrincipal &&
      verifiedRelease.invokerPrincipal === supervisedTarget.invokerPrincipal &&
      verifiedRelease.configHash === digest([target.windowPin, payload.intent]),
  );

  return Object.freeze({
    registrationHash: digest(envelope),
    deployment: payload.deployment,
    release: verifiedRelease,
    policy,
    keys,
    evidenceKey,
    target,
    intent: payload.intent,
    webOrigin: payload.webOrigin,
    secretVersions: Object.freeze({ ...payload.secretVersions }),
    trust,
  });
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  requireR1(typeof token === "string" && TOKEN_CHARS.test(token));
  const parts = token.split(".");
  requireR1(parts.length === 3 && /^[A-Za-z0-9_-]+$/.test(parts[1]));
  const raw = Buffer.from(parts[1], "base64url");
  requireR1(raw.toString("base64url") === parts[1]);
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  requireR1(isPlainObject(parsed));
  return parsed;
}

async function readBoundedResponseJson(
  response: Response,
  cap: number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  requireR1(response.status === 200 && !response.redirected && !!response.body);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      requireR1(total <= cap);
      chunks.push(next.value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const parsed: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, total)),
  );
  requireR1(isPlainObject(parsed));
  return parsed;
}

export function crc32c(bytes: Uint8Array): number {
  let sum = 0xffffffff;
  for (const byte of bytes) {
    sum ^= byte;
    for (let j = 0; j < 8; j++) {
      sum = (sum >>> 1) ^ (sum & 1 ? 0x82f63b78 : 0);
    }
  }
  return (sum ^ 0xffffffff) >>> 0;
}

export function createSupervisedOidcTokens(ports: {
  readOidcToken: () => string | Promise<string>;
  transport?: typeof fetch;
  now?: () => number;
}) {
  const transport = ports.transport ?? fetch;
  const now = ports.now ?? Date.now;

  async function federatedToken(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const assertion = await ports.readOidcToken();
    const claims = decodeJwtPayload(assertion);
    const nowSec = now() / 1000;
    requireR1(
      claims.iss === SUPERVISED_VERCEL_ISSUER &&
        claims.aud === SUPERVISED_VERCEL_AUDIENCE &&
        claims.owner_id === SUPERVISED_VERCEL_TEAM_ID &&
        claims.project_id === SUPERVISED_VERCEL_PROJECT_ID &&
        claims.environment === "production" &&
        typeof claims.exp === "number" &&
        claims.exp > nowSec &&
        (claims.nbf === undefined || (typeof claims.nbf === "number" && claims.nbf <= nowSec)),
    );
    const res = await transport(STS_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        audience: SUPERVISED_WIF_PROVIDER,
        scope: "https://www.googleapis.com/auth/cloud-platform",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
        subject_token: assertion,
      }),
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal,
    });
    const json = await readBoundedResponseJson(res, 16_384, signal);
    requireR1(
      json.token_type === "Bearer" &&
        typeof json.access_token === "string" &&
        TOKEN_CHARS.test(json.access_token),
    );
    return json.access_token as string;
  }

  return Object.freeze({
    async webAccessToken(scopes: readonly string[], outer: AbortSignal): Promise<string> {
      requireR1(scopes.length > 0 && scopes.every((s) => s.startsWith("https://www.googleapis.com/auth/")));
      const signal = AbortSignal.any([outer, AbortSignal.timeout(5_000)]);
      const sts = await federatedToken(signal);
      const res = await transport(
        IAM_ACCOUNTS_BASE + encodeURIComponent(SUPERVISED_WEB_PRINCIPAL) + ":generateAccessToken",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + sts,
            "content-type": "application/json",
          },
          body: JSON.stringify({ scope: [...scopes], lifetime: "600s" }),
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
          signal,
        },
      );
      const json = await readBoundedResponseJson(res, 16_384, signal);
      const accessToken = json.accessToken;
      const expireTime = typeof json.expireTime === "string" ? Date.parse(json.expireTime) : NaN;
      requireR1(
        typeof accessToken === "string" &&
          TOKEN_CHARS.test(accessToken) &&
          Number.isFinite(expireTime) &&
          expireTime > now(),
      );
      return accessToken as string;
    },

    async invokerIdToken(
      audience: string,
      expectedSubject: string,
      deadlineMs: number,
      outer: AbortSignal,
    ): Promise<string> {
      requireR1(
        /^https:\/\/[a-z0-9-]+\.[a-z0-9.-]*run\.app$/.test(audience) &&
          /^\d{10,30}$/.test(expectedSubject) &&
          Number.isSafeInteger(deadlineMs) &&
          deadlineMs > now(),
      );
      const signal = AbortSignal.any([outer, AbortSignal.timeout(5_000)]);
      const sts = await federatedToken(signal);
      const res = await transport(
        IAM_ACCOUNTS_BASE +
          encodeURIComponent(supervisedTarget.invokerPrincipal) +
          ":generateIdToken",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + sts,
            "content-type": "application/json",
          },
          body: JSON.stringify({ audience, includeEmail: true }),
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
          signal,
        },
      );
      const json = await readBoundedResponseJson(res, 16_384, signal);
      const idToken = json.token;
      requireR1(typeof idToken === "string" && TOKEN_CHARS.test(idToken));
      const claims = decodeJwtPayload(idToken as string);
      requireR1(
        claims.aud === audience &&
          claims.email === supervisedTarget.invokerPrincipal &&
          claims.email_verified === true &&
          claims.sub === expectedSubject &&
          (claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com") &&
          typeof claims.exp === "number" &&
          claims.exp * 1000 >= deadlineMs,
      );
      return idToken as string;
    },
  });
}

// Single-attempt Cloud Run dispatch. Sets X-Serverless-Authorization for Cloud
// Run IAM while keeping Authorization intact so Cloud Run does not strip the
// RS256 signature needed by the worker container's JWKS verifier.
export function createSupervisedSendOnce(
  expectedAudience: string,
  transport: typeof fetch = fetch,
): (request: Request) => Promise<Response> {
  requireR1(/^https:\/\/[a-z0-9-]+\.[a-z0-9.-]*run\.app$/.test(expectedAudience));
  let sent = false;
  return async (request: Request) => {
    requireR1(!sent);
    sent = true;
    requireR1(
      request.method === "POST" &&
        request.url === expectedAudience + "/r1/run" &&
        request.headers.get("content-type") === "application/json",
    );
    const authHeader = request.headers.get("authorization") ?? "";
    requireR1(BEARER_HEADER.test(authHeader));
    const body = await request.text();
    requireR1(Buffer.byteLength(body) <= 24_576);
    const response = await transport(expectedAudience + "/r1/run", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-serverless-authorization": authHeader,
        authorization: authHeader,
      },
      body,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: request.signal,
    });
    requireR1(!response.redirected);
    return response;
  };
}

const ALLOWED_WEB_SECRETS = new Set(["gar-r1-garmin-discovery", "gar-r1-dispatch-key"]);

export async function readSupervisedWebSecretVersion(
  name: "gar-r1-garmin-discovery" | "gar-r1-dispatch-key",
  version: string,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<Buffer> {
  requireR1(ALLOWED_WEB_SECRETS.has(name) && NUMERIC_VERSION.test(version));
  const resource =
    "projects/" + SUPERVISED_PROJECT_NUMBER + "/secrets/" + name + "/versions/" + version;
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const res = await transport(SECRET_MANAGER_BASE + name + "/versions/" + version + ":access", {
    method: "GET",
    headers: { authorization: "Bearer " + token },
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal,
  });
  const json = await readBoundedResponseJson(res, 16_384, signal);
  const payload = json.payload;
  requireR1(json.name === resource && isPlainObject(payload));
  const data = payload.data;
  const dataCrc32c = payload.dataCrc32c;
  requireR1(
    typeof data === "string" &&
      CANONICAL_BASE64.test(data) &&
      data.length <= 10_924 &&
      typeof dataCrc32c === "string" &&
      /^(0|[1-9][0-9]{0,9})$/.test(dataCrc32c),
  );
  const bytes = Buffer.from(data as string, "base64");
  if (
    bytes.length === 0 ||
    bytes.length > 8192 ||
    bytes.toString("base64") !== data ||
    crc32c(bytes) !== Number(dataCrc32c)
  ) {
    bytes.fill(0);
    throw Error("Routine sync held");
  }
  return bytes;
}

export function parseDiscoverySecretPayload(
  bytes: Buffer,
  expected: Readonly<{ accountLineage: string; bindingRevision: string }>,
): ReturnType<ProviderPort["credential"]> {
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(raw);
    requireR1(isPlainObject(parsed));
    exact(parsed, "v role accountLineage version apiKey continuityKeyBase64");
    requireR1(
      parsed.v === 1 &&
        parsed.role === "discovery" &&
        parsed.accountLineage === expected.accountLineage &&
        parsed.version === expected.bindingRevision &&
        typeof parsed.apiKey === "string" &&
        /^[!-~]{1,4096}$/.test(parsed.apiKey) &&
        typeof parsed.continuityKeyBase64 === "string" &&
        CANONICAL_BASE64.test(parsed.continuityKeyBase64),
    );
    const continuityKey = Buffer.from(parsed.continuityKeyBase64 as string, "base64");
    requireR1(
      continuityKey.toString("base64") === parsed.continuityKeyBase64 &&
        continuityKey.length >= 32 &&
        continuityKey.length <= 128,
    );
    return {
      role: "discovery",
      accountLineage: parsed.accountLineage as string,
      version: parsed.version as string,
      apiKey: parsed.apiKey as string,
      continuityKey,
    };
  } finally {
    bytes.fill(0);
  }
}

export function parseDispatchKeysSecretPayload(
  bytes: Buffer,
  expected: Readonly<{ dispatchPublic: KeyObject; selectionPublic: KeyObject }>,
): Readonly<{ dispatchKey: KeyObject; selectionKey: KeyObject }> {
  let dispatchDer: Buffer | undefined;
  let selectionDer: Buffer | undefined;
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(raw);
    requireR1(isPlainObject(parsed));
    exact(parsed, "v dispatchPkcs8Base64 selectionPkcs8Base64");
    requireR1(
      parsed.v === 1 &&
        typeof parsed.dispatchPkcs8Base64 === "string" &&
        CANONICAL_BASE64.test(parsed.dispatchPkcs8Base64) &&
        typeof parsed.selectionPkcs8Base64 === "string" &&
        CANONICAL_BASE64.test(parsed.selectionPkcs8Base64) &&
        parsed.dispatchPkcs8Base64 !== parsed.selectionPkcs8Base64,
    );
    dispatchDer = Buffer.from(parsed.dispatchPkcs8Base64 as string, "base64");
    selectionDer = Buffer.from(parsed.selectionPkcs8Base64 as string, "base64");
    requireR1(
      dispatchDer.toString("base64") === parsed.dispatchPkcs8Base64 &&
        selectionDer.toString("base64") === parsed.selectionPkcs8Base64,
    );
    const dispatchKey = createPrivateKey({ key: dispatchDer, format: "der", type: "pkcs8" });
    const selectionKey = createPrivateKey({ key: selectionDer, format: "der", type: "pkcs8" });
    requireR1(
      dispatchKey.asymmetricKeyType === "ed25519" &&
        selectionKey.asymmetricKeyType === "ed25519" &&
        createPublicKey(dispatchKey).equals(expected.dispatchPublic) &&
        createPublicKey(selectionKey).equals(expected.selectionPublic) &&
        !expected.dispatchPublic.equals(expected.selectionPublic),
    );
    return Object.freeze({ dispatchKey, selectionKey });
  } finally {
    dispatchDer?.fill(0);
    selectionDer?.fill(0);
    bytes.fill(0);
  }
}

const READABLE_CONTROL_DOCS = new Set([
  SUPERVISED_ADMISSION_DOC,
  SUPERVISED_REGISTRATION_DOC,
  "writerProof",
  "dispatchProofRes",
  "witnessRes",
]);
const WEB_WRITABLE_MAILBOX_DOCS = new Set(["dispatchProofReq", "witnessReq"]);

export async function readSupervisedControlDoc(
  docId: string,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<unknown | undefined> {
  requireR1(READABLE_CONTROL_DOCS.has(docId));
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const url =
    FIRESTORE_CONTROL_BASE + "/" + SUPERVISED_CONTROL_COLLECTION + "/" + docId;
  const res = await transport(url, {
    method: "GET",
    headers: { authorization: "Bearer " + token },
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal,
  });
  if (res.status === 404) return undefined;
  const json = await readBoundedResponseJson(res, 196_608, signal);
  const fields = json.fields;
  requireR1(isPlainObject(fields) && Object.keys(fields).length === 1 && isPlainObject(fields.payload));
  const raw = fields.payload.stringValue;
  requireR1(typeof raw === "string" && Buffer.byteLength(raw) <= 196_608);
  const wrapped: unknown = JSON.parse(raw);
  requireR1(isPlainObject(wrapped) && wrapped.v === 1 && JSON.stringify(wrapped) === raw);
  return wrapped.data;
}

export async function writeSupervisedMailboxDoc(
  docId: "dispatchProofReq" | "witnessReq",
  data: unknown,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<void> {
  // Web may ONLY write mailbox request docs, never admission or registration.
  requireR1(WEB_WRITABLE_MAILBOX_DOCS.has(docId));
  const payload = JSON.stringify({ v: 1, data });
  requireR1(Buffer.byteLength(payload) <= 65_536);
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const url =
    FIRESTORE_CONTROL_BASE + "/" + SUPERVISED_CONTROL_COLLECTION + "/" + docId;
  const res = await transport(url, {
    method: "PATCH",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify({ fields: { payload: { stringValue: payload } } }),
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal,
  });
  requireR1(res.status === 200 && !res.redirected);
}

export async function readSupervisedLedgerDebitState(
  ownerUid: string,
  epoch: string,
  accountLineage: string,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<Readonly<{ debited: boolean; activeCommandKey: string | null }>> {
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const root =
    "projects/" +
    supervisedTarget.project +
    "/databases/" +
    supervisedTarget.database +
    "/documents/" +
    ownerRoot(ownerUid);
  const epochDoc = root + "/epochs/" + derive("epoch", ownerUid, epoch);
  const activeDoc = root + "/authority/active";
  const guardDoc = root + "/authority/operationalGuard";
  const claimDoc =
    root +
    "/claims/" +
    derive("canonical-claim", ownerUid, accountLineage, SUPERVISED_PINNED_ACTIVITY.activityId);
  const res = await transport(FIRESTORE_CONTROL_BASE + ":batchGet", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify({ documents: [epochDoc, activeDoc, guardDoc, claimDoc] }),
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal,
  });
  requireR1(res.status === 200 && !res.redirected && !!res.body);
  const text = await res.text();
  requireR1(Buffer.byteLength(text) <= 65_536);
  const items: unknown = JSON.parse(text);
  requireR1(Array.isArray(items) && items.length === 4);

  let debited = false;
  let activeCommandKey: string | null = null;
  for (const item of items) {
    requireR1(isPlainObject(item));
    const found = item.found;
    if (!found) continue;
    requireR1(isPlainObject(found) && isPlainObject(found.fields) && isPlainObject(found.fields.payload));
    const raw = found.fields.payload.stringValue;
    requireR1(typeof raw === "string");
    const wrapped: unknown = JSON.parse(raw);
    requireR1(isPlainObject(wrapped) && wrapped.v === 1 && JSON.stringify(wrapped) === raw);
    if (found.name === epochDoc && isPlainObject(wrapped.data)) {
      const imports = wrapped.data.imports;
      if (typeof imports === "number" && Number.isSafeInteger(imports) && imports > 0) {
        debited = true;
      }
    } else if (found.name === activeDoc && isPlainObject(wrapped.data)) {
      if (typeof wrapped.data.active === "string" && wrapped.data.active.length > 0) {
        activeCommandKey = wrapped.data.active;
        debited = true;
      }
    } else if (found.name === guardDoc && isPlainObject(wrapped.data)) {
      if (wrapped.data.state === "pending") {
        debited = true;
      }
    } else if (found.name === claimDoc) {
      debited = true;
    }
  }
  return Object.freeze({ debited, activeCommandKey });
}

// Fail-closed wrapper for callers of evaluateAdmissionSwitch: if the ledger
// batchGet fails, returns an HTTP error, rejects, or times out, treat the
// supervised run as debited (admitOpen: false) so a second admission cannot slip through.
export async function readSupervisedLedgerDebitStateOrFailClosed(
  ownerUid: string,
  epoch: string,
  accountLineage: string,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
  timeoutMs = 5_000,
): Promise<Readonly<{ debited: boolean; activeCommandKey: string | null }>> {
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    return await readSupervisedLedgerDebitState(
      ownerUid,
      epoch,
      accountLineage,
      accessToken,
      bounded,
      transport,
    );
  } catch {
    return Object.freeze({ debited: true, activeCommandKey: null });
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function createSupervisedMailboxClients(ports: {
  readControl: (docId: string, signal: AbortSignal) => Promise<unknown | undefined>;
  writeMailbox: (
    docId: "dispatchProofReq" | "witnessReq",
    data: unknown,
    signal: AbortSignal,
  ) => Promise<void>;
  now?: () => number;
  pollIntervalMs?: number;
}) {
  const now = ports.now ?? Date.now;
  const pollIntervalMs = ports.pollIntervalMs ?? 250;
  let pendingDispatchBundle:
    | { key: string; coverage: Signed<Coverage>; grants: Grants }
    | undefined;

  async function pollResponse(
    docId: "dispatchProofRes" | "witnessRes",
    reqId: string,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    for (;;) {
      signal.throwIfAborted();
      const row = await ports.readControl(docId, signal);
      if (isPlainObject(row) && row.reqId === reqId) {
        return row;
      }
      await sleep(pollIntervalMs, signal);
    }
  }

  async function ensureDispatchBundle(
    pin: RoutineDispatchPin,
    throughMs: number,
    signal: AbortSignal,
  ): Promise<{ coverage: Signed<Coverage>; grants: Grants }> {
    const key = digest([pin, throughMs]);
    if (pendingDispatchBundle?.key === key) {
      return {
        coverage: pendingDispatchBundle.coverage,
        grants: pendingDispatchBundle.grants,
      };
    }
    const reqId = randomUUID();
    await ports.writeMailbox(
      "dispatchProofReq",
      {
        reqId,
        pin,
        throughMs,
        requestedAt: now(),
      },
      signal,
    );
    const res = await pollResponse("dispatchProofRes", reqId, signal);
    requireR1(res.coverage && res.grants);
    const bundle = {
      key,
      coverage: res.coverage as Signed<Coverage>,
      grants: res.grants as Grants,
    };
    pendingDispatchBundle = bundle;
    return { coverage: bundle.coverage, grants: bundle.grants };
  }

  return {
    async observeWriterProof(signal: AbortSignal): Promise<Signed<WriterExclusionProof>> {
      const row = await ports.readControl("writerProof", signal);
      requireR1(row);
      return row as Signed<WriterExclusionProof>;
    },
    async coverage(
      pin: RoutineDispatchPin,
      throughMs: number,
      signal: AbortSignal,
    ): Promise<Signed<Coverage>> {
      const bundle = await ensureDispatchBundle(pin, throughMs, signal);
      return bundle.coverage;
    },
    async grants(selectionHash: string, pin: RoutineDispatchPin): Promise<Grants> {
      requireR1(pendingDispatchBundle && pendingDispatchBundle.grants);
      const { grants } = pendingDispatchBundle;
      requireR1(grants.outdoor?.payload.selectionHash === selectionHash && grants.budget.payload.pinHash === digest(pin));
      return grants;
    },
    witness: (async (commandKey, signal, guard) => {
      await guard();
      const reqId = randomUUID();
      await ports.writeMailbox(
        "witnessReq",
        { reqId, commandKey, requestedAt: now() },
        signal,
      );
      const res = await pollResponse("witnessRes", reqId, signal);
      await guard();
      requireR1(res.receipt);
      return res.receipt;
    }) as ReturnType<typeof createReceiptIssuer>,
  };
}

let cachedSupervisedFirestore: Firestore | undefined;

// Auth v10 returns Fetch Headers. Firestore's gRPC adapter enumerates own
// keys, so normalize only the listener's headers, after each credential refresh.
function listenerAuthClient(client: {
  getRequestHeaders(url?: string): Promise<Headers | Record<string, string>>;
}) {
  return new Proxy(client, {
    get(target, property) {
      if (property === "getRequestHeaders") {
        return async (url?: string): Promise<Record<string, string>> => {
          const headers = await target.getRequestHeaders(url);
          return headers instanceof Headers ? Object.fromEntries(headers.entries()) : headers;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function getSupervisedFirestoreClient(readOidcToken: () => string | Promise<string>): Firestore {
  if (cachedSupervisedFirestore) return cachedSupervisedFirestore;
  const authClient = ExternalAccountClient.fromJSON({
    type: "external_account",
    audience: SUPERVISED_WIF_PROVIDER,
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    token_url: STS_ENDPOINT,
    service_account_impersonation_url:
      IAM_ACCOUNTS_BASE + encodeURIComponent(SUPERVISED_WEB_PRINCIPAL) + ":generateAccessToken",
    subject_token_supplier: {
      getSubjectToken: async () => await readOidcToken(),
    },
  });
  requireR1(authClient);
  cachedSupervisedFirestore = new Firestore({
    projectId: supervisedTarget.project,
    databaseId: supervisedTarget.database,
    authClient: listenerAuthClient(authClient),
  });
  return cachedSupervisedFirestore;
}

export function buildSupervisedWebRuntime(ports: {
  registration: VerifiedSupervisedRegistration;
  evaluation: AdmissionSwitchEvaluation;
  legacyDb: LegacySnapshotDb;
  readManualCurrent: Parameters<SupervisedTargetBinding["supervisedManual"]>[3];
  firestoreAccess: (signal: AbortSignal) => Promise<string>;
  objectReadAccess: (signal: AbortSignal) => Promise<string>;
  identityToken: (audience: string, signal: AbortSignal) => Promise<string>;
  sendOnce: (request: Request) => Promise<Response>;
  dispatcherKey: KeyObject;
  selectionKey: KeyObject;
  discoveryCredential?: () => ReturnType<ProviderPort["credential"]>;
  garminTransport?: GarminTransport;
  observeWriterProof: () => Promise<Signed<WriterExclusionProof>>;
  coverage: AssembleSupervisedWebInput["coverage"];
  grants: AssembleSupervisedWebInput["grants"];
  witness: AssembleSupervisedWebInput["witness"];
  auth?: RoutineRegistry["auth"];
  subscribe?: Subscribe;
  now?: () => number;
}): SupervisedWebRuntime {
  const { registration, evaluation } = ports;
  requireR1(evaluation.open && evaluation.record);
  const switchRecord = evaluation.record;
  const now = ports.now ?? Date.now;
  let debitedInInstance = !evaluation.admitOpen;
  let inFlightExecute = false;

  const isCurrent = () => {
    const t = now();
    return (
      Number.isSafeInteger(t) &&
      t >= Math.max(registration.policy.opensAt, switchRecord.opensAt) &&
      t < Math.min(registration.policy.endsAt, switchRecord.endsAt)
    );
  };

  const flags = () => {
    const live = isCurrent();
    if (!live) {
      return {
        GARMIN_R1_WEB: false,
        GARMIN_R1_READ: false,
        GARMIN_R1_DISPATCH: false,
        GARMIN_R1_PUBLISH: false,
        GARMIN_R1_WORKER: false,
        GARMIN_GUARDED_WORKOUT_WRITES: false,
      };
    }
    return supervisedFlagsFromSwitch({
      ...evaluation,
      admitOpen: evaluation.admitOpen && (!debitedInInstance || inFlightExecute),
    });
  };

  const snapshot = registration.target.legacySnapshot(
    ports.legacyDb,
    registration.policy.ownerUid,
    ports.observeWriterProof,
    now,
  );

  // Clear predicate: throws if latest snapshot is unavailable (fail-closed)
  // and returns false only on confirmed overlap with any legacy workout.
  let latestRows: readonly { id: string; start: number; end: number }[] | undefined;
  const trackedSnapshot = async () => {
    const result = await snapshot();
    latestRows = result.rows;
    return result;
  };
  const clear = (_id: string, start: number, end: number) => {
    requireR1(latestRows !== undefined);
    return !latestRows.some((row) => row.start < end && start < row.end);
  };

  const assembled = assembleSupervisedWeb({
    target: registration.target,
    intent: registration.intent,
    origin: registration.webOrigin,
    context: {
      trust: registration.trust,
      policy: registration.policy,
      now,
      enabled: isCurrent,
    },
    authority: {
      keys: registration.keys,
      deployment: registration.deployment,
      identify: () => registration.release,
    },
    flags,
    current: isCurrent,
    auth: ports.auth,
    subscribe: ports.subscribe,
    selection: ports.selectionKey,
    discover: {
      credential:
        ports.discoveryCredential ??
        (() => {
          throw Error("Discovery admission closed");
        }),
      sendOnce: ports.garminTransport ?? garminHttpsTransport,
    },
    clear,
    witness: ports.witness,
    firestoreAccess: ports.firestoreAccess,
    objectReadAccess: ports.objectReadAccess,
    coverage: ports.coverage,
    dispatcherKey: ports.dispatcherKey,
    snapshot: trackedSnapshot,
    grants: ports.grants,
    identityToken: ports.identityToken,
    sendOnce: ports.sendOnce,
    manual: [localStart, ports.readManualCurrent],
  });

  // Wrap execute so one admission debit closes any second admission on this instance
  // while permitting the single in-flight command to finish its one dispatch.
  const wrappedRegistry: RoutineRegistry = {
    ...assembled.registry,
    async execute(selected, signal) {
      requireR1(!debitedInInstance);
      inFlightExecute = true;
      try {
        const result = await assembled.registry.execute(selected, signal);
        debitedInInstance = true;
        return result;
      } catch (error) {
        debitedInInstance = true;
        throw error;
      } finally {
        inFlightExecute = false;
      }
    },
  };

  return Object.freeze({
    ...assembled,
    registry: wrappedRegistry,
    evaluation,
    registration,
  });
}

function isProductionVercel(): boolean {
  return (
    typeof window === "undefined" &&
    process.env.VERCEL === "1" &&
    process.env.VERCEL_ENV === "production"
  );
}

export async function resolveSupervisedWeb(
  signal: AbortSignal,
): Promise<SupervisedWebRuntime | undefined> {
  if (Date.now() >= SUPERVISED_WINDOW_DEADLINE_MS || !isProductionVercel() || !SUPERVISED_ROOT_PUBLIC_KEY_SPKI) {
    return undefined;
  }
  const webSha = process.env.VERCEL_GIT_COMMIT_SHA;
  if (!webSha || !/^[a-f0-9]{40}$/.test(webSha)) {
    return undefined;
  }
  try {
    signal.throwIfAborted();
    const oidc = createSupervisedOidcTokens({
      readOidcToken: () => getVercelOidcTokenSync(),
    });
    const firestoreAccess = (s: AbortSignal) =>
      oidc.webAccessToken(["https://www.googleapis.com/auth/datastore"], s);
    const objectReadAccess = (s: AbortSignal) =>
      oidc.webAccessToken(["https://www.googleapis.com/auth/devstorage.read_only"], s);
    const secretAccess = (s: AbortSignal) =>
      oidc.webAccessToken(["https://www.googleapis.com/auth/cloud-platform"], s);

    const [rawRegistration, rawAdmission] = await Promise.all([
      readSupervisedControlDoc(SUPERVISED_REGISTRATION_DOC, firestoreAccess, signal),
      readSupervisedControlDoc(SUPERVISED_ADMISSION_DOC, firestoreAccess, signal),
    ]);
    if (!rawRegistration || !rawAdmission) return undefined;

    const now = Date.now();
    const registration = verifySupervisedRegistration(
      rawRegistration,
      SUPERVISED_ROOT_PUBLIC_KEY_SPKI,
      { webSha, webOrigin: SUPERVISED_WEB_ORIGIN },
      now,
    );

    const preCheck = evaluateAdmissionSwitch(rawAdmission, now, {
      targetDatabase: registration.policy.database,
      expectedRegistrationHash: registration.registrationHash,
      policyWindow: {
        opensAt: registration.policy.opensAt,
        endsAt: registration.policy.endsAt,
      },
      debited: false,
    });
    if (!preCheck.open) return undefined;

    const debitState = await readSupervisedLedgerDebitStateOrFailClosed(
      registration.policy.ownerUid,
      registration.policy.epoch,
      registration.policy.accountLineage,
      firestoreAccess,
      signal,
    );
    const evaluation = evaluateAdmissionSwitch(rawAdmission, Date.now(), {
      targetDatabase: registration.policy.database,
      expectedRegistrationHash: registration.registrationHash,
      policyWindow: {
        opensAt: registration.policy.opensAt,
        endsAt: registration.policy.endsAt,
      },
      debited: debitState.debited,
    });
    if (!evaluation.open) return undefined;

    const dispatchSecretBytes = await readSupervisedWebSecretVersion(
      "gar-r1-dispatch-key",
      registration.secretVersions.dispatchKey,
      secretAccess,
      signal,
    );
    const { dispatchKey, selectionKey } = parseDispatchKeysSecretPayload(dispatchSecretBytes, {
      dispatchPublic: registration.keys.dispatch,
      selectionPublic: registration.keys.selection,
    });

    let discoveryCredential: (() => ReturnType<ProviderPort["credential"]>) | undefined;
    if (evaluation.admitOpen) {
      const discoverySecretBytes = await readSupervisedWebSecretVersion(
        "gar-r1-garmin-discovery",
        registration.secretVersions.garminDiscovery,
        secretAccess,
        signal,
      );
      const parsedDiscovery = parseDiscoverySecretPayload(discoverySecretBytes, {
        accountLineage: registration.policy.accountLineage,
        bindingRevision: registration.policy.bindingRevision,
      });
      let consumed = false;
      discoveryCredential = () => {
        requireR1(!consumed);
        consumed = true;
        return parsedDiscovery;
      };
    }

    const { getFirestore, getAuth } = await import("@/lib/firebaseAdmin");
    const legacyDb = getFirestore();
    const mailbox = createSupervisedMailboxClients({
      readControl: (docId, s) => readSupervisedControlDoc(docId, firestoreAccess, s),
      writeMailbox: (docId, data, s) => writeSupervisedMailboxDoc(docId, data, firestoreAccess, s),
    });

    const supervisedDb = getSupervisedFirestoreClient(() => getVercelOidcTokenSync());
    const watchContext: Context = {
      trust: registration.trust,
      policy: registration.policy,
      store: {
        database: registration.policy.database,
        read: async () => {
          throw Error("Unused");
        },
        once: async () => {
          throw Error("Unused");
        },
      },
      now: Date.now,
      enabled: () => true,
    };
    const subscribe = controlWatch(watchContext, supervisedDb as unknown as AdminFirestore);

    return buildSupervisedWebRuntime({
      registration,
      evaluation,
      legacyDb: legacyDb as unknown as LegacySnapshotDb,
      readManualCurrent: async (workoutId) => {
        const snap = await legacyDb
          .doc("users/" + registration.policy.ownerUid + "/healthWorkouts/" + workoutId)
          .get();
        requireR1(snap.exists && snap.updateTime);
        const stamp = snap.updateTime;
        const start = snap.get("startDate");
        const end = snap.get("endDate");
        return {
          revision:
            new Date(stamp.seconds * 1000).toISOString().slice(0, 19) +
            "." +
            String(stamp.nanoseconds).padStart(9, "0") +
            "Z",
          start: { seconds: start.seconds, nanoseconds: start.nanoseconds },
          end: { seconds: end.seconds, nanoseconds: end.nanoseconds },
        };
      },
      firestoreAccess,
      objectReadAccess,
      identityToken: (audience, s) =>
        oidc.invokerIdToken(
          audience,
          registration.release.subject,
          Math.min(Date.now() + 30_000, registration.policy.endsAt),
          s,
        ),
      sendOnce: createSupervisedSendOnce(registration.release.audience),
      dispatcherKey: dispatchKey,
      selectionKey,
      discoveryCredential,
      observeWriterProof: () => mailbox.observeWriterProof(AbortSignal.timeout(5_000)),
      coverage: mailbox.coverage,
      grants: mailbox.grants,
      witness: mailbox.witness,
      auth: async () => getAuth(),
      subscribe,
    });
  } catch {
    return undefined;
  }
}

export async function resolveSupervisedRoutine(
  signal: AbortSignal,
): Promise<RoutineRegistry | undefined> {
  const web = await resolveSupervisedWeb(signal);
  return web?.registry;
}

export async function resolveSupervisedMileage(
  uid: string,
  from: number,
  through: number,
  signal: AbortSignal,
): ReturnType<MileageScope> {
  const web = await resolveSupervisedWeb(signal);
  if (!web || !web.evaluation.readOpen) return undefined;
  return web.mileage(uid, from, through, signal);
}

export { verifyHubOwner };
