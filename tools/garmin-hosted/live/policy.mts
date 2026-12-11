import { isDeepStrictEqual } from "node:util";
import { GarminFailure, opaque } from "../../../src/lib/garmin/execution";
import { activityId } from "../../../src/lib/garmin/providerResponses";

export const project = "training-web-gar-pilot-7q2k6m";
export const bucket = "training-web-gar-live-01-114973194609";
export const policy = "gar-live-01-a1-v1";
export const namespace = "garmin-personal-workouts-v1";
export const commandId = "6eec5fc7-3e79-4f8c-b6b2-a48095fd288a";
const secrets = "projects/114973194609/secrets/";

function required(test: unknown): asserts test {
  if (!test) throw new GarminFailure("policy");
}

function pinned(value: unknown, name: string): string {
  const prefix = secrets + name + "/versions/";
  required(typeof value === "string" && value.startsWith(prefix) && /^[1-9]\d{0,15}$/.test(value.slice(prefix.length)));
  return value;
}

export function livePins(env: NodeJS.ProcessEnv) {
  const credential = pinned(env.GARMIN_A1_CREDENTIAL_REF, "gar-live-api-key");
  const proof = pinned(env.GARMIN_A1_PROOF_REF, "gar-live-continuity-proof");
  const current = env.GARMIN_A1_CURRENT_CLAIM;
  const ring: unknown = JSON.parse(env.GARMIN_A1_CLAIM_REFS ?? "null");
  required(opaque(current) && ring && typeof ring === "object" && !Array.isArray(ring) && Object.hasOwn(ring, current));
  const entries = Object.entries(ring);
  required(entries.length <= 16);
  const claims = new Map(entries.map(([version, ref]) => {
    required(/^[a-zA-Z0-9_-]{1,64}$/.test(version));
    return [version, pinned(ref, version === current ? "gar-live-claim-current" : "gar-live-claim-previous-" + version)];
  }));
  return { credential, proof, claims, current };
}

export function keyBytes(encoded: unknown) {
  required(typeof encoded === "string");
  const key = Buffer.from(encoded, "base64");
  required(key.length >= 32 && key.length <= 128 && key.toString("base64") === encoded);
  return key;
}

export function readProof(text: string, uid: string, pins: ReturnType<typeof livePins>) {
  const p = JSON.parse(text);
  required(p && p.uid === uid && p.namespace === namespace && p.policy === policy && p.credentialRef === pins.credential &&
    opaque(p.accountKey) && opaque(p.credentialVersion) && p.currentClaim === pins.current &&
    isDeepStrictEqual(p.claimRefs, Object.fromEntries(pins.claims)) &&
    p.verifiedOutdoor === true && typeof p.startsLocal === "string" &&
    /^2026-11-30 (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(p.startsLocal));
  const utc = new Date(p.startsLocal.replace(" ", "T") + "-05:00").toISOString().slice(0, 19).replace("T", " ");
  required(utc === p.startsUtc && [p.fitSha256, p.credentialDigest, p.garminAccountDigest].every(
    v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)));
  return {
    scope: { uid, namespace, accountKey: String(p.accountKey), category: "workouts" } as const,
    target: { activityId: activityId(p.targetId), startsLocal: p.startsLocal as string, startsUtc: utc, end: "2026-12-01" },
    credentialVersion: String(p.credentialVersion), continuityKey: keyBytes(p.continuityKey),
    credentialDigest: String(p.credentialDigest), garminAccountDigest: String(p.garminAccountDigest), fitSha256: String(p.fitSha256),
  };
}
