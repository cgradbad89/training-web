import { expect, it, vi } from "vitest";
import { decodeQualifiedWorkoutSummary, readQualifiedWorkoutSummary } from "../readQualifiedWorkoutSummary";

const headers = { "cache-control": "private, no-store, max-age=0" };
const visible = { source: "Garmin", sport: "outdoor-running", recordedDistanceM: 8046.72, timerSeconds: 2400 };
const response = () => Response.json({ summary: visible }, { headers });
const requestBase = { enabled: true, workoutId: "existing-canonical-uuid", token: async () => "test-only-token" };
const ctx = () => ({ ...requestBase, signal: new AbortController().signal });

it("does not contact auth/storage if disabled, cancelled or route ID is malformed", async () => {
  const request = vi.fn(async () => response());
  const token = vi.fn(requestBase.token);
  for (const input of [
    { ...ctx(), enabled: false }, { ...ctx(), signal: AbortSignal.abort() }, { ...ctx(), workoutId: "../abc?foo=bar" },
  ]) expect(await readQualifiedWorkoutSummary({ ...input, request, token })).toBeNull();
  expect(token).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("uses the existing canonical workout ID, requests only once, no cache, no fallback, returns qualified subset", async () => {
  const request = vi.fn(async () => response()).mockResolvedValueOnce(response())
    .mockResolvedValueOnce(Response.json({ summary: null }, { status: 404, headers }));
  expect(await readQualifiedWorkoutSummary({ ...ctx(), request })).toEqual(visible);
  expect(request).toHaveBeenCalledWith("/api/garmin/workouts/qualified-summary?workoutId=existing-canonical-uuid",
    expect.objectContaining({ method: "GET", cache: "no-store", redirect: "error" }));
  expect(await readQualifiedWorkoutSummary({ ...ctx(), request })).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it("rejects route data leaks, invalid times, missingness placeholders and unrelated metrics", () => {
  for (const summary of [
    { ...visible, activityId: "1234" }, { ...visible, recordedDistanceM: 0 }, { ...visible, elapsedSeconds: 23 },
    { ...visible, startUtc: "2026-02-31T00:00:00.000Z" }, { ...visible, timerSeconds: null }, { ...visible, power: 10 },
    { source: "Garmin", sport: "outdoor-running" },
  ]) expect(decodeQualifiedWorkoutSummary({ summary })).toBeNull();
  expect(decodeQualifiedWorkoutSummary({ summary: visible, workout: "hidden" })).toBeNull();
});

it("a switch of workout cancels stale results and nonprivate responses are ignored", async () => {
  const signal = new AbortController();
  const request = async () => { signal.abort(); return response(); };
  expect(await readQualifiedWorkoutSummary({ ...ctx(), signal: signal.signal, request })).toBeNull();
  expect(await readQualifiedWorkoutSummary({ ...ctx(), request: async () => Response.json({ summary: visible }) })).toBeNull();
  expect(await readQualifiedWorkoutSummary({ ...ctx(), request: async () => Response.json(
    { summary: { ...visible, secret: "x".repeat(2000) } }, { headers }) })).toBeNull();
});

it("settles on view cancellation while the token provider is still stalled", async () => {
  const signal = new AbortController();
  let unblock: (token: string) => void = () => {};
  const token = () => new Promise<string>(resolve => { unblock = resolve; });
  const request = vi.fn(async () => response());
  const result = readQualifiedWorkoutSummary({ ...ctx(), signal: signal.signal, token, request });
  signal.abort();
  await expect(result).resolves.toBeNull();
  unblock("test-late-token");
  await Promise.resolve();
  expect(request).not.toHaveBeenCalled();
});
