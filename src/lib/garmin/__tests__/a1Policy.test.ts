// @vitest-environment node
import { expect, it } from "vitest";
import { eligibleStagingOrphan } from "../stagingCleanup";
import { keyBytes, livePins, namespace, policy, readProof } from "../../../../tools/garmin-hosted/live/policy.mts";
const root = "projects/114973194609/secrets/";
const env = { GARMIN_A1_CREDENTIAL_REF: root + "gar-live-api-key/versions/2",
  GARMIN_A1_PROOF_REF: root + "gar-live-continuity-proof/versions/3", GARMIN_A1_CURRENT_CLAIM: "c1",
  GARMIN_A1_CLAIM_REFS: JSON.stringify({ c1: root + "gar-live-claim-current/versions/1" }) };
const pins = livePins(env);
const proof = { uid: "fixture", namespace, policy, credentialRef: pins.credential, accountKey: "stable",
  claimRefs: Object.fromEntries(pins.claims), currentClaim: "c1", credentialVersion: "cred-v2", verifiedOutdoor: true, targetId: "123",
  startsLocal: "2026-11-30 23:00:00", startsUtc: "2026-12-01 04:00:00", fitSha256: "a".repeat(64),
  credentialDigest: "b".repeat(64), garminAccountDigest: "c".repeat(64), continuityKey: Buffer.alloc(32,1).toString("base64") };
it("accepts independent server pins and binds the November 30 local start across UTC midnight", () => {
  expect(readProof(JSON.stringify(proof), "fixture", pins)).toMatchObject({
    scope: { accountKey: "stable", namespace }, target: { activityId: "123", end: "2026-12-01" } });
});
it.each([
  { GARMIN_A1_PROOF_REF: undefined }, { GARMIN_A1_CREDENTIAL_REF: root + "gar-live-api-key/versions/latest" },
  { GARMIN_A1_PROOF_REF: env.GARMIN_A1_CREDENTIAL_REF }, { GARMIN_A1_CURRENT_CLAIM: "c2" },
  { GARMIN_A1_CLAIM_REFS: JSON.stringify({ c1: env.GARMIN_A1_CREDENTIAL_REF }) },
])("rejects missing, crossed and unpinned references", changes => {
  expect(() => livePins({ ...env, ...changes })).toThrow();
});
it.each([{ claimRefs: { c1: root + "gar-live-claim-current/versions/2" } }, { verifiedOutdoor: false }, { startsUtc: "2026-12-01 05:00:00" }, { uid: "other" },
  { credentialRef: root + "gar-live-api-key/versions/1" }, { currentClaim: "retired" }, { startsLocal: "2026-12-01 23:00:00" },
])("requires the independent proof to agree with deployment enrollment", changes => {
  expect(() => readProof(JSON.stringify({ ...proof, ...changes }), "fixture", pins)).toThrow();
});
it("rejects weak or malformed continuity and claim keys", () => {
  for (const value of ["x", Buffer.alloc(31).toString("base64"), "!!" + proof.continuityKey]) expect(() => keyBytes(value)).toThrow();
});


it("retains referenced, uncertain and young objects during the A1 rollback and orphan windows", () => {
  const hour = 3_600_000;
  const retention = { policyVersion: policy, minimumAgeMs: 24 * hour };
  const refs = { manifest: "absent", job: "absent", active: "absent", rollback: "absent" } as const;
  const row = { generation: "a".repeat(64), objectGeneration: "13", ordinal: 0, createdAt: hour, references: refs };
  expect(eligibleStagingOrphan(row, retention, 25 * hour - 1)).toBe(false);
  for (const reference of Object.keys(refs)) {
    for (const state of ["present", "unknown"]) {
      expect(eligibleStagingOrphan({ ...row, references: { ...refs, [reference]: state } }, retention, 73 * hour)).toBe(false);
    }
  }
  expect(eligibleStagingOrphan(row, retention, 73 * hour)).toBe(true);
});
