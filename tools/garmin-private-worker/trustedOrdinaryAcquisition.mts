// Detached approved acquisition carrier: metered worker capability in, canonical compact bytes out.
import { Buffer } from "node:buffer";
import { verify, type KeyObject } from "node:crypto";
import type { GarminTransportResponse } from "../../src/lib/garmin/client.ts";
import type { createPrivateWorkoutProvider, PrivateWorkoutProviderPin } from "../../src/lib/garmin/privateWorkoutProvider.server.ts";
import { activityId, readActivityDetail, readAssociatedWorkouts, readToken } from "../../src/lib/garmin/providerResponses.ts";
import { acquisitionScope, acquisitionStepCaps, validAcquisitionProfile } from "./acquisitionEvidence.mts";
import { encodeCompactWorkout } from "./compactWorkoutEnvelope.mts";
import { PRIVATE_IMPORT_TARGET, type ImportPin } from "./durableImport.mts";
import { durableProviderAuthorityDigest } from "./durableImportBudget.mts";
import { createOrdinaryOutdoorFitDecoder } from "./ordinaryFitDecode.mts";

const origin = "https://personal.connectapi.garmin.com";
const steps = ["associated", "detail", "fit", "token"] as const;
const denied = () => Error("Private workout acquisition unavailable");
const wipe = (value: Uint8Array | undefined) => {
  try { value?.fill(0); } catch { /* Best-effort only; never log buffers or runtime diagnostics. */ }
};
const leaseMs = 30_000;
const workoutStart = (value: number) => Number.isSafeInteger(value) && value >= Date.UTC(2000, 0, 1) && value < Date.UTC(2100, 0, 1);

type MeteredProvider = ReturnType<typeof createPrivateWorkoutProvider>;

/** Distinct owner authorization, never inferred from a Garmin activity type or caller flags. */
export function trustedOutdoorConfirmationBytes(pin: ImportPin, startMs: number): Buffer {
  if (!workoutStart(startMs) || !validAcquisitionProfile(pin.acquisition) ||
      pin.acquisition.steps.length !== steps.length || !steps.every((step, i) => pin.acquisition!.steps[i] === step)) throw denied();
  return Buffer.from(JSON.stringify(["training-web-approved-ordinary-outdoor-v1",
    PRIVATE_IMPORT_TARGET.project, PRIVATE_IMPORT_TARGET.database, PRIVATE_IMPORT_TARGET.operation,
    acquisitionScope(pin), startMs, "outdoor", false, false]), "utf8");
}

