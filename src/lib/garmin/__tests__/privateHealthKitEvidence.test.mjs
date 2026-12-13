import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "vitest";
import { createPrivateHealthKitEvidenceVerifier } from "../privateHealthKitEvidence.server.ts";

const now = 1_800_000_000_000;
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const expected = {
  uid: "synthetic-owner", healthKitId: "A10ECE00-A00B-40CE-8F01-270B0D3090BE",
  accountKey: "fixture-account", namespace: "garmin-private-import",
  activityId: "9223372036854775807", command: "7960dc4d-5816-407a-bb74-bfbc3383a604",
};
const good = ["training-web/private-healthkit-evidence/v1", expected.uid, expected.healthKitId,
  "healthkit", "com.garmin.connect.mobile", "running", now - 3_602_000, now - 2_000, 8875.25,
  "a".repeat(64), now - 10, now + 1000, expected.accountKey, expected.namespace, expected.activityId, expected.command];
const verifier = createPrivateHealthKitEvidenceVerifier({ authorityKey: publicKey, now: () => now });
const envelope = (payload = good, key = privateKey) => {
  const raw = Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload));
  return raw.toString("base64url") + "." + sign(null, raw, key).toString("base64url");
};

test("pinned independent authority produces only exact frozen native evidence", () => {
  const record = verifier(envelope(), expected);
  assert.deepEqual(record, {
    uid: expected.uid, healthKitId: expected.healthKitId, source: "healthkit",
    sourceBundle: "com.garmin.connect.mobile", sport: "running", startMs: now - 3_602_000,
    endMs: now - 2_000, distanceM: 8875.25, revision: "a".repeat(64),
  });
  assert.ok(Object.isFrozen(record));
  assert.throws(() => createPrivateHealthKitEvidenceVerifier({ authorityKey: privateKey }));
});
test("signature, schema, canonical bytes and unsigned mirror spoof fail closed", () => {
  assert.equal(verifier(envelope(good, other.privateKey), expected), undefined);
  const [body, signature] = envelope().split(".");
  const edited = [...good]; edited[8] = 8876.25;
  assert.equal(verifier(Buffer.from(JSON.stringify(edited)).toString("base64url") + "." + signature, expected), undefined);
  assert.equal(verifier(body + "=." + signature, expected), undefined);
  assert.equal(verifier(envelope(JSON.stringify(good, null, 2)), expected), undefined);
  assert.equal(verifier(envelope("\uFEFF" + JSON.stringify(good)), expected), undefined);
  assert.equal(verifier(envelope([...good, publicKey.export({ format: "jwk" })]), expected), undefined);
  assert.equal(verifier({ ...expected, source: "healthkit", sourceBundle: good[4] }, expected), undefined);
});
test("no portability across owners, exact native UUIDs, Garmin bindings or commands", () => {
  for (const [key, value] of Object.entries({
    uid: "other", healthKitId: expected.healthKitId.toLowerCase(), accountKey: "other",
    namespace: "other", activityId: "1", command: "52fc8dea-e3e9-457d-93fd-aab5e9a2b72d",
  })) assert.equal(verifier(envelope(), { ...expected, [key]: value }), undefined, key);
  assert.equal(verifier(envelope(), { ...expected, activityId: "9223372036854775808" }), undefined);
});
test("freshness, immutable revision and qualified provenance fail closed", () => {
  for (const [index, value] of [
    [0, "other-domain"], [3, "firestore"], [4, "com.garmin.connect.mobile.spoof"], [5, "cycling"],
    [6, now], [7, now], [8, 0], [9, "0".repeat(64)], [10, now + 1], [11, now], [11, now + 300_000],
  ]) {
    const bad = [...good]; bad[index] = value;
    assert.equal(verifier(envelope(bad), expected), undefined, index);
  }
});
