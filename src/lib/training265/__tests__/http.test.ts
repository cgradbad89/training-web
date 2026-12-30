/** @vitest-environment node */
import "@/lib/__tests__/productionDeployment";
import { randomInt } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { POST as postInstallation } from "@/app/api/training-265/installations/route";
import { GET as getDisabledSummary, OPTIONS as optionsSummary } from "@/app/api/training-265/summary/route";
import { POST as postDisabledPairing } from "@/app/api/training-265/pairing/route";
import { GET as getHubSummary } from "@/app/api/hub/summary/route";
import { GET as getGarminWorkouts } from "@/app/api/garmin/workouts/route";
import { POST as postCoach } from "@/app/api/coach/route";
import { selectActiveRunningPlan } from "@/utils/activePlans";
import { normalizePlanDocument } from "@/utils/planDocument";
import { matchPlanToActual } from "@/utils/planMatching";
import { workoutModelSummary } from "@/utils/workoutModelSummary";
import { readTraining265Summary } from "../summary";
import { handleTraining265, syntheticRateLimiter, type Training265Dependencies, type Training265Endpoint } from "../http";
import { CREDENTIAL_LIFETIME_MS, PAIRING_LIFETIME_MS, SyntheticPairingStore, Training265Pairing } from "../pairing";

const { verifyIdToken } = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));
vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return { ...crypto, randomInt: vi.fn(crypto.randomInt) };
});
vi.mock("@/lib/firebaseAdmin", () => ({ getAuth: () => ({ verifyIdToken }) }));

const origin = "http://localhost:3000";
const ownerToken = "mock-firebase-owner-token";
const uid = "synthetic-uid";

