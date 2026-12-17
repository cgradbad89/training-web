// Local composition only. No startup, default credentials, network port, or raw FIT decoder.
import { Buffer } from "node:buffer";
import { verify, type KeyObject } from "node:crypto";
import type { GarminTransport } from "../../src/lib/garmin/client";
import { readAssociatedWorkouts } from "../../src/lib/garmin/providerResponses";
import { createPrivateWorkoutProvider, type PrivateWorkoutProviderPin } from "../../src/lib/garmin/privateWorkoutProvider.server.ts";
import { acquisitionScope, digestAcquisition, validAcquisitionProfile } from "./acquisitionEvidence.mts";
import { decodeCompactWorkout } from "./compactWorkoutEnvelope.mts";
import { createDurablePrivateImport, PRIVATE_IMPORT_TARGET, privateImportObjectKey, validPrivateImportRetry, type PrivateImportRetry, type ImportPin, type PrivateImportStore } from "./durableImport.mts";
import { createDurableImportBudget, durableProviderAuthorityDigest } from "./durableImportBudget.mts";
import { createOwnerWorkerIngress } from "./ownerIngress.mts";
import { createPrivateObjectWitness } from "./privateObjectWitness.mts";

const required = ["associated", "detail", "fit", "token"] as const;
const deny = () => Error("Private worker is not qualified");
const maxObservationMs = 15 * 60_000;
type Provider = ReturnType<typeof createPrivateWorkoutProvider>;
type GcsPorts = Pick<Parameters<typeof createPrivateObjectWitness>[0], "issueCreateToken" | "issueReadToken" | "request" | "onWriteFailure" | "signal">;

export type LocalOwnerWorkerCandidate = Readonly<{
  pin: ImportPin;
  retry?: PrivateImportRetry;
  signature: Uint8Array;
  manifestSignature: Uint8Array;
  importPublicKey: KeyObject;
  permitPublicKey: KeyObject;
  provider: PrivateWorkoutProviderPin;
  workoutStartMs: number;
  observeUntil: number;
  store: PrivateImportStore;
  // Additional veto only, never an alternative to #144 durable verification.
  canReportCompletion?(signal: AbortSignal): Promise<boolean>;
  verifyWorkload: Parameters<typeof createOwnerWorkerIngress>[0]["verifyWorkload"];
  providerSend: GarminTransport;
  readSyntheticOrApprovedKey: (signal: AbortSignal) => Promise<string>;
  // Trusted decoder/normalizer adapter, independently reviewed against its own limits.
  // The factory passes the sole metered capability, no raw transport, ledger or persistence ports.
  acquireCompact(provider: Provider, signal: AbortSignal): Promise<Uint8Array>;
  gcs: Readonly<GcsPorts>;
}>;

/** Separately domain-signed by the independently verified import authority. */
export function localOwnerWorkerManifest(pin: ImportPin, workoutStartMs: number, observeUntil: number,
  permitPublicKey: KeyObject, credential: Pick<PrivateWorkoutProviderPin, "credentialDigest" | "keyExpiresAt">, retry?: PrivateImportRetry) {
  return Buffer.from(JSON.stringify([
    "training-web-private-worker-config-v2", PRIVATE_IMPORT_TARGET.project, PRIVATE_IMPORT_TARGET.database,
    PRIVATE_IMPORT_TARGET.operation, ...JSON.parse(acquisitionScope(pin)) as unknown[],
    workoutStartMs, observeUntil, digestAcquisition(permitPublicKey.export({ type: "spki", format: "der" })),
    credential.credentialDigest, credential.keyExpiresAt,
    ...(retry ? ["one-time-retry-v1", retry.priorSnapshotDigest, retry.priorObjectKey] : []),
  ]), "utf8");
}

