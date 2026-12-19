// @vitest-environment node
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createDirectStageObject } from "../directStageObject.server";
import { directPrivateStageTarget } from "../directPrivateExecution.server";
import type { DirectExecutionPin } from "../directCutoverGuard.server";

const boundary = vi.hoisted(() => ({ native: vi.fn() }));
vi.mock("../../../../tools/garmin-private-worker/singleAttemptWrite.mts", async importOriginal => ({
  ...await importOriginal<object>(), createSingleAttemptWrite: () => boundary.native,
}));
const hash = (algorithm: string, data: string | Uint8Array, format: "hex" | "base64" = "hex") =>
  createHash(algorithm).update(data).digest(format);
function fixtures(v2 = false) {
  const at = Date.UTC(2026, 11, 17), start = at - 3600_000, deadline = at + 1000;
  const elapsed = v2 ? 1200 : 60;
  const pin: DirectExecutionPin = { start, end: start + elapsed * 1000, deadline, partition: "fixture", snapshot: "snapshot",
    retirementDigest: "rules", committedThrough: at, reconciledThrough: at, evidenceDigest: "signed",
    command: { ownerUid: "synthetic-owner", accountLineage: "fixture", epoch: "epoch", activityId: "123",
      workoutStartMs: start, requestId: "request", dispatchId: "dispatch", executionTarget: "fixture", deadline } };
  const target = directPrivateStageTarget(pin);
  const body = Buffer.from(JSON.stringify({version:v2 ? 2 : 1,type:"outdoor-running",workoutRef:hash("sha256","training-web-private-workout-v1\0"+"123"),
    startUtc:new Date(start).toISOString(),elapsedSeconds:elapsed,timerSeconds:elapsed-5,recordedDistanceM:v2 ? 3218.688 : 100,
    ...(v2 ? { fastestMile:{computationVersion:2,normalizedSha256:"a".repeat(64),pointCount:601,seconds:400} } : {})}));
  const object = { bucket: target.bucket, key: target.key, generation: "1", created:{seconds:at/1000,nanoseconds:0}, digest: hash("sha256", body) };
  const metadata = { bucket: object.bucket, name: object.key, generation: object.generation,
    size: String(body.length), contentType: "application/json", md5Hash: hash("md5", body, "base64"), timeFinalized: new Date(at).toISOString() };
  const now = vi.fn(() => at);
  const readRequest = vi.fn<typeof fetch>(async input =>
    new URL(String(input)).searchParams.has("alt") ? new Response(body) : Response.json(metadata));
  const getGcsCreateToken = vi.fn(async () => "synthetic-create");
  const getGcsReadToken = vi.fn(async () => "synthetic-read");
  const adapter = createDirectStageObject(pin, { cutoff: deadline, now, getFirestoreToken: async () => {
    throw Error("Forbidden fixture access");
  }, getGcsCreateToken, getGcsReadToken, readRequest });
  boundary.native.mockReset().mockImplementation(async () => Response.json(metadata));
  const abort = new AbortController();
  return { adapter, pin, object, metadata, now, body, readRequest, getGcsCreateToken, getGcsReadToken,
    seal: "f".repeat(64), signal: abort.signal, abort };
}
it("uses production native create boundary once and pinned immutable metadata/media reads", async () => {
  const f = fixtures();
  expect(await f.adapter.stageSealed(f.pin, f.body, f.seal, f.signal)).toEqual(f.object);
  expect(await f.adapter.stageSealed(f.pin, f.body, f.seal, f.signal)).toBeUndefined();
  expect(boundary.native).toHaveBeenCalledTimes(1);
  const [url, init] = boundary.native.mock.calls[0];
  expect(url.origin).toBe("https://storage.googleapis.com");
  expect(url.searchParams.get("ifGenerationMatch")).toBe("0");
  expect(url.searchParams.get("name")).toBe(f.object.key);
  expect(init.method).toBe("POST");
  const read = await f.adapter.readStage(f.object, f.signal, f.pin);
  expect(read).toEqual({ ...f.object, bytes: f.body });
  for (const [input] of f.readRequest.mock.calls) {
    const u = new URL(String(input));
    expect(u.pathname).toBe("/storage/v1/b/" + f.object.bucket + "/o/" + encodeURIComponent(f.object.key));
    expect(u.searchParams.get("ifGenerationMatch")).toBe("1");
    expect(u.searchParams.get("generation")).toBe("1");
  }
  expect(f.getGcsCreateToken).toHaveBeenCalledTimes(1);
  expect(f.getGcsReadToken).toHaveBeenCalledTimes(1);
});
it("rejects other claim, bucket/key, stale generation, mismatched digest and late provider finalization", async () => {
  const f = fixtures();
  expect(await f.adapter.readStage({ ...f.object, bucket: "another" }, f.signal, f.pin)).toBeUndefined();
  expect(await f.adapter.readStage({ ...f.object, key: "another" }, f.signal, f.pin)).toBeUndefined();
  const rotated = { ...f.pin, command: { ...f.pin.command, requestId: "rotated" } };
  expect(await f.adapter.readStage(f.object, f.signal, rotated)).toBeUndefined();
  expect(f.readRequest).not.toHaveBeenCalled();
  expect(await f.adapter.readStage({ ...f.object, generation: "2" }, f.signal, f.pin)).toBeUndefined();
  expect(await f.adapter.readStage({ ...f.object, digest: "a".repeat(64) }, f.signal, f.pin)).toBeUndefined();
  f.metadata.timeFinalized = new Date(f.pin.deadline).toISOString();
  expect(await f.adapter.stageSealed(f.pin, f.body, f.seal, f.signal)).toBeUndefined();
  expect(await f.adapter.readStage(f.object, f.signal, f.pin)).toBeUndefined();
});
it("fails closed for raw bytes, absent finalized time, and ambiguity with no retry", async () => {
  const f = fixtures();
  expect(await f.adapter.stageSealed(f.pin, Buffer.from("raw FIT"), f.seal, f.signal)).toBeUndefined();
  expect(f.getGcsCreateToken).not.toHaveBeenCalled();
  boundary.native.mockResolvedValueOnce(Response.json({ ...f.metadata, timeFinalized: undefined, timeCreated: f.metadata.timeFinalized }));
  expect(await f.adapter.stageSealed(f.pin, f.body, f.seal, f.signal)).toBeUndefined();
  expect(await f.adapter.stageSealed(f.pin, f.body, f.seal, f.signal)).toBeUndefined();
  expect(boundary.native).toHaveBeenCalledTimes(1);
});
it("does not dispatch if cutoff is reached during token issuance", async () => {
  const f = fixtures();
  f.getGcsCreateToken.mockImplementationOnce(async () => {
    f.now.mockReturnValue(f.pin.deadline);
    return "synthetic-create";
  });
  expect(await f.adapter.stageSealed(f.pin, f.body, f.seal, f.signal)).toBeUndefined();
  expect(boundary.native).not.toHaveBeenCalled();
  expect(await f.adapter.readStage(f.object, f.signal, f.pin)).toBeUndefined();
  expect(f.readRequest).not.toHaveBeenCalled();
});

it("holds finalization one nanosecond ahead of observed now and accepts one nanosecond behind", async () => {
  const f = fixtures();
  const observed = new Date(f.now()).toISOString();
  f.metadata.timeFinalized = observed.replace(".000Z", ".000000001Z");
  expect(await f.adapter.readStage(f.object, f.signal, f.pin)).toBeUndefined();
  f.object.created = {seconds:f.now()/1000-1,nanoseconds:999999999};
  f.metadata.timeFinalized = new Date(f.now() - 1).toISOString().replace(".999Z", ".999999999Z");
  expect(await f.adapter.readStage(f.object, f.signal, f.pin)).toEqual({ ...f.object, bytes: f.body });
  f.now.mockReturnValue(f.pin.deadline - 1);
  f.metadata.timeFinalized = new Date(f.pin.deadline).toISOString();
  expect(await f.adapter.readStage(f.object, f.signal, f.pin)).toBeUndefined();
});

it("refuses a V2 envelope before storage",async()=>{
  const f=fixtures(true);
  expect(await f.adapter.stageSealed(f.pin,f.body,f.seal,f.signal)).toBeUndefined();
  expect(boundary.native).not.toHaveBeenCalled();
});