function request(endpoint: Training265Endpoint, method: string, body?: unknown, token?: string, query = "") {
  return new Request(`${origin}/api/training-265/${endpoint}${query}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      ...(body !== undefined && { "Content-Type": "application/json", Origin: origin, "Sec-Fetch-Site": "same-origin" }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
  });
}

let now: number;
let store: SyntheticPairingStore;
let deps: Training265Dependencies;
const readPlans = vi.fn<Training265Dependencies["reader"]["readPlans"]>();

beforeEach(() => {
  now = Date.parse("2026-12-10T15:00:00Z");
  store = new SyntheticPairingStore();
  deps = {
    pairing: new Training265Pairing(store, Buffer.alloc(32, 23), () => now),
    clock: () => now,
    verifyOwner: verifyHubOwner,
    rateLimit: syntheticRateLimiter(() => now),
    ownerOrigin: origin,
    reader: {
      readPlans,
      readMatchingInputs: vi.fn().mockResolvedValue({ workouts: [], overrides: {} }),
      readRaces: vi.fn().mockResolvedValue([]),
    },
  };
  readPlans.mockReset().mockResolvedValue([]);
  verifyIdToken.mockReset().mockImplementation(async (token: string) => {
    if (token !== ownerToken) throw new Error("synthetic Firebase token rejected");
    return { uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true };
  });
});

afterEach(() => {
  vi.mocked(randomInt).mockReset();
  vi.unstubAllEnvs();
});

const send = (endpoint: Training265Endpoint, method: string, body?: unknown, token?: string, query = "") =>
  handleTraining265(endpoint, request(endpoint, method, body, token, query), deps);

const approve = (code: string, replaceInstallationId?: string) =>
  send("installations", "POST", { action: "approve", code, replaceInstallationId }, ownerToken);

const claim = ({ attemptId, claimSecret }: { attemptId: string; claimSecret: string }) =>
  send("claim", "POST", { attemptId, claimSecret });

async function pair() {
  const attempt = await deps.pairing.createAttempt();
  expect((await approve(attempt.code)).status).toBe(200);
  const result = await claim(attempt);
  expect(result.status).toBe(200);
  return { attempt, issued: await result.json() };
}

describe("Training 265 provisioning and verified-owner boundary", () => {
  it("issues a separate claim secret and only lets the verified owner approve", async () => {
    const created = await send("pairing", "POST", {});
    expect(created.status).toBe(201);
    const attempt = await created.json();
    expect(attempt).toEqual({
      attemptId: expect.stringMatching(/^[\w-]{22}$/),
      code: expect.stringMatching(/^[2-9A-HJ-NP-Z]{8}$/),
      claimSecret: expect.stringMatching(/^[\w-]{43}$/),
      expiresAt: new Date(now + PAIRING_LIFETIME_MS).toISOString(),
    });
    const stored = await store.transact((tx) => tx.attempt(attempt.attemptId));
    expect(stored?.claimSecretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(attempt.claimSecret);
    expect(JSON.stringify(stored)).not.toContain(attempt.code);

    const command = { action: "approve", code: attempt.code };
    expect((await send("installations", "POST", command)).status).toBe(401);
    expect((await send("installations", "POST", command, "invalid-token")).status).toBe(401);
    verifyIdToken.mockResolvedValueOnce({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: false });
    expect((await approve(attempt.code)).status).toBe(403);
    verifyIdToken.mockResolvedValueOnce({ uid, email: "other@example.test", email_verified: true });
    expect((await approve(attempt.code)).status).toBe(403);
    expect((await claim(attempt)).status).toBe(202);
    expect((await send("claim", "POST", { attemptId: attempt.attemptId, claimSecret: attempt.code })).status).toBe(400);
    expect((await send("summary", "GET", undefined, attempt.code)).status).toBe(401);
    expect((await approve(attempt.code)).status).toBe(200);
    expect((await approve(attempt.code)).status).toBe(409);
  });

  it("requires same-origin JSON for owner writes", async () => {
    const attempt = await deps.pairing.createAttempt();
    const command = { action: "approve", code: attempt.code };
    for (const [requestOrigin, site] of [["http://other.example.test", "same-origin"], [origin, "cross-site"], [null, null]]) {
      const req = request("installations", "POST", command, ownerToken);
      if (requestOrigin) req.headers.set("Origin", requestOrigin);
      else req.headers.delete("Origin");
      if (site) req.headers.set("Sec-Fetch-Site", site);
      expect((await handleTraining265("installations", req, deps)).status).toBe(403);
    }
    const req = request("installations", "POST", command, ownerToken);
    req.headers.set("Content-Type", "text/plain");
    expect((await handleTraining265("installations", req, deps)).status).toBe(400);
    expect((await claim(attempt)).status).toBe(202);
  });

  it("rejects invalid, expired and forged attempts and rate-limits approval guessing", async () => {
    const attempt = await deps.pairing.createAttempt();
    expect((await approve("!!!!!!!!")).status).toBe(400);
    const guess = attempt.code === "ABCDEFGH" ? "23456789" : "ABCDEFGH";
    expect((await approve(guess)).status).toBe(404);
    expect((await claim({ ...attempt, claimSecret: "a".repeat(43) })).status).toBe(401);
    now += PAIRING_LIFETIME_MS;
    const expired = await approve(attempt.code);
    expect(expired.status).toBe(410);
    expect(await expired.json()).toEqual({ error: "expired_code" });
    expect((await claim(attempt)).status).toBe(410);
    for (let i = 0; i < 5; i += 1) expect((await approve(guess)).status).toBe(404);
    const limited = await approve(guess);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("900");
    expect(readPlans).not.toHaveBeenCalled();
  });

  it("bounds anonymous creation, rejects unexpected input and resets its window", async () => {
    expect((await send("pairing", "POST", { uid })).status).toBe(400);
    expect((await send("pairing", "POST", { large: "x".repeat(4000) })).status).toBe(400);
    for (let i = 0; i < 10; i += 1) expect((await send("pairing", "POST", {})).status).toBe(201);
    expect((await send("pairing", "POST", {})).status).toBe(429);
    now += 60_000;
    expect((await send("pairing", "POST", {})).status).toBe(201);
  });

  it("bounds claim polling and reopens the route after its one-minute window", async () => {
    const attempt = await deps.pairing.createAttempt();
    for (let i = 0; i < 90; i += 1) expect((await claim(attempt)).status).toBe(202);
    const limited = await claim(attempt);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    now += 60_000;
    expect((await claim(attempt)).status).toBe(202);
  });

  it("makes concurrent claims and lost responses recoverable as a single issuance", async () => {
    const attempt = await deps.pairing.createAttempt();
    await approve(attempt.code);
    const results = await Promise.all([claim(attempt), claim(attempt), claim(attempt)]);
    expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
    const credentials = await Promise.all(results.map((result) => result.json()));
    expect(new Set(credentials.map((result) => result.credential)).size).toBe(1);
    const row = await store.transact((tx) => tx.installation(attempt.attemptId));
    expect(row).toMatchObject({ version: 1, uid, scope: "training-summary:read", credentialHash: expect.stringMatching(/^[\da-f]{64}$/) });
    expect(JSON.stringify(row)).not.toContain(credentials[0].credential);
    expect(credentials[0].installationLabel).toMatch(/^Watch [2-9A-HJ-NP-Z]{6}$/);
    expect(credentials[0].expiresAt).toBe(new Date(now + CREDENTIAL_LIFETIME_MS).toISOString());

    now += 5000;
    const recovered = await claim(attempt);
    expect(await recovered.json()).toEqual(credentials[0]);
    expect(await (await send("installations", "GET", undefined, ownerToken)).json()).toEqual({
      installations: [{
        id: attempt.attemptId, installationLabel: credentials[0].installationLabel,
        issuedAt: new Date(now - 5000).toISOString(), expiresAt: credentials[0].expiresAt,
      }],
    });
    now += PAIRING_LIFETIME_MS;
    expect((await claim(attempt)).status).toBe(410);
    expect((await send("summary", "GET", undefined, credentials[0].credential)).status).toBe(200);
  });

  it("regenerates an owner label on collision and leaves the claim recoverable on exhaustion", async () => {
    const first = await deps.pairing.createAttempt();
    const second = await deps.pairing.createAttempt();
    expect((await approve(first.code)).status).toBe(200);
    expect((await approve(second.code)).status).toBe(200);
    vi.mocked(randomInt).mockReturnValue(0);
    const firstClaim = await claim(first);
    expect(firstClaim.status).toBe(200);
    expect(await firstClaim.json()).toMatchObject({ installationLabel: "Watch 222222" });

    const blocked = await claim(second);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
    expect(await store.transact((tx) => tx.installation(second.attemptId))).toBeUndefined();
    expect((await store.transact((tx) => tx.attempt(second.attemptId)))?.claimed).toBeUndefined();

    for (let i = 0; i < 6; i += 1) vi.mocked(randomInt).mockReturnValueOnce(0);
    vi.mocked(randomInt).mockReturnValue(1);
    const recovered = await claim(second);
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toMatchObject({ installationLabel: "Watch 333333" });
    expect((await deps.pairing.list(uid)).installations.map((row) => row.installationLabel))
      .toEqual(["Watch 222222", "Watch 333333"]);
  });

  it("rotates atomically, invalidates earlier approvals, and revokes recoverable receipts", async () => {
    const { attempt, issued } = await pair();
    const a = await deps.pairing.createAttempt();
    const b = await deps.pairing.createAttempt();
    expect((await approve(a.code, attempt.attemptId)).status).toBe(200);
    expect((await approve(b.code, attempt.attemptId)).status).toBe(200);
    expect((await send("summary", "GET", undefined, issued.credential)).status).toBe(200);
    const [first, other] = await Promise.all([claim(a), claim(b)]);
    expect(first.status).toBe(200);
    expect(other.status).toBe(409);
    const rotated = await first.json();
    expect(rotated.installationLabel).toBe(issued.installationLabel);
    expect((await send("summary", "GET", undefined, rotated.installationLabel)).status).toBe(401);

    expect((await send("summary", "GET", undefined, issued.credential)).status).toBe(401);
    expect((await claim(attempt)).status).toBe(409);
    expect((await send("summary", "GET", undefined, rotated.credential)).status).toBe(200);
    const pending = await deps.pairing.createAttempt();
    await approve(pending.code, attempt.attemptId);
    const revoke = { action: "revoke", installationId: attempt.attemptId };
    expect((await send("installations", "POST", revoke, ownerToken)).status).toBe(200);
    expect((await send("installations", "POST", revoke, ownerToken)).status).toBe(200);
    expect((await send("summary", "GET", undefined, rotated.credential)).status).toBe(401);
    expect((await claim(a)).status).toBe(409);
    expect((await claim(pending)).status).toBe(409);
    expect(await (await send("installations", "GET", undefined, ownerToken)).json()).toEqual({ installations: [] });
  });

  it("does not replace, list, or revoke another installation owner's record", async () => {
    const { attempt } = await pair();
    const otherAttempt = await deps.pairing.createAttempt();
    await expect(deps.pairing.approve("other-synthetic-uid", otherAttempt.code, attempt.attemptId))
      .rejects.toMatchObject({ code: "installation_not_found" });
    await expect(deps.pairing.revoke("other-synthetic-uid", attempt.attemptId))
      .rejects.toMatchObject({ code: "installation_not_found" });
    expect(await deps.pairing.list("other-synthetic-uid")).toEqual({ installations: [] });
  });
});

describe("Training 265 summary HTTP boundary", () => {
  it("requires authorization before any reads and rejects date, account and timezone selectors", async () => {
    for (const token of [undefined, "", ownerToken, "tw265_invalid"]) {
      expect((await send("summary", "GET", undefined, token)).status).toBe(401);
    }
    const { issued } = await pair();
    for (const query of ["?uid=other", "?date=2099-05-03", "?timezone=UTC", "?account=other"]) {
      expect((await send("summary", "GET", undefined, issued.credential, query)).status).toBe(400);
    }
    expect(readPlans).not.toHaveBeenCalled();
    const result = await send("summary", "GET", undefined, issued.credential);
    expect(result.status).toBe(200);
    expect(result.headers.get("Cache-Control")).toBe("private, no-store");
    expect(result.headers.get("Vary")).toBe("Authorization");
    expect(await result.json()).toMatchObject({ planStatus: "no_active_plan" });
    expect(readPlans).toHaveBeenCalledExactlyOnceWith(uid, expect.any(AbortSignal));
    expect(deps.reader.readMatchingInputs).not.toHaveBeenCalled();
  });

  it("rejects expired and wrong-scope credentials", async () => {
    const { attempt, issued } = await pair();
    const current = await store.transact((tx) => tx.installation(attempt.attemptId));
    await store.transact((tx) => tx.saveInstallation({ ...current!, scope: "anything:write" }));
    expect((await send("summary", "GET", undefined, issued.credential)).status).toBe(401);
    await store.transact((tx) => tx.saveInstallation(current!));
    now += CREDENTIAL_LIFETIME_MS;
    expect((await send("summary", "GET", undefined, issued.credential)).status).toBe(401);
    expect(readPlans).not.toHaveBeenCalled();
  });

  it("never returns a report when the credential is revoked during a read", async () => {
    const { attempt, issued } = await pair();
    let startRead!: () => void;
    const started = new Promise<void>((resolve) => { startRead = resolve; });
    let finishRead!: () => void;
    readPlans.mockImplementationOnce(async () => {
      startRead();
      await new Promise<void>((resolve) => { finishRead = resolve; });
      return [];
    });
    const pending = send("summary", "GET", undefined, issued.credential);
    await started;
    await deps.pairing.revoke(uid, attempt.attemptId);
    finishRead();
    expect((await pending).status).toBe(401);
  });

  it("denies a device credential on installation management, Hub, Coach and Garmin routes", async () => {
    const { issued } = await pair();
    expect((await send("installations", "GET", undefined, issued.credential)).status).toBe(401);
    const auth = { Authorization: `Bearer ${issued.credential}` };
    // Exercise each route after the Firebase Auth mock has resolved for the previous request.
    verifyIdToken.mockClear();
    expect((await getHubSummary(new Request(`${origin}/api/hub/summary`, { headers: auth }))).status).toBe(401);
    expect((await postCoach(new NextRequest(`${origin}/api/coach`, {
      method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: "{}",
    }))).status).toBe(401);
    expect((await getGarminWorkouts(new Request(`${origin}/api/garmin/workouts`, { headers: auth }))).status).toBe(401);
    expect(verifyIdToken.mock.calls).toEqual([[issued.credential], [issued.credential], [issued.credential]]);
    expect(readPlans).not.toHaveBeenCalled();
  });

  it("rate limits repeated valid summary requests before reads", async () => {
    const { issued } = await pair();
    for (let i = 0; i < 12; i += 1) expect((await send("summary", "GET", undefined, issued.credential)).status).toBe(200);
    const limited = await send("summary", "GET", undefined, issued.credential);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("300");
    expect(readPlans).toHaveBeenCalledTimes(12);
    now += 5 * 60_000 - 1;
    expect((await send("summary", "GET", undefined, issued.credential)).status).toBe(429);
    now += 1;
    expect((await send("summary", "GET", undefined, issued.credential)).status).toBe(200);
    expect(readPlans).toHaveBeenCalledTimes(13);
  });

  it.each([
    { activityType: "cycling", isRunLike: false, status: 200 },
    { activityType: "running", isRunLike: true, status: 503 },
  ])("returns $status with a malformed $activityType timestamp beside a matching run", async ({
    activityType, isRunLike, status,
  }) => {
    const activePlan = {
      id: "review-fixture",
      data: {
        status: "active", startDate: "2026-12-07", createdAt: "2026-12-07",
        weeks: [{ weekNumber: 1, entries: [
          { id: "thursday", weekIndex: 0, weekday: 4, distanceMiles: 5, runType: "outdoor" },
        ] }],
      },
    };
    const valid = workoutModelSummary("run", {
      startDate: "2026-12-10T15:00:00.000Z", isRunLike: true, distanceMiles: 5,
    })!;
    const legacy = workoutModelSummary("legacy", { startDate: "unknown", activityType, isRunLike })!;
    const workouts = [legacy, valid];
    readPlans.mockResolvedValue([activePlan]);
    deps.reader.readMatchingInputs = async () => ({ workouts, overrides: {} });

    if (isRunLike) {
      await expect(readTraining265Summary(deps.reader, uid, new Date(now), new AbortController().signal))
        .rejects.toThrow(RangeError);
    } else {
      const plan = selectActiveRunningPlan([normalizePlanDocument(activePlan.id, activePlan.data)])!;
      expect(matchPlanToActual(plan, workouts).get("thursday")?.quality).toBe("full");
    }

    const { issued } = await pair();
    const response = await send("summary", "GET", undefined, issued.credential);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject(isRunLike
      ? { planStatus: "unavailable", today: null, weeklyPlannedMeters: null }
      : { planStatus: "available", today: [{ status: "completed" }], weeklyPlannedMeters: 8047 });
  });

  it("sanitizes source failures and treats a required reader deadline as unavailable", async () => {
    const { issued } = await pair();
    readPlans.mockRejectedValueOnce(new Error("SECRET which must never escape"));
    const failed = await send("summary", "GET", undefined, issued.credential);
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({
      schemaVersion: 1, planStatus: "unavailable", today: null, nextRun: null, race: null, weeklyPlannedMeters: null,
      generatedAt: new Date(now).toISOString(), expiresAt: new Date(now).toISOString(),
    });
    deps.summaryTimeoutMs = 10;
    readPlans.mockImplementationOnce(() => new Promise(() => {}));
    expect((await send("summary", "GET", undefined, issued.credential)).status).toBe(503);
  });

  it("keeps confirmed plan data when the optional race reader stalls", async () => {
    const { issued } = await pair();
    deps.reader.readRaces = () => new Promise(() => {});
    const result = await send("summary", "GET", undefined, issued.credential);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ planStatus: "no_active_plan", race: null });
  });

  it("accepts the real loopback browser origin when Next normalizes the URL hostname", async () => {
    vi.unstubAllEnvs();
    vi.stubEnv("TW_BUILD_DEPLOYMENT", "local");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_TRAINING_265_SYNTHETIC", "true");
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "demo-training-265");
    vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099");
    vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", '{"project_id":"demo-training-265"}');

    const attempt = await (await postDisabledPairing(request("pairing", "POST", {}))).json();
    const ownerRequest = request("installations", "POST", { action: "approve", code: attempt.code }, ownerToken);
    ownerRequest.headers.set("Host", "other.example.test:3000");
    expect((await postInstallation(ownerRequest)).status).toBe(404);
    ownerRequest.headers.set("Host", "127.0.0.1:3001");
    expect((await postInstallation(ownerRequest)).status).toBe(404);
    ownerRequest.headers.set("Host", "127.0.0.1:3000");
    ownerRequest.headers.set("Origin", origin);
    expect((await postInstallation(ownerRequest)).status).toBe(403);
    ownerRequest.headers.set("Origin", "http://127.0.0.1:3000");
    expect((await postInstallation(ownerRequest)).status).toBe(200);
  });

  it("returns a sanitized 503 by default and under production activation attempts", async () => {
    const req = request("summary", "GET");
    expect((await getDisabledSummary(req)).status).toBe(503);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_TRAINING_265_SYNTHETIC", "true");
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "demo-training-265");
    vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099");
    vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", '{"project_id":"demo-training-265"}');
    expect((await getDisabledSummary(req)).status).toBe(503);
    expect((await postDisabledPairing(request("pairing", "POST", {}))).status).toBe(404);
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TRAINING_265_HOSTED_ENABLED", "true");
    vi.stubEnv("TRAINING_265_OWNER_ORIGIN", "https://watch-summary.example.test");
    expect((await postDisabledPairing(request("pairing", "POST", {}))).status).toBe(503);
    expect(verifyIdToken).not.toHaveBeenCalled();
    expect(readPlans).not.toHaveBeenCalled();
    const unsupported = await optionsSummary(request("summary", "OPTIONS"));
    expect(unsupported.status).toBe(405);
    expect(unsupported.headers.get("Allow")).toBe("GET");
    expect(unsupported.headers.get("Cache-Control")).toBe("private, no-store");
    expect(unsupported.headers.get("Vary")).toBe("Authorization");
  });
});

describe("Training 265 hosted response bounds", () => {
  function runningPlan(sessions: number) {
    return {
      id: "synthetic-boundary-plan", data: {
        isActive: true, startDate: "2026-12-07", createdAt: "2026-12-01",
        weeks: [{ weekNumber: 1, entries: Array.from({ length: sessions }, (_, index) => ({
          id: `session-${index}`, weekIndex: 0, weekday: 4, distanceMiles: 1, workoutType: "easy",
        })) }],
      },
    };
  }

  it("serves the hardware-qualified 2,509 byte, 32-session response and rejects all 33 sessions", async () => {
    const { issued } = await pair();
    readPlans.mockResolvedValue([runningPlan(32)]);
    const accepted = await send("summary", "GET", undefined, issued.credential);
    expect(accepted.status).toBe(200);
    const text = await accepted.text();
    expect(Buffer.byteLength(text)).toBe(2509);
    expect(JSON.parse(text).today).toHaveLength(32);
    readPlans.mockResolvedValue([runningPlan(33)]);
    const rejected = await send("summary", "GET", undefined, issued.credential);
    expect(rejected.status).toBe(503);
    expect(await rejected.json()).toMatchObject({ planStatus: "unavailable", today: null, nextRun: null, race: null });
  });

  it("rejects one extra UTF-8 byte even with only 31 sessions", async () => {
    const { issued } = await pair();
    readPlans.mockResolvedValue([runningPlan(31)]);
    function race(name: string) {
      return [{ id: "synthetic-race", data: { isActive: true, raceDate: "2027-01-23", name } }];
    }
    vi.mocked(deps.reader.readRaces).mockResolvedValue(race("é".repeat(21) + "a"));
    const accepted = await send("summary", "GET", undefined, issued.credential);
    expect(accepted.status).toBe(200);
    expect(Buffer.byteLength(await accepted.text())).toBe(2509);
    vi.mocked(deps.reader.readRaces).mockResolvedValue(race("é".repeat(22)));
    const rejected = await send("summary", "GET", undefined, issued.credential);
    expect(rejected.status).toBe(503);
    expect(await rejected.json()).toMatchObject({ planStatus: "unavailable", today: null });
  });

  it("spends the hosted summary-work allowance only after credential verification", async () => {
    const { issued } = await pair();
    deps.requestSource = () => "synthetic-sourced-key";
    deps.rateLimit = vi.fn().mockResolvedValue(undefined);
    expect((await send("summary", "GET", undefined, "invalid")).status).toBe(401);
    expect(deps.rateLimit).toHaveBeenCalledExactlyOnceWith("summary", "synthetic-sourced-key");
    expect((await send("summary", "GET", undefined, issued.credential)).status).toBe(200);
    expect(deps.rateLimit).toHaveBeenCalledWith("summary-work", undefined);
  });
});

it("publishes redacted deadline metrics and starts no summary work after a stalled admission", async () => {
  const observation = vi.fn();
  deps.observe = observation;
  deps.summaryTimeoutMs = 20;
  const resume = Promise.withResolvers<undefined>();
  deps.rateLimit = () => resume.promise;
  const result = await send("summary", "GET", undefined, "unlogged-token", "?private=unlogged-query");
  expect(result.status).toBe(503);
  expect(observation).toHaveBeenCalledExactlyOnceWith({
    endpoint: "summary", status: 503, durationMs: expect.any(Number), deadline: true, bytes: null,
  });
  resume.resolve(undefined);
  await new Promise((resolve) => setImmediate(resolve));
  expect(readPlans).not.toHaveBeenCalled();
});
