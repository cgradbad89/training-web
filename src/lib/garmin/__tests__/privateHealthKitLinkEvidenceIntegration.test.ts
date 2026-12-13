import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { createPrivateHealthKitEvidenceVerifier } from "../privateHealthKitEvidence.server";
import { createPrivateHealthKitLink } from "../privateHealthKitLink.server";
import { createPrivateHealthKitLinkFirestore } from "../privateHealthKitLinkFirestore.server";
import { createPrivateHealthKitLinkPersistence } from "../privateHealthKitLinkPersistence.server";
import { createPrivateHealthKitLinkSession } from "../privateHealthKitLinkSession.server";

it("binds generated native evidence to the exact owner and command through the local REST-to-link stack", async () => {
  const now = Date.parse("2026-12-13T00:00:00Z");
  const healthKitId = "e220ece0-a00b-40ce-8f01-270b0d3090be";
  const activityId = "9223372036854775807";
  const command = "7960dc4d-5816-407a-bb74-bfbc3383a604";
  const uid = "fixture-owner";
  const scope = { uid, accountKey: "fixture", namespace: "private", category: "workouts" as const };
  const binding = { uid, healthKitId, activityId, accountKey: scope.accountKey, namespace: scope.namespace, command };
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const verifyNative = createPrivateHealthKitEvidenceVerifier({ authorityKey: publicKey, now: () => now });
  const metrics = { startMs: now - 3_602_000, endMs: now - 2000, distanceM: 8000 };
  const makeProof = (op: string) => {
    const bytes = Buffer.from(JSON.stringify([
      "training-web/private-healthkit-evidence/v1", uid, healthKitId, "healthkit", "com.garmin.connect.mobile",
      "running", metrics.startMs, metrics.endMs, metrics.distanceM, "a".repeat(64),
      now - 1, now + 60_000, scope.accountKey, scope.namespace, activityId, op,
    ]));
    return bytes.toString("base64url") + "." + sign(null, bytes, privateKey).toString("base64url");
  };
  let nativeProof = makeProof("52fc8dea-e3e9-457d-93fd-aab5e9a2b72d");
  const writes: string[] = [];
  const driver = createPrivateHealthKitLinkFirestore({ ownerUid: uid, deadline: now + 2000, now: () => now,
    token: async () => "fixture", signal: new AbortController().signal,
    request: async (url, init) => {
      const { documents, writes: mutations } = JSON.parse(String(init?.body));
      switch (String(url).split(":").at(-1)) {
        case "beginTransaction": return Response.json({ transaction: "AQ==" });
        case "rollback": return Response.json({});
        case "batchGet": {
          const [name] = documents;
          const value = name.includes("/authority/") ? "fixture-account" :
            name.includes("/verifiedNative/") ? nativeProof :
            name.includes("/verifiedDirect/") ? "fixture-direct" : undefined;
          return Response.json([value === undefined ? { missing: name } : {
            found: { name, updateTime: new Date(now).toISOString(), fields: { payload: { stringValue: JSON.stringify(value) } } },
          }]);
        }
        case "commit":
          for (const write of mutations) writes.push(write.update.name);
          return Response.json({ commitTime: new Date(now + 1).toISOString(), writeResults: mutations.map(() => ({})) });
        default: throw Error("Unexpected synthetic endpoint");
      }
    },
  });
  const store = createPrivateHealthKitLinkPersistence(driver, {
    verifyAccount: proof => proof === "fixture-account" ? scope : undefined,
    verifyNative: (proof, seenUid, id) => seenUid === uid && id === healthKitId ? verifyNative(proof, binding) : undefined,
    verifyDirect: (proof, pinned, id) => proof === "fixture-direct" && id === activityId
      ? { ...metrics, source: "direct-garmin", scope: pinned, activityId: id, revision: "direct-r1", sport: "running" }
      : undefined,
  });
  const linker = createPrivateHealthKitLink({
    store, owner: async () => ({ uid, emailVerified: true, email: TRAINING_WEB_OWNER_EMAIL }), key: Buffer.alloc(32, 128),
  });
  const session = createPrivateHealthKitLinkSession(Object.freeze(binding), linker);
  expect(await session.preview()).toEqual({ status: "unavailable" });
  expect(writes).toEqual([]);
  nativeProof = makeProof(command);
  const preview = await session.preview();
  if (preview.status !== "review") throw Error("Expected exact synthetic review");
  expect(await session.link({ confirmed: true, operation: "52fc8dea-e3e9-457d-93fd-aab5e9a2b72d", review: preview.review }))
    .toEqual({ status: "denied" });
  expect(writes).toEqual([]);
  expect(await session.link({ confirmed: true, operation: command, review: preview.review })).toEqual({ status: "linked", revision: 1 });
  expect(writes).toHaveLength(3);
  expect(writes.map(name => name.split("/").at(-2)).sort()).toEqual(["journal", "nativeHeads", "reverseClaims"]);
});