export function createTrustedOrdinaryAcquisition(config: {
  pin: ImportPin; provider: PrivateWorkoutProviderPin; startMs: number;
  outdoorSignature: Uint8Array; outdoorPublicKey: KeyObject; now?: () => number;
}) {
  const { pin, provider, startMs, outdoorSignature, outdoorPublicKey, now = Date.now } = config;
  const id = activityId(pin.workout);
  const cutoff = pin.cutoff;
  if (!Number.isSafeInteger(cutoff) || cutoff < 1 ||
      provider.activityId !== id || provider.cutoff !== cutoff || provider.authority.uid !== pin.owner ||
      provider.authority.accountKey !== pin.account || provider.authority.category !== "workouts" ||
      provider.authority.executionId !== pin.dispatch || Object.hasOwn(provider, "discovery") ||
      provider.maxAttempts !== steps.length || pin.acquisition?.authorityDigest !== durableProviderAuthorityDigest(provider) ||
      outdoorPublicKey?.type !== "public" || outdoorPublicKey.asymmetricKeyType !== "ed25519" ||
      !(outdoorSignature instanceof Uint8Array) || outdoorSignature.byteLength !== 64 ||
      !verify(null, trustedOutdoorConfirmationBytes(pin, startMs), outdoorPublicKey, outdoorSignature)) throw denied();
  const decode = createOrdinaryOutdoorFitDecoder({ activityId: id, utcStartMs: startMs, cutoff });
  const authority = Object.freeze({ ...provider.authority });
  const version = provider.credentialVersion;
  const pinForEnvelope = Object.freeze({ workoutId: id, startMs });
  let spent = false;

  return async (metered: MeteredProvider, callerSignal: AbortSignal): Promise<Buffer> => {
    const began = now();
    const remaining = cutoff - began;
    if (spent || callerSignal.aborted || !Number.isSafeInteger(began) || !Number.isSafeInteger(remaining) ||
        remaining < 1 || remaining > leaseMs) throw denied();
    spent = true;
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(remaining)]);
    let latest = began;
    function live() {
      const t = now();
      if (signal.aborted || !Number.isSafeInteger(t) || t < latest || t >= cutoff) throw denied();
      latest = t;
      return t;
    }
    async function wait<T>(work: () => Promise<T>) {
      live();
      let listener = () => {};
      const abort = new Promise<never>((_resolve, reject) => {
        listener = () => reject(denied());
        signal.addEventListener("abort", listener, { once: true });
      });
      try {
        const result = await Promise.race([work(), abort]);
        live();
        return result;
      } finally { signal.removeEventListener("abort", listener); }
    }

    async function consume(step: typeof steps[number], method: "POST" | "GET", path: string,
      accept: string, authorization: string) {
      let response: GarminTransportResponse | undefined;
      const owned: Uint8Array[] = [];
      let length = 0;
      function close(value: GarminTransportResponse) {
        try { value.close(); } catch { /* Boundary never returns transport diagnostics. */ }
      }
      try {
        const cap = acquisitionStepCaps[step];
        const received = await wait(() => metered.transport({
          url: origin + path, method, authorization, accept, redirect: "error", signal,
        }).then(value => {
          if (signal.aborted) { close(value); throw denied(); }
          response = value;
          return value;
        }));
        if (received.status !== 200 || received.headers.get("content-type") !== accept) throw denied();
        const iterator = received.body[Symbol.asyncIterator]();
        for (;;) {
          const item = await wait(() => Promise.resolve(iterator.next()).then(entry => {
            // The reviewed metered transport yields owned mutable views; do not leave them behind on abort.
            try { live(); return entry; } catch {
              if (!entry.done && entry.value instanceof Uint8Array) wipe(entry.value);
              throw denied();
            }
          }));
          if (item.done) break;
          if (!(item.value instanceof Uint8Array)) throw denied();
          owned.push(item.value);
          length += item.value.byteLength;
          if (!item.value.byteLength || length > cap) throw denied();
        }
        if (!length) throw denied();
        live();
        return Buffer.concat(owned);
      } finally {
        owned.forEach(wipe);
        if (response) close(response);
      }
    }

    let archive: Buffer | undefined;
    try {
      async function exchange() {
        const secret = await wait(() => metered.credentials.read(authority, version));
        if (secret.version !== version || !/^[!-~]{1,4096}$/.test(secret.apiKey)) throw denied();
        const body = await consume("token", "POST", "/personalapitoken-service/personal-api/personal-api-key/token",
          "text/plain", "ApiKey " + secret.apiKey);
        try {
          const token = readToken(body, live());
          if (token.expiresAt < cutoff) throw denied();
          return "Bearer " + token.text;
        } finally { wipe(body); }
      }
      const token = await exchange();
      const path = "/activity-service/activity/" + id;
      const metadata = await consume("detail", "GET", path, "application/json", token);
      let detail;
      try { detail = readActivityDetail(metadata, id); } finally { wipe(metadata); }
      if (detail.typeKey !== "running" || detail.isOriginal !== true || detail.manualActivity !== false ||
          detail.timeZone !== "America/New_York" || Date.parse(detail.startTimeGMT + "Z") !== startMs) throw denied();

      const associatedBody = await consume("associated", "GET", path + "/workouts", "application/json", token);
      let associated;
      try { associated = readAssociatedWorkouts(associatedBody); } finally { wipe(associatedBody); }
      if (associated.length !== 0) throw denied();

      archive = await consume("fit", "GET", "/download-service/files/activity/" + id, "application/x-zip-compressed", token);
      live();
      const source = Object.freeze({ activityId: id, utcStartMs: startMs, environment: "outdoor" as const, manual: false, structured: false });
      const result = await decode({ original: { activityId: id, contentType: "application/x-zip-compressed", bytes: archive },
        detail, associated, source, signal });
      live();
      const compact = encodeCompactWorkout(pinForEnvelope, { ...source, workoutId: id }, result);
      live();
      return compact;
    } catch { throw denied(); } finally { wipe(archive); }
  };
}
