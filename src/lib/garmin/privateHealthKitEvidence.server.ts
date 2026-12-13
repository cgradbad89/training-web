import { verify, type KeyObject } from "node:crypto";

const domain = "training-web/private-healthkit-evidence/v1";
const bundle = "com.garmin.connect.mobile";
const maxWindowMs = 5 * 60_000;
const maxEnvelopeLength = 1536;
const maxActivityId = "9223372036854775807";

export type NativeEvidenceBinding = Readonly<{
  uid: string;
  healthKitId: string;
  accountKey: string;
  namespace: string;
  activityId: string;
  command: string;
}>;

type NativeEvidence = Readonly<{
  uid: string; healthKitId: string; source: "healthkit"; sourceBundle: typeof bundle; sport: "running";
  startMs: number; endMs: number; distanceM: number; revision: string;
}>;

const label = /^[A-Za-z0-9_-]{1,128}$/;
const healthKitUuid = /^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;
const commandUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const decimal = /^[1-9][0-9]{0,18}$/;
const revisionDigest = /^[a-f0-9]{64}$/;
const payloadFields = 16;

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function match(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}
function validActivityId(value: unknown): value is string {
  return match(value, decimal) && (value.length < 19 || value <= maxActivityId);
}
function decode(value: string): Buffer {
  const data = Buffer.from(value, "base64url");
  if (data.toString("base64url") !== value) throw Error("Invalid native evidence");
  return data;
}

/**
 * A detached signature proves who vouched for this exact, point-in-time tuple. It is not
 * Apple/device attestation. The supplied public key must be pinned from an independent
 * controlled evidence authority, never from the request, envelope or owner-writable mirror.
 * The caller pins the exact private Garmin binding and separately enforces durable replay.
 */
export function createPrivateHealthKitEvidenceVerifier({ authorityKey, now = Date.now }: Readonly<{
  authorityKey: KeyObject;
  now?: () => number;
}>) {
  if (authorityKey.type !== "public" || authorityKey.asymmetricKeyType !== "ed25519") {
    throw Error("Invalid native evidence authority");
  }

  return (envelope: unknown, expected: NativeEvidenceBinding): NativeEvidence | undefined => {
    try {
      const { uid, healthKitId, accountKey, namespace, activityId, command } = expected;
      if (!match(uid, label) || !match(healthKitId, healthKitUuid) || !match(accountKey, label) ||
          !match(namespace, label) || !validActivityId(activityId) || !match(command, commandUuid) ||
          typeof envelope !== "string" || envelope.length > maxEnvelopeLength) return undefined;
      const signed = /^([A-Za-z0-9_-]{1,1449})\.([A-Za-z0-9_-]{86})$/.exec(envelope);
      if (!signed) return undefined;
      const payload = decode(signed[1]);
      const signature = decode(signed[2]);
      if (signature.length !== 64 || !verify(null, payload, authorityKey, signature)) return undefined;
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(payload);
      const value: unknown = JSON.parse(raw);
      if (!Array.isArray(value) || value.length !== payloadFields || !Buffer.from(JSON.stringify(value), "utf8").equals(payload)) return undefined;
      const [tag, issuerUid, nativeId, source, sourceBundle, sport, startMs, endMs, distanceM, revision,
        issued, expires, boundAccount, boundNamespace, boundActivity, boundCommand] = value as unknown[];
      const at = now();
      if (tag !== domain || issuerUid !== uid || nativeId !== healthKitId || source !== "healthkit" ||
          sourceBundle !== bundle || sport !== "running" || boundAccount !== accountKey || boundNamespace !== namespace ||
          boundActivity !== activityId || boundCommand !== command ||
          !positiveInteger(at) || !positiveInteger(issued) || !positiveInteger(expires) || issued > at ||
          expires <= at || expires <= issued || expires - issued > maxWindowMs ||
          !positiveInteger(startMs) || !positiveInteger(endMs) || endMs <= startMs || endMs > issued ||
          typeof distanceM !== "number" || !Number.isFinite(distanceM) || distanceM <= 0 ||
          !match(revision, revisionDigest) || revision === "0".repeat(64)) return undefined;
      return Object.freeze({ uid, healthKitId, source, sourceBundle, sport, startMs, endMs, distanceM, revision });
    } catch { return undefined; }
  };
}
