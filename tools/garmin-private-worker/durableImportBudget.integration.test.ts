// @vitest-environment node
import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createPrivateWorkoutProvider, type PrivateWorkoutProviderPin } from "../../src/lib/garmin/privateWorkoutProvider.server";
import type { GarminTransport } from "../../src/lib/garmin/client";
import { createDurableImportBudget, durableProviderAuthorityDigest, type AcquisitionBudgetRow } from "./durableImportBudget.mts";
import { digestAcquisition } from "./acquisitionEvidence.mts";
import { createDurablePrivateImport, type Doc, type ImportPin, type PrivateImportStore,
  type Receipt, type Witness } from "./durableImport.mts";

it("real offline provider adapter reserves and debits through the same durable admission before selecting an object", async () => {
  const now = 1000000;
  const key = "synthetic-fixture-key";
  const continuityKey = Buffer.alloc(32, 1);
  const digest = (value: string) => createHmac("sha256", continuityKey).update(JSON.stringify(value)).digest("hex");
  const base = {
    owner: "fixture_owner", account: "fixture_account", workout: "9001",
    command: "00000001-0000-4000-a000-000000000001", dispatch: "00000002-0000-4000-a000-000000000002",
    cutoff: now + 30_000,
  };
  const expected: PrivateWorkoutProviderPin = {
    authority: { uid: base.owner, accountKey: base.account, namespace: "fixture", category: "workouts",
      policyVersion: "v1", workerKey: "worker", fence: 1, executionId: base.dispatch },
    credentialVersion: "fixture-version", activityId: base.workout, garminAccountDigest: digest("fixture-guid"),
    cutoff: base.cutoff, keyExpiresAt: base.cutoff, continuityKey, credentialDigest: digest(key), maxAttempts: 3, maxBytes: 4096,
  };
  const pin: ImportPin = { ...base, acquisition: { authorityDigest: durableProviderAuthorityDigest(expected),
    steps: ["detail", "fit", "token"] } };
  const compact = new Uint8Array([1, 9, 8, 4]);
  const stamp = { seconds: 1000, nanoseconds: 0 };
  let receipt: Doc<Receipt> | undefined, marker: Doc<ImportPin> | undefined,
    witness: Doc<Witness> | undefined, budget: Doc<AcquisitionBudgetRow> | undefined;
  function set<T>(data: T) { return { data: structuredClone(data), create: stamp, update: stamp }; }
  const store: PrivateImportStore = {
    run: async (_owner, write, fn, cutoff) => fn({
      readReceipt: async () => receipt, readDispatch: async () => marker, readWitness: async () => witness,
      readAcquisitionBudget: async () => budget,
      createReceipt: data => { expect(write && cutoff === pin.cutoff && !receipt).toBe(true); receipt = set(data); },
      putReceipt: data => { expect(write && cutoff === pin.cutoff && !!receipt).toBe(true); receipt = set(data); },
      createDispatch: data => { expect(write && cutoff === pin.cutoff && !marker).toBe(true); marker = set(data); },
      createWitness: data => { expect(write && cutoff === pin.cutoff && !witness).toBe(true); witness = set(data); },
      createAcquisitionBudget: data => { expect(write && cutoff === pin.cutoff && !budget).toBe(true); budget = set(data); },
      putAcquisitionBudget: data => { expect(write && cutoff === pin.cutoff && !!budget).toBe(true); budget = set(data); },
    }),
  };
  const token = [Buffer.from('{"alg":"RS256"}'), Buffer.from(JSON.stringify({ garmin_guid: "fixture-guid", exp: 1100 })),
    Buffer.from("fixture")].map(bytes => bytes.toString("base64url")).join(".");
  const stepLengths = [Buffer.byteLength(token), 2, 3];
  const send = vi.fn<GarminTransport>(async request => {
    expect(receipt?.data.state).toBe("admitted");
    const n = send.mock.calls.length;
    expect(Object.keys(budget!.data.attempts)).toHaveLength(n);
    expect(budget?.data.bytes).toBe(stepLengths.slice(0, n - 1).reduce((a, b) => a + b, 0));
    const isToken = request.method === "POST";
    const isFit = request.url.includes("download-service");
    const body = isToken ? token : isFit ? "fit" : "{}";
    const mime = isToken ? "text/plain" : isFit ? "application/x-zip-compressed" : "application/json";
    return { status: 200, headers: { get: name => name === "content-type" ? mime : null },
      body: (async function* () { yield Buffer.from(body); })(), close: () => {} };
  });
  const ledger = createDurableImportBudget({ pin, expected, store, now: () => now });
  const provider = createPrivateWorkoutProvider(expected, { ledger, now: () => now, readSecret: async () => key, send });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signed = JSON.stringify(["training-web-private-import-profiled-v1", "malignant-metro", "training-garmin-private", "POST private-import",
    pin.owner, pin.account, pin.workout, pin.command, pin.dispatch, pin.cutoff, pin.acquisition!.authorityDigest, pin.acquisition!.steps]);
  let generation: Witness["generation"] | undefined;
  const importer = createDurablePrivateImport({
    pin, publicKey, signature: sign(null, Buffer.from(signed), privateKey), now: () => now, store, acquisitionBudget: ledger,
    ports: {
      async acquire() {
        const signal = new AbortController().signal;
        const origin = "https://personal.connectapi.garmin.com";
        const request = [
          { method: "POST", authorization: `ApiKey ${key}`, url: origin + "/personalapitoken-service/personal-api/personal-api-key/token", accept: "text/plain" },
          { method: "GET", authorization: `Bearer ${token}`, url: origin + "/activity-service/activity/9001", accept: "application/json" },
          { method: "GET", authorization: `Bearer ${token}`, url: origin + "/download-service/files/activity/9001", accept: "application/x-zip-compressed" },
        ] as const;
        let acceptedBytes = 0;
        for (const req of request) {
          const answer = await provider.transport({ ...req, redirect: "error", signal });
          for await (const bytes of answer.body) {
            acceptedBytes += bytes.length;
            expect(budget?.data.bytes).toBe(acceptedBytes);
          }
        }
        expect(budget?.data.completed).toHaveLength(3);
        expect(await ledger.seal(compact, signal)).toBe(true);
        return compact;
      },
      async create(objectKey) {
        expect(budget?.data.bytes).toBe(stepLengths.reduce((a, b) => a + b, 0));
        expect(marker?.data).toEqual(pin);
        return generation = { key: objectKey, generation: "1", digest: digestAcquisition(compact), created: stamp };
      },
      async stat() { return generation; },
    },
  });
  expect(await importer.import(pin)).toBe("published");
  expect(send).toHaveBeenCalledTimes(3);
  expect(await createDurableImportBudget({ pin, expected, store, now: () => now }).current(expected, new AbortController().signal)).toBe(false);
});
