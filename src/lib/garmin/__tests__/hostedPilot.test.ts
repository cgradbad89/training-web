// @vitest-environment node

import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { composeGarminHostedWorker } from "../../../../tools/garmin-hosted/composition.mts";
import { createGarminA1Acquisition } from "../../../../tools/garmin-hosted/liveAcquisition.mts";
import { claimKeyVersion, credentialVersion, fixtureCredential, syntheticDecoder, syntheticTransport, target } from
  "../../../../tools/garmin-hosted/synthetic.mts";
import { garminDigest } from "../firestoreState";
import { scope } from "./fixtures";
import { manualRequest, manualWorld } from "./manualWorkoutFixtures";
import { TRAINING_WEB_OWNER_EMAIL } from "../../trainingAuthorization";

describe("Hosted Garmin qualification composition", () => {
  it("uses SDK-free generated input and replays the one admitted command without more work", async () => {
    const world = manualWorld();
    const binding = { ...scope, credentialVersion, claimKeyVersion };
    world.db.rows.set(world.bindingRef, {
      binding, continuity: binding, claimKeyVersions: [claimKeyVersion],
      owner: { uid: scope.uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true },
    });
    const transport = vi.fn(syntheticTransport);
    const requestId = manualRequest(1);
    const worker = composeGarminHostedWorker({
      firestore: world.db.firestore, scope, target,
      policyVersion: "fixture-only", maxInvocations: 1, singleSyncId: requestId,
      cloud: {
        bucket: "training-fixture-dedicated",
        reader: { principal: "reader", accessToken: async () => "reader-token" },
        writer: { principal: "writer", accessToken: async () => "writer-token" },
        request: world.objectRequests as unknown as typeof fetch,
      },
      credentials: { read: async (_, version) => ({ version, apiKey: fixtureCredential }) },
      keys: new Map([[claimKeyVersion, Buffer.alloc(32, 91)]]),
      decode: syntheticDecoder(0), transport,
      history: { history: () => ({ revision: "isolated", candidateIds: [], complete: true, hasOwnerConflicts: false }),
        nativeWorkout: () => undefined },
    });
    const signal = new AbortController().signal;
    await expect(Promise.resolve().then(() => worker.command("sync", manualRequest(2), signal))).rejects.toMatchObject({ code: "policy" });
    await expect(Promise.resolve().then(() => worker.command("resume", manualRequest(3), signal))).rejects.toMatchObject({ code: "policy" });
    expect(transport).not.toHaveBeenCalled();
    const status = await worker.command("sync", requestId, signal);
    expect(status).toMatchObject({ state: "completed" });
    expect(transport).toHaveBeenCalledTimes(6);
    const objects = world.objectRequests.mock.calls.length;
    expect(objects).toBeGreaterThan(1);
    const headers = (method: string) => world.objectRequests.mock.calls.filter(([, init]) => init.method === method)
      .map(([, init]) => new Headers(init.headers).get("Authorization"));
    expect(new Set(headers("POST"))).toEqual(new Set(["Bearer writer-token"]));
    expect(new Set(headers("GET"))).toEqual(new Set(["Bearer reader-token"]));
    expect(await worker.command("sync", requestId, signal)).toEqual(status);
    expect(transport).toHaveBeenCalledTimes(6);
    expect(world.objectRequests).toHaveBeenCalledTimes(objects);
    expect([...world.db.rows.keys()].every(key => key.startsWith(world.root + "/"))).toBe(true);
    expect(world.db.rows.get(world.root + "/manualCommands/" + garminDigest([scope.namespace, scope.accountKey, requestId])))
      .toMatchObject({ action: "sync" });
  });
});

it("holds a mismatched credential or token account before forwarding any provider call", async () => {
  const continuityKey = Buffer.alloc(32, 7);
  const digest = (value: string) => createHmac("sha256", continuityKey).update(JSON.stringify(value)).digest("hex");
  const send = vi.fn(syntheticTransport).mockResolvedValue({
    status: 200, headers: new Headers(), body: (async function* () {})(), close() {},
  });
  const secret = vi.fn(async () => "garmin-fixture-key");
  const { credentials, transport } = createGarminA1Acquisition({
    scope, targetId: target.activityId, endDate: target.end, credentialVersion, continuityKey,
    credentialDigest: digest("garmin-fixture-key"), garminAccountDigest: digest("fixture-account"),
  }, secret, send);
  await expect(credentials.read(scope, "wrong-version")).rejects.toMatchObject({ code: "continuity" });
  expect(secret).not.toHaveBeenCalled();
  secret.mockResolvedValueOnce("wrong-credential");
  await expect(credentials.read(scope, credentialVersion)).rejects.toMatchObject({ code: "continuity" });
  await expect(credentials.read(scope, credentialVersion)).resolves.toMatchObject({ version: credentialVersion });
  const origin = "https://personal.connectapi.garmin.com";
  const token = (claim: string) => "Bearer fixture." + Buffer.from(JSON.stringify({ garmin_guid: claim })).toString("base64url") + ".sig";
  const request = { method: "GET", redirect: "error", signal: new AbortController().signal, accept: "application/json" } as const;
  await expect(transport({ ...request, url: origin + "/activity-service/activity/" + target.activityId,
    authorization: token("unrelated-account") })).rejects.toMatchObject({ code: "continuity" });
  await expect(transport({ ...request, url: origin + "/activity-service/activity/42",
    authorization: token("fixture-account") })).rejects.toMatchObject({ code: "policy" });
  await expect(transport({ ...request, url: origin + "/activitylist-service/activities/search/activities?startDate=2024-11-06&endDate=2024-11-08",
    authorization: token("fixture-account") })).rejects.toMatchObject({ code: "policy" });
  expect(send).not.toHaveBeenCalled();
  await expect(transport({ ...request, url: origin + "/activity-service/activity/" + target.activityId,
    authorization: token("fixture-account") })).resolves.toMatchObject({ status: 200 });
  expect(send).toHaveBeenCalledTimes(1);
});
