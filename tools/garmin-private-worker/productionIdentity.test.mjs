import { createHash, generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {
  createProductionWorkloadVerifier, createProductionGooglePorts, productionRuntimePrincipal,
} from "./productionIdentity.mts";
import { privateWorkerAudience, privateWorkerInvoker } from "../../src/lib/garmin/privateWorkerTransportIdentity.server.ts";

const instant = 1_800_000_000_000;
const timestamp = instant / 1000;
const signal = () => new AbortController().signal;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const { privateKey: otherKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "dummy-kid", alg: "RS256", use: "sig" };
const baseClaims = {
  iss: "https://accounts.google.com", aud: privateWorkerAudience, sub: "101593071715521203217",
  email: privateWorkerInvoker, email_verified: true, iat: timestamp - 10, exp: timestamp + 100,
};
const kidHeader = { alg: "RS256", kid: jwk.kid, typ: "JWT" };
const kms = "https://www.googleapis.com/oauth2/v3/certs";
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function jwt({ claims = baseClaims, header = kidHeader, key = privateKey } = {}) {
  const payload = encode(header) + "." + encode(claims);
  return payload + "." + sign("RSA-SHA256", Buffer.from(payload), key).toString("base64url");
}
test("exact local Google public-key shape verifies and returns only pins", async () => {
  const calls = [];
  const verify = createProductionWorkloadVerifier({
    now: () => instant, request: async (url, init) => { calls.push([url, init]); return Response.json({ keys: [jwk] }); },
  });
  assert.equal(calls.length, 0);
  assert.deepEqual(await verify(jwt({ claims: { ...baseClaims, unused: true } }), privateWorkerAudience, signal()), baseClaims);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], kms);
  assert.equal(calls[0][1].redirect, "error");
  assert.equal(calls[0][1].credentials, "omit");
  assert.equal(calls[0][1].headers, undefined);
});
test("wrong workload or unsupported JOSE fails before I/O", async () => {
  let count = 0;
  const verify = createProductionWorkloadVerifier({ now: () => instant, request: async () => { count++; throw new Error(); } });
  const badClaims = [
    { aud: ["other", privateWorkerAudience] }, { sub: "2" }, { exp: timestamp },
    { email_verified: "true" }, { email: "bad" }, { iss: "https://example.net" },
    { iat: timestamp + 1 }, { exp: timestamp + 3601 }, { nbf: timestamp + 1 },
  ];
  for (const claims of badClaims) assert.equal(await verify(jwt({ claims: { ...baseClaims, ...claims } }), privateWorkerAudience, signal()), undefined);
  for (const header of [{ alg: "none" }, { jku: "https://example.net" }, { crit: ["none"] }]) {
    assert.equal(await verify(jwt({ header: { ...kidHeader, ...header } }), privateWorkerAudience, signal()), undefined);
  }
  assert.equal(await verify(jwt(), "https://example.net", signal()), undefined);
  assert.equal(await verify("broken", privateWorkerAudience, signal()), undefined);
  assert.equal(await verify(jwt(), privateWorkerAudience, AbortSignal.abort()), undefined);
  assert.equal(count, 0);
});
test("wrong signature, missing/duplicate key, non-200 and oversize fail closed", async () => {
  for (const [token, response] of [
    [jwt({ key: otherKey }), () => Response.json({ keys: [jwk] })],
    [jwt(), () => Response.json({ keys: [] })],
    [jwt(), () => Response.json({ keys: [jwk, jwk] })],
    [jwt(), () => new Response(null, { status: 302 })],
    [jwt(), () => new Response("x".repeat(32769))],
  ]) {
    const verify = createProductionWorkloadVerifier({ now: () => instant, request: async () => response() });
    assert.equal(await verify(token, privateWorkerAudience, signal()), undefined);
  }
});
test("abort fences a late key retrieval even with transport ignoring signal", async () => {
  const controller = new AbortController();
  let release;
  const verify = createProductionWorkloadVerifier({
    now: () => instant, request: () => new Promise((resolve) => { release = resolve; }),
  });
  const pending = verify(jwt(), privateWorkerAudience, controller.signal);
  controller.abort();
  assert.equal(await pending, undefined);
  release(Response.json({ keys: [jwk] }));
});
const metadata = "http://metadata.google.internal/computeMetadata/v1/";
const tokenEndpoint = metadata + "instance/service-accounts/" + productionRuntimePrincipal + "/token";
const numericResource = "projects/969397424975/secrets/garmin-private-synthetic-reference/versions/3";
const secretEndpoint = "https://secretmanager.googleapis.com/v1/" + numericResource + ":access";
const plaintext = "123456789"; // Standard CRC32C check input; no credentials whatsoever.
const expectedPin = { resource: numericResource, sha256: createHash("sha256").update(plaintext).digest("hex"), cutoff: instant + 1000 };
const runtimeToken = "synthetic_runtime_token";
const storageToken = "synthetic_storage_token";
function stub({ principal = productionRuntimePrincipal, payload = {}, onSecret, signalCheck, expireTime } = {}) {
  const calls = [];
  const ports = createProductionGooglePorts({ now: () => instant, request: async (url, init) => {
    calls.push([url, init]);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    if (url.startsWith(metadata)) {
      assert.equal(init.headers["Metadata-Flavor"], "Google");
      const headers = { "Metadata-Flavor": "Google" };
      const lookup = {
        "project/project-id": "malignant-metro", "project/numeric-project-id": "969397424975",
        "instance/region": "projects/969397424975/regions/us-east1",
        "instance/service-accounts/default/email": principal,
      };
      if (url === tokenEndpoint) return Response.json({ access_token: runtimeToken, token_type: "Bearer", expires_in: 300 }, { headers });
      const value = lookup[url.slice(metadata.length)];
      assert.ok(value);
      return new Response(value, { headers });
    }
    assert.equal(init.headers.authorization, "Bearer " + runtimeToken);
    if (url === secretEndpoint) {
      if (onSecret) onSecret();
      assert.equal(init.method, undefined);
      return Response.json({ name: numericResource, payload: {
        data: Buffer.from(plaintext).toString("base64"), dataCrc32c: "3808858755",
        ...payload,
      }});
    }
    assert.match(url, /^https:\/\/iamcredentials\.googleapis\.com\/v1\/projects\/-\/serviceAccounts\/garmin-private-(reader|writer)@malignant-metro\.iam\.gserviceaccount\.com:generateAccessToken$/);
    assert.equal(init.method, "POST");
    if (signalCheck) signalCheck(init.signal);
    const scope = "https://www.googleapis.com/auth/devstorage." + (url.includes("-reader@") ? "read_only" : "read_write");
    assert.deepEqual(JSON.parse(init.body), { scope: [scope], lifetime: "570s" });
    return Response.json({ accessToken: storageToken, expireTime: expireTime ?? new Date(instant + 570_000).toISOString() });
  }});
  return { calls, ports };
}
test("R9 pinned scopes route each purpose explicitly; no fallback", async () => {
  const { calls, ports } = stub();
  assert.equal(calls.length, 0);
  await assert.rejects(ports.accessToken("other", signal()), { message: "Google identity operation denied" });
  assert.equal(calls.length, 0);
  assert.equal(await ports.accessToken("firestore", signal()), runtimeToken);
  assert.equal(calls.length, 5);
  assert.equal(await ports.accessToken("read-object", signal()), storageToken);
  assert.match(calls.at(-1)[0], /-reader@/);
  assert.equal(await ports.accessToken("create-object", signal()), storageToken);
  assert.match(calls.at(-1)[0], /-writer@/);
  const wrong = stub({ principal: privateWorkerInvoker });
  await assert.rejects(wrong.ports.accessToken("firestore", signal()));
  assert.equal(wrong.calls.length, 4);
  assert.ok(wrong.calls.every(([url]) => url !== tokenEndpoint));
});
test("numeric secret returns explicit verified bytes only, rejects scope and integrity mismatches", async () => {
  const { calls, ports } = stub();
  for (const pin of [
    { ...expectedPin, cutoff: instant },
    { ...expectedPin, resource: numericResource.replace("/3", "/latest") },
    { ...expectedPin, resource: numericResource.replace("969397424975", "999999999999") },
    { ...expectedPin, resource: numericResource.replace("garmin-private-", "other-") },
  ]) {
    await assert.rejects(ports.readSecret(pin, signal()), { message: "Google identity operation denied" });
    assert.equal(calls.length, 0);
  }
  const data = await ports.readSecret(expectedPin, signal());
  assert.equal(Buffer.from(data).toString(), plaintext);
  data.fill(0);
  assert.equal(calls.length, 6);
  assert.equal(calls[5][0], secretEndpoint);
  await assert.rejects(ports.readSecret({ ...expectedPin, sha256: "a".repeat(64) }, signal()));
  const crc = stub({ payload: { dataCrc32c: "0" } });
  await assert.rejects(crc.ports.readSecret(expectedPin, signal()));
  const wrong = stub({ principal: privateWorkerInvoker });
  await assert.rejects(wrong.ports.readSecret(expectedPin, signal()));
  assert.equal(wrong.calls.length, 4);
});
test("deadline/abort discards already-dispatched secret response and never retries", async () => {
  const controller = new AbortController();
  const { calls, ports } = stub({ onSecret: () => controller.abort() });
  await assert.rejects(ports.readSecret(expectedPin, controller.signal));
  assert.equal(calls.filter(([url]) => url === secretEndpoint).length, 1);
});
test("fixed metadata identity proof is read-only and obtains no token", async () => {
  const { calls, ports } = stub();
  assert.deepEqual(await ports.identifyRuntime(signal()), {
    projectId: "malignant-metro", projectNumber: "969397424975", region: "us-east1",
    serviceAccount: productionRuntimePrincipal,
  });
  assert.equal(calls.length, 4);
  assert.ok(calls.every(([url]) => url !== tokenEndpoint));
  const wrong = stub({ principal: privateWorkerInvoker });
  await assert.rejects(wrong.ports.identifyRuntime(signal()));
  assert.equal(wrong.calls.length, 4);
});

test("storage token issuance tolerates modest positive IAM skew without raising the hard remaining-lifetime ceiling", async () => {
  for (const offset of [570_000, 570_001, 570_200, 599_999, 600_000]) {
    const { calls, ports } = stub({ expireTime: new Date(instant + offset).toISOString() });
    assert.equal(await ports.accessToken("create-object", signal()), storageToken);
    assert.equal(calls.filter(([url]) => /:generateAccessToken$/.test(url)).length, 1);
  }
  for (const offset of [0, -1, 600_001]) {
    const { calls, ports } = stub({ expireTime: new Date(instant + offset).toISOString() });
    await assert.rejects(ports.accessToken("create-object", signal()), /denied/);
    assert.equal(calls.filter(([url]) => /:generateAccessToken$/.test(url)).length, 1);
  }
});