export function createLocalOwnerWorker(candidate?: LocalOwnerWorkerCandidate, now = Date.now) {
  if (!candidate) return async (_request: Request) => {
    void _request;
    return Response.json({ state: "disabled" }, { status: 503, headers: { "cache-control": "private, no-store" } });
  };

  const { pin: requested, retry, signature, manifestSignature, importPublicKey, permitPublicKey, provider: approval, workoutStartMs,
    observeUntil, store, verifyWorkload, providerSend, readSyntheticOrApprovedKey, acquireCompact,
    gcs: { issueCreateToken, issueReadToken, request: objectRequest, onWriteFailure, signal } } = candidate;
  if ((retry !== undefined && !validPrivateImportRetry(retry)) || !validAcquisitionProfile(requested.acquisition) ||
      requested.acquisition.steps.length !== required.length ||
      !required.every((step, i) => requested.acquisition!.steps[i] === step) ||
      requested.acquisition.authorityDigest !== durableProviderAuthorityDigest(approval) ||
      Object.hasOwn(approval, "discovery") || approval.maxAttempts !== required.length ||
      !/^[1-9][0-9]{0,18}$/.test(requested.workout) || BigInt(requested.workout) > BigInt("9223372036854775807") ||
      !Number.isSafeInteger(workoutStartMs) || workoutStartMs < Date.UTC(2000, 0, 1) || workoutStartMs >= Date.UTC(2100, 0, 1) ||
      !Number.isSafeInteger(observeUntil) || observeUntil <= requested.cutoff || observeUntil - requested.cutoff > maxObservationMs ||
      importPublicKey?.type !== "public" || importPublicKey.asymmetricKeyType !== "ed25519" ||
      permitPublicKey?.type !== "public" || permitPublicKey.asymmetricKeyType !== "ed25519" || importPublicKey.equals(permitPublicKey) ||
      typeof verifyWorkload !== "function" || typeof providerSend !== "function" || typeof acquireCompact !== "function" ||
      typeof readSyntheticOrApprovedKey !== "function" || typeof store?.run !== "function" ||
      typeof issueCreateToken !== "function" || typeof issueReadToken !== "function" || typeof objectRequest !== "function" ||
      !(manifestSignature instanceof Uint8Array) || manifestSignature.byteLength !== 64 ||
      !verify(null, localOwnerWorkerManifest(requested, workoutStartMs, observeUntil, permitPublicKey, approval, retry),
        importPublicKey, Buffer.from(manifestSignature))) throw deny();

  const pin = Object.freeze({ ...requested, acquisition: Object.freeze({
    authorityDigest: requested.acquisition.authorityDigest, steps: Object.freeze([...requested.acquisition.steps]),
  }) });
  const provider = Object.freeze({ ...approval, authority: Object.freeze({ ...approval.authority }),
    continuityKey: Uint8Array.from(approval.continuityKey) });
  const selected = Object.freeze({ workoutId: pin.workout, startMs: workoutStartMs });
  const budget = createDurableImportBudget({ pin, expected: provider, store, now });
  // A signed retry must reuse the predecessor's exact immutable key, not generate a second object.
  const objectName = retry?.priorObjectKey ?? privateImportObjectKey(pin);
  const witness = createPrivateObjectWitness({ key: objectName, cutoff: pin.cutoff,
    reconcileUntil: observeUntil, maxNormalizedBytes: 512, now, issueCreateToken,
    issueReadToken, request: objectRequest, onWriteFailure, signal });

  const ledger = createDurablePrivateImport<Uint8Array>({
    pin, retry, signature: Buffer.from(signature), publicKey: importPublicKey, store, now, acquisitionBudget: budget,
    ports: {
      async acquire(active) {
        const window = pin.cutoff - now();
        if (acquisitionScope(active) !== acquisitionScope(pin) || !Number.isSafeInteger(window) ||
            window < 1 || window > 30_000) throw deny();
        const signal = AbortSignal.timeout(window);
        const metered = createPrivateWorkoutProvider(provider, {
          now, readSecret: readSyntheticOrApprovedKey, send: providerSend, ledger: budget,
        });
        const associatedUrl = "https://personal.connectapi.garmin.com/activity-service/activity/" + pin.workout + "/workouts";
        let associationVerified = false;
        let associationRejected = false;
        const guarded: Provider = Object.freeze({ credentials: metered.credentials, transport: (async input => {
          if (associationRejected || signal.aborted || now() >= pin.cutoff) throw deny();
          const observed = await metered.transport(input);
          if (input.url !== associatedUrl || input.method !== "GET") return observed;
          try {
            const parts: Uint8Array[] = [];
            // The metered adapter proves status, content type, complete stream and per-step bytes.
            for await (const part of observed.body) parts.push(part);
            const exact = Buffer.concat(parts);
            if (signal.aborted || now() >= pin.cutoff || readAssociatedWorkouts(exact).length !== 0) throw deny();
            associationVerified = true;
            // Supply the actual canonical-evidence source bytes, not a synthesized [].
            return { ...observed, body: (async function* () {
              if (signal.aborted || now() >= pin.cutoff) throw deny();
              yield exact;
            })() };
          } catch {
            associationRejected = true;
            observed.close();
            throw deny();
          }
        }) satisfies GarminTransport });
        const bytes = await acquireCompact(guarded, signal);
        if (!associationVerified || associationRejected) throw deny();
        if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > 512) throw deny();
        const snapshot = Uint8Array.from(bytes);
        decodeCompactWorkout(selected, snapshot); // Require exact canonical bytes, pin and compact format.
        signal.throwIfAborted();
        if (now() >= pin.cutoff || !await budget.seal(snapshot, signal) || !budget.acknowledgedSeal(snapshot)) throw deny();
        return snapshot;
      },
      create: witness.create,
      stat: witness.stat,
    },
  });
  const check = candidate.canReportCompletion;
  const ingress = createOwnerWorkerIngress({ pin, permitKey: permitPublicKey, verifyWorkload, ledger: {
    import: ledger.import,
    async status(input, signal) {
      const result = await ledger.status(input);
      if (result.status === "published" && check && !await check(signal)) return { status: "quarantined" };
      return result;
    },
  } });
  return async (incoming: Request) => {
    const t = now();
    if (!Number.isSafeInteger(t) || t < 0 || t >= observeUntil) {
      return Response.json({ state: "partial", issue: "review" },
        { status: 503, headers: { "cache-control": "private, no-store" } });
    }
    return ingress(incoming);
  };
}
