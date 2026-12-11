import type { Firestore } from "@google-cloud/firestore";
import { GarminClient, type GarminCredentialSource, type GarminTransport } from "../../src/lib/garmin/client";
import { assertGarminAdmission, GarminFailure, type GarminScope, type GarminBinding } from "../../src/lib/garmin/execution";
import { createGarminFirestoreManualControl, createGarminFirestoreManualQueue } from "../../src/lib/garmin/firestoreManualWorkouts";
import { createGarminFirestorePublication } from "../../src/lib/garmin/firestorePublication";
import { createGarminFirestoreStaging, createGarminFirestoreStagingReader } from "../../src/lib/garmin/firestoreStaging";
import { createGarminFirestoreAcquisition } from "../../src/lib/garmin/firestoreState";
import { createGarminGcsParts } from "../../src/lib/garmin/gcsParts";
import { createGarminManualWorkoutSync } from "../../src/lib/garmin/manualWorkoutSync";
import type { GarminStagingContext } from "../../src/lib/garmin/staging";

export const pilotLimits = Object.freeze({
  attempts: 10, retries: 1, pages: 4, pageSize: 20, windowDays: 2,
  responseBytes: 4 * 1024 * 1024, transferredBytes: 8 * 1024 * 1024, durationMs: 30_000,
});
type SyncDeps = Parameters<typeof createGarminManualWorkoutSync>[0];
type PartsConfig = Parameters<typeof createGarminGcsParts>[0];
type PublicationConfig = Parameters<typeof createGarminFirestorePublication>[0];

export function composeGarminHostedWorker(config: {
  firestore: Pick<Firestore, "doc" | "collection" | "runTransaction">;
  scope: GarminScope;
  policyVersion: string;
  target: { activityId: string; startsLocal: string; startsUtc: string; end: string };
  cloud: Pick<PartsConfig, "bucket" | "reader" | "writer" | "request">;
  credentials: GarminCredentialSource;
  transport: GarminTransport;
  keys: SyncDeps["keys"];
  decode: SyncDeps["decode"];
  history: Pick<PublicationConfig, "history" | "nativeWorkout">;
  maxInvocations: number;
  /** One server-enrolled ID limits an approved live policy to one durable admission. */
  singleSyncId?: string;
  expectedBinding?: GarminBinding;
}) {
  const { scope, firestore, target, policyVersion } = config;
  const now = Date.now;
  const base = { scope, firestore, now, approved: true, expectedBinding: config.expectedBinding,
    expectedClaimVersions: config.expectedBinding && [...config.keys.keys()] } as const;
  const acquisition = { ...base, role: "acquisition", principal: "acquisition" } as const;
  const { admission, retry, discovery, candidates } = createGarminFirestoreAcquisition(acquisition);
  const control = createGarminFirestoreManualControl({ ...base, role: "control", principal: "control",
    policyVersion, limits: pilotLimits, windowDays: pilotLimits.windowDays, fixedEndDate: target.end,
    maxInvocations: config.maxInvocations });
  const queue = createGarminFirestoreManualQueue(acquisition);
  const authorize = async (context: GarminStagingContext) => {
    context.signal.throwIfAborted();
    const snapshot = await admission.inspect(context.authority);
    context.signal.throwIfAborted();
    const time = now();
    if (time >= context.deadline) throw new GarminFailure("deadline");
    assertGarminAdmission(context.authority, snapshot, time, context.binding);
    return true;
  };
  if (!config.cloud.writer) throw new GarminFailure("policy");
  const cloud = { ...config.cloud, scope, now, approved: true, authorize } as const;
  const reader = createGarminFirestoreStagingReader({ ...base, role: "reader", principal: cloud.reader.principal, authorize },
    createGarminGcsParts({ ...cloud, writer: undefined }));
  const staging = createGarminFirestoreStaging({ ...base, role: "staging", principal: config.cloud.writer.principal, authorize },
    reader, createGarminGcsParts(cloud));
  const publication = createGarminFirestorePublication({ ...base, ...config.history, role: "publication", principal: "publication", authorize,
    publicationAcknowledged: times => console.info("Garmin pilot publication acknowledgement", times) });
  const sync = createGarminManualWorkoutSync({
    ownerUid: scope.uid, keys: config.keys, control, clock: { now, random: Math.random }, admission, discovery, candidates,
    client: new GarminClient(scope, config.credentials, config.transport, retry), decode: config.decode, staging,
    stagedDetail: { authorize, storage: reader }, publication, authorizeStage: authorize,
    queue: {
      ...queue,
      async pending(context, limit) {
        const pending = await queue.pending(context, limit);
        const exact = pending.items.filter(item => item.activityId === target.activityId &&
          item.startTimeLocal.replace("T", " ") === target.startsLocal && item.startTimeGMT.replace("T", " ") === target.startsUtc);
        if (pending.more || (exact.length !== 1 && !(pending.published && pending.items.length === 0))) throw new GarminFailure("continuity");
        return { ...pending, items: exact };
      },
    },
  });
  return {
    ...sync,
    command: ((action, requestId, signal, dispatchId) => {
      if (config.singleSyncId && (action === "resume" ||
          (action === "sync" && requestId !== config.singleSyncId) ||
          (action === "pause" && requestId === config.singleSyncId))) {
        throw new GarminFailure("policy");
      }
      return sync.command(action, requestId, signal, dispatchId);
    }) satisfies typeof sync.command,
  };
}
