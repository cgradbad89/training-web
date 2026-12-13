import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createQualifiedPrivateWorkoutSummary } from "./qualifiedPrivateWorkoutSummary.mts";

const workout = "2736481920";
const owner = "fixture-owner";
const account = "fixture-account";
const startUtc = "2026-12-12T14:00:01.123Z";
const selection = Object.freeze({
  pin: Object.freeze({ owner, account, workout, command: "fixture-command", dispatch: "fixture-dispatch",
    cutoff: Date.parse("2026-12-13T00:00:00Z"),
    acquisition: Object.freeze({ authorityDigest: "a".repeat(64), steps: ["associated", "detail", "fit", "token"] }) }),
  startMs: Date.parse(startUtc),
});
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const canonical = {
  version: 1, type: "outdoor-running", workoutRef: digest("training-web-private-workout-v1\0" + workout),
  startUtc, elapsedSeconds: 612.25, timerSeconds: 598.123, recordedDistanceM: 2011.32,
};
const raw = Buffer.from(JSON.stringify(canonical));
const generation = Object.freeze({
  key: "private-import/" + "1".repeat(64), generation: "382", digest: digest(raw),
  created: Object.freeze({ seconds: Math.floor(Date.parse(startUtc) / 1000) + 1, nanoseconds: 0 }),
});
const published = Object.freeze({ status: "published", generation });
const qualification = Object.freeze({ schema: "garmin-compact-outdoor-v1", owner, account, fields: ["startUtc", "recordedDistanceM"] });
const input = { ownerUid: owner, selection, qualification };
function create({ result = published, bytes = raw } = {}) {
  const calls = [];
  const read = createQualifiedPrivateWorkoutSummary({
    async readVisible(chosen) {
      calls.push(["visibility", chosen]);
      if (result instanceof Error) throw result;
      return result;
    },
    async readExact(ref, limit) {
      calls.push(["exact-read", ref, limit]);
      if (bytes instanceof Error) throw bytes;
      return bytes;
    },
  });
  return { calls, read };
}
test("projects only individually qualified fields and requests exactly one pinned object", async () => {
  const { calls, read } = create();
  assert.deepEqual(await read(input), { source: "Garmin", sport: "outdoor-running", startUtc, recordedDistanceM: 2011.32 });
  assert.deepEqual(calls, [["visibility", selection], ["exact-read", generation, 512]]);
});
test("preserves exact timer and elapsed as distinct measures when each is qualified", async () => {
  const { read } = create();
  assert.deepEqual(await read({ ...input, qualification: { ...qualification, fields: ["elapsedSeconds", "timerSeconds"] } }),
    { source: "Garmin", sport: "outdoor-running", elapsedSeconds: 612.25, timerSeconds: 598.123 });
});
test("wrong UID, account, profile, unknown or unqualified fields never reach storage", async () => {
  const { calls, read } = create();
  for (const candidate of [
    { ...input, ownerUid: "other" }, { ...input, ownerUid: "" },
    { ...input, qualification: undefined },
    { ...input, qualification: { ...qualification, owner: "other" } },
    { ...input, qualification: { ...qualification, account: "other" } },
    { ...input, qualification: { ...qualification, fields: [] } },
    { ...input, qualification: { ...qualification, fields: ["avgHeartRate"] } },
    { ...input, qualification: { ...qualification, fields: ["startUtc", "startUtc"] } },
    { ...input, selection: { ...selection, pin: { ...selection.pin, acquisition: undefined } } },
  ]) assert.equal(await read(candidate), undefined);
  assert.equal(calls.length, 0);
});
test("unconfirmed, cancelled, quarantined, or malformed receipts cannot yield object reads", async () => {
  for (const result of [
    ...["missing", "pending", "cancelled", "quarantined", "quarantine-observed", "withdrawn"].map(status => ({ status, generation })),
    { status: "published" }, { ...published, generation: { ...generation, key: "another-bucket/garmin" } },
    { ...published, generation: { ...generation, generation: "latest" } },
    { ...published, generation: { ...generation, created: { seconds: selection.pin.cutoff / 1000, nanoseconds: 0 } } },
    { ...published, generation: { ...generation, created: { seconds: 1, nanoseconds: 1e9 } } },
    Error("store unavailable"),
  ]) {
    const { calls, read } = create({ result });
    assert.equal(await read(input), undefined);
    assert.equal(calls.length, 1);
  }
});
test("wrong bytes, activity ID, start, oversized and failed reads are invisible", async () => {
  for (const bytes of [Buffer.alloc(513), Buffer.from("tampered"), new Error("read failed")]) {
    const { read } = create({ bytes });
    assert.equal(await read(input), undefined);
  }
  const { read } = create();
  assert.equal(await read({ ...input, selection: { ...selection, startMs: selection.startMs + 1 } }), undefined);
  assert.equal(await read({ ...input, selection: { ...selection, pin: { ...selection.pin, workout: "2736481921" } } }), undefined);
});
test("unknown fields fail canonical decode even with matching bytes digest", async () => {
  const bytes = Buffer.from(JSON.stringify({ ...canonical, location: "forbidden" }));
  const { read } = create({ bytes, result: { ...published, generation: { ...generation, digest: digest(bytes) } } });
  assert.equal(await read(input), undefined);
});
test("a previous successful read cannot warm-cache a subsequently quarantined result", async () => {
  let current = published;
  let exactReads = 0;
  const read = createQualifiedPrivateWorkoutSummary({
    async readVisible() { return current; },
    async readExact() { exactReads++; return raw; },
  });
  assert.ok(await read(input));
  current = { status: "quarantined" };
  assert.equal(await read(input), undefined);
  assert.equal(exactReads, 1);
});
